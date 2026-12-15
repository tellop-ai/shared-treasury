'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';

import { formatDecimal } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { connectWallet, freighterStatus, insideTellopPreview } from '../lib/stellar/freighter.ts';
import type { ConnectResult } from '../lib/stellar/freighter.ts';
import { fundWithTestMoney } from '../lib/stellar/friendbot.ts';
import { loadBalances } from '../lib/stellar/horizon.ts';
import { balanceToStroops, explorerTxUrl, formatTestMoney } from '../lib/stellar/network.ts';
import type { StellarProblem } from '../lib/stellar/network.ts';

import { problemWords } from './stellar-problems.ts';
import { shortAddress, walletReport } from './wallet-report.ts';
import type { Balance, Wallet, WalletReport } from './wallet-report.ts';
import { waitView, watchChanges } from './wallet-wait.ts';
import type { ChangeWait } from './wallet-wait.ts';

/**
 * The page's one wallet flow, from the kit's start page: it looks for Varial,
 * connects it, shows its test XLM and offers free test XLM. The kit's form
 * that sends test XLM to another wallet is not here: in this app, test XLM
 * moves through the treasury.
 *
 * The card tells the page what it knows through `onWallet` (`wallet-report.ts`),
 * and reads the wallet's test XLM again whenever `readAgain` changes, which the
 * page does after one of its own steps went through. The treasury's buttons are
 * built from {@link useWait}, {@link WaitButton} and {@link OutcomeLine}, so
 * they wait and answer exactly as the card's own buttons do. A line that says
 * what went wrong is a {@link ProblemLine} everywhere, so a problem always
 * carries the same mark and is never told by its colour alone.
 *
 * {@link WalletCard} finds things out and holds them; {@link WalletCardView}
 * draws them and holds nothing, so the checks in `tests/` draw the card in
 * every state of a wallet without a browser or a wallet.
 */

const VARIAL_SITE = 'https://varialwallet.com/';

/**
 * How a step ended, for {@link OutcomeLine}. `words` on a step that did not go
 * through are the page's own words for it; without them the kit's words for
 * `reason` show.
 */
export type Outcome =
  | { readonly ok: true; readonly hash: string | null; readonly words: string }
  | { readonly ok: false; readonly reason: StellarProblem; readonly hash: string | null; readonly words?: string };

function afterConnect(answer: ConnectResult): Wallet {
  if (answer.ok) return { kind: 'connected', address: answer.address };
  if (answer.reason === 'wrong-network') return { kind: 'wrong-network', address: answer.address, busy: false };
  if (answer.reason === 'wallet-missing') return { kind: 'missing' };
  if (answer.reason === 'open-in-browser') return { kind: 'preview' };
  return { kind: 'ready', problem: answer.reason };
}

function testMoneyWords(amount: string, locale: Locale): string {
  const stroops = balanceToStroops(amount);
  const readable = stroops === null ? amount : formatDecimal(formatTestMoney(stroops), locale);
  return t('stellar.testMoney', locale, { amount: readable });
}

/** One button's wait (`wallet-wait.ts`): followed while the button is on the page. */
export function useWait() {
  const [wait, setWait] = useState<ChangeWait | null>(null);
  const [watch] = useState(() => watchChanges(setWait));
  useEffect(() => {
    watch.start();
    return watch.stop;
  }, [watch]);
  return { wait, run: watch.run };
}

/** A wallet button: its own words at rest, and each step of its work while it works. */
export function WaitButton(props: {
  readonly wait: ChangeWait | null;
  readonly locale: Locale;
  readonly busy: boolean;
  readonly variant?: 'outline';
  readonly onClick?: () => void;
  readonly type?: 'submit';
  readonly children: ReactNode;
}) {
  const view = waitView(props.wait, props.locale);
  return (
    <div className="flex flex-col items-start">
      <Button disabled={props.busy} onClick={props.onClick} type={props.type} variant={props.variant}>
        {view.working ? (
          <Spinner
            aria-hidden="true"
            aria-label={undefined}
            className="motion-reduce:animate-none"
            data-icon="inline-start"
            role={undefined}
          />
        ) : null}
        {view.step ?? props.children}
      </Button>
      <div aria-atomic="false" role="status">
        {view.lines.map((line) => (
          <p className="m-0 mt-2 text-sm text-muted-foreground" key={line}>
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

/** What went wrong, in words, after an alert mark. The look is `.hall-outcome` in `globals.css`. */
export function ProblemLine({ children }: { readonly children: ReactNode }) {
  return (
    <p className="hall-outcome text-destructive" role="alert">
      <CircleAlert aria-hidden="true" className="size-4" />
      <span>{children}</span>
    </p>
  );
}

/**
 * How a step ended, in words, with a link to it on Stellar Expert outside
 * Tellop's preview. A step that went through carries a check mark; one that
 * did not is a {@link ProblemLine}.
 */
export function OutcomeLine({ outcome, locale }: { readonly outcome: Outcome | null; readonly locale: Locale }) {
  if (outcome === null) return null;
  const link = outcome.hash !== null && !insideTellopPreview() ? explorerTxUrl(outcome.hash) : null;
  return (
    <div className="flex flex-col items-start gap-1">
      {outcome.ok ? (
        <p className="hall-outcome" data-outcome="done" role="status">
          <CircleCheck aria-hidden="true" className="size-4" />
          <span>{outcome.words}</span>
        </p>
      ) : (
        <ProblemLine>{outcome.words ?? problemWords(outcome.reason, locale)}</ProblemLine>
      )}
      {link === null ? null : (
        <a className="text-sm underline underline-offset-4" href={link} rel="noopener noreferrer" target="_blank">
          {t('wallet.seeOnExplorer', locale)}
        </a>
      )}
    </div>
  );
}

export function WalletCard(props: {
  readonly locale: Locale;
  /** One sentence under the title: what connecting is for in this app. */
  readonly intro: string;
  /** Told what the card knows about the wallet, whenever that changes. */
  readonly onWallet: (report: WalletReport) => void;
  /** The wallet's test XLM is read again whenever this number changes. */
  readonly readAgain: number;
}) {
  const { locale, onWallet, readAgain } = props;
  const [wallet, setWallet] = useState<Wallet>({ kind: 'checking' });
  const [balance, setBalance] = useState<Balance>({ kind: 'reading' });
  const [fundingProblem, setFundingProblem] = useState<StellarProblem | null>(null);
  const [fundingOutcome, setFundingOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const connectWait = useWait();
  const fundingWait = useWait();
  const balanceTurn = useRef(0);

  useEffect(() => {
    if (insideTellopPreview()) {
      setWallet({ kind: 'preview' });
      return undefined;
    }
    let wanted = true;
    void freighterStatus().then((status) => {
      if (wanted) setWallet(status.available ? { kind: 'ready', problem: null } : { kind: 'missing' });
    });
    return () => {
      wanted = false;
    };
  }, []);

  const readBalance = useCallback((address: string, keep: boolean) => {
    balanceTurn.current += 1;
    const turn = balanceTurn.current;
    if (!keep) setBalance({ kind: 'reading' });
    void loadBalances(address).then((answer) => {
      if (turn !== balanceTurn.current) return;
      if (!answer.ok) setBalance({ kind: 'problem', reason: answer.reason });
      else setBalance(answer.state === 'funded' ? { kind: 'funded', testMoney: answer.testMoney } : { kind: 'not-funded' });
    });
  }, []);

  const report = useMemo(() => walletReport(wallet, balance), [wallet, balance]);
  useEffect(() => {
    onWallet(report);
  }, [onWallet, report]);

  const connectedAddress = wallet.kind === 'connected' ? wallet.address : null;
  const lastRead = useRef(readAgain);
  useEffect(() => {
    if (lastRead.current === readAgain) return;
    lastRead.current = readAgain;
    if (connectedAddress !== null) readBalance(connectedAddress, true);
  }, [readAgain, connectedAddress, readBalance]);

  const connect = async () => {
    setWallet(wallet.kind === 'wrong-network' ? { ...wallet, busy: true } : { kind: 'connecting' });
    const answer = await connectWait.run((onStage) => {
      onStage('connecting');
      return connectWallet();
    });
    const next = afterConnect(answer);
    setWallet(next);
    if (next.kind === 'connected') readBalance(next.address, false);
  };

  const getTestMoney = async (address: string) => {
    setFundingProblem(null);
    const answer = await fundingWait.run((onStage) => {
      onStage('funding');
      return fundWithTestMoney(address);
    }, setBusy);
    setFundingProblem(answer.ok ? null : answer.reason);
    if (!answer.ok) return;
    if (answer.state === 'funded') setFundingOutcome({ ok: true, hash: answer.hash, words: t('wallet.funded', locale) });
    readBalance(address, true);
  };

  return (
    <WalletCardView
      balance={balance}
      busy={busy}
      connectWait={connectWait.wait}
      fundingOutcome={fundingOutcome}
      fundingProblem={fundingProblem}
      fundingWait={fundingWait.wait}
      intro={props.intro}
      locale={locale}
      onConnect={() => void connect()}
      onGetTestMoney={(address) => void getTestMoney(address)}
      onReadBalance={(address) => readBalance(address, false)}
      wallet={wallet}
    />
  );
}

/** The wallet card as drawn for what is known about the wallet: nothing here asks the wallet or the network anything. */
export function WalletCardView(props: {
  readonly locale: Locale;
  /** One sentence under the title: what connecting is for in this app. */
  readonly intro: string;
  readonly wallet: Wallet;
  readonly balance: Balance;
  /** Why free test XLM could not be given, or `null`. */
  readonly fundingProblem: StellarProblem | null;
  /** How getting free test XLM ended, or `null`. */
  readonly fundingOutcome: Outcome | null;
  /** Whether getting free test XLM is underway. */
  readonly busy: boolean;
  readonly connectWait: ChangeWait | null;
  readonly fundingWait: ChangeWait | null;
  readonly onConnect: () => void;
  readonly onGetTestMoney: (address: string) => void;
  readonly onReadBalance: (address: string) => void;
}) {
  const { locale, wallet, balance, fundingProblem, fundingOutcome, busy } = props;
  return (
    <Card data-stellar-wallet-panel="">
      <CardHeader>
        <CardTitle>{t('wallet.title', locale)}</CardTitle>
        <CardDescription>{props.intro}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {wallet.kind === 'checking' ? (
          <p className="m-0 text-muted-foreground" role="status">
            {t('wallet.checking', locale)}
          </p>
        ) : null}

        {wallet.kind === 'preview' ? <p className="m-0">{problemWords('open-in-browser', locale)}</p> : null}

        {wallet.kind === 'missing' ? (
          <div className="flex flex-col items-start gap-3">
            <p className="m-0">{problemWords('wallet-missing', locale)}</p>
            <div className="flex flex-wrap items-center gap-4">
              <Button disabled>{t('wallet.connect', locale)}</Button>
              <a className="text-sm underline underline-offset-4" href={VARIAL_SITE} rel="noopener noreferrer" target="_blank">
                {t('wallet.getFreighter', locale)}
              </a>
            </div>
          </div>
        ) : null}

        {wallet.kind === 'ready' || wallet.kind === 'connecting' ? (
          <div className="flex flex-col items-start gap-3">
            {wallet.kind === 'ready' && wallet.problem !== null ? <ProblemLine>{problemWords(wallet.problem, locale)}</ProblemLine> : null}
            <WaitButton busy={wallet.kind === 'connecting'} locale={locale} onClick={props.onConnect} wait={props.connectWait}>
              {t('wallet.connect', locale)}
            </WaitButton>
          </div>
        ) : null}

        {wallet.kind === 'wrong-network' ? (
          <div className="flex flex-col items-start gap-3">
            <p className="m-0 text-sm" title={wallet.address}>
              {t('wallet.address', locale)}: {shortAddress(wallet.address)}
            </p>
            <p className="m-0" role="alert">
              {t('wallet.wrongNetwork', locale)}
            </p>
            <WaitButton busy={wallet.busy} locale={locale} onClick={props.onConnect} variant="outline" wait={props.connectWait}>
              {t('wallet.checkAgain', locale)}
            </WaitButton>
          </div>
        ) : null}

        {wallet.kind === 'connected' ? (
          <>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
              <dt className="text-muted-foreground">{t('wallet.address', locale)}</dt>
              <dd className="m-0" title={wallet.address}>
                {shortAddress(wallet.address)}
              </dd>
              <dt className="text-muted-foreground">{t('wallet.balance', locale)}</dt>
              <dd className="m-0">
                {balance.kind === 'funded' ? testMoneyWords(balance.testMoney, locale) : null}
                {balance.kind === 'not-funded' ? testMoneyWords('0', locale) : null}
                {balance.kind === 'reading' ? (
                  <span className="text-muted-foreground" role="status">
                    {t('wallet.balanceReading', locale)}
                  </span>
                ) : null}
              </dd>
            </dl>

            <OutcomeLine locale={locale} outcome={fundingOutcome} />

            {balance.kind === 'not-funded' ? (
              <div className="flex flex-col items-start gap-3">
                {fundingProblem === null ? null : <ProblemLine>{problemWords(fundingProblem, locale)}</ProblemLine>}
                <WaitButton busy={busy} locale={locale} onClick={() => props.onGetTestMoney(wallet.address)} wait={props.fundingWait}>
                  {t('wallet.getTestMoney', locale)}
                </WaitButton>
              </div>
            ) : null}

            {balance.kind === 'problem' ? (
              <div className="flex flex-col items-start gap-3">
                <ProblemLine>{problemWords(balance.reason, locale)}</ProblemLine>
                <Button onClick={() => props.onReadBalance(wallet.address)} variant="outline">
                  {t('wallet.tryAgain', locale)}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
