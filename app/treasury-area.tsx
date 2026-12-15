'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { MemberReading } from '../lib/stellar/membership.ts';

import { Proposals, TreasuryState } from './treasury-board.tsx';
import { TakePart } from './treasury-forms.tsx';
import { ExampleBoard, PublishGuide, WaitingBoard } from './treasury-parts.tsx';
import { NO_STANDINGS, readBoard, readWalletPlace } from './treasury-reading.ts';
import type { Standings } from './treasury-reading.ts';
import { HowItWorks } from './treasury-rules.tsx';
import { boardShape, boardView, keptBoard, seatView } from './treasury-view.ts';
import type { BoardView, Seat } from './treasury-view.ts';
import { WalletCard } from './wallet-card.tsx';
import type { WalletReport } from './wallet-report.ts';

/**
 * The working part of the first page: the treasury in its band, the wallet
 * card, the board of proposed payments, the connected wallet's own steps and
 * how the treasury works.
 *
 * Its four areas are written in the order a phone shows them: the band, the
 * wallet, the board, then the steps and "How it works". On a wide screen the
 * stylesheet puts the band across the top, the board on the left and the
 * other two on the right (`.hall-layout` in `globals.css`). `data-board`
 * tells the stylesheet which board there is to lay out (`boardShape` in
 * `treasury-view.ts`).
 *
 * What it reads, and when (the kit's rule 3; the reads are in
 * `treasury-reading.ts`):
 *  - Nothing until both contracts are published. Then, as the page loads, the
 *    two contracts' own readings: the members, the treasury and its newest
 *    proposals.
 *  - After a wallet with test XLM is connected: whether it is a member, and
 *    where it stands on each proposal that is still open.
 *  - After one of its steps went through: all of that again, once. Never on a
 *    timer.
 *  - When the person asks for older proposals: the same again, with one more
 *    reading of the proposals before the oldest one shown.
 *
 * It holds what was read and decides nothing itself: `treasury-view.ts` turns
 * what was read into what is shown, `treasury-board.tsx` and
 * `treasury-parts.tsx` draw it, and `treasury-forms.tsx` holds the wallet's
 * steps. The wallet card is the only wallet flow.
 */

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function TreasuryArea(props: {
  readonly locale: Locale;
  /** The membership contract's address, or `null` until it is published. */
  readonly membershipId: string | null;
  /** The treasury contract's address, or `null` until it is published. */
  readonly treasuryId: string | null;
  /** The test money's address on the test network, from the kit's own constant. */
  readonly testMoneyContract: string;
}) {
  const { locale, membershipId, treasuryId } = props;
  const published = membershipId !== null && treasuryId !== null;
  const [report, setReport] = useState<WalletReport>({ kind: 'checking' });
  const [board, setBoard] = useState<BoardView>(() => boardView(published, null, 0));
  const [stale, setStale] = useState(false);
  const [member, setMember] = useState<MemberReading | null>(null);
  const [standings, setStandings] = useState<Standings>(NO_STANDINGS);
  const [busy, setBusy] = useState(false);
  const [walletTurn, setWalletTurn] = useState(0);
  const shownBoard = useRef(board);
  /** How many times the person asked for older proposals: each reading goes that far back again. */
  const olderAsked = useRef(0);
  /** Whether the connected wallet's place in the group was read at least once. */
  const placeKnown = useRef(false);
  const turn = useRef(0);

  /** The connected wallet, once it has test XLM for the network's small fee: only then can it take a step. */
  const wallet = report.kind === 'connected' && report.testMoney !== null && report.testMoney > BigInt(0) ? report.address : null;

  const read = useCallback(
    async (forWallet: string | null) => {
      if (membershipId === null || treasuryId === null) return;
      turn.current += 1;
      const mine = turn.current;
      const readings = await readBoard(membershipId, treasuryId, olderAsked.current);
      if (mine !== turn.current) return;
      const kept = keptBoard(shownBoard.current, boardView(true, readings, nowSeconds()));
      shownBoard.current = kept.board;
      setBoard(kept.board);
      setStale(kept.stale);
      if (forWallet === null || kept.board.kind !== 'shown') return;
      // After a reading that failed, a place already known stays as it is. One not known yet is
      // still asked for, so the wallet gets its place or the reason, and never a wait with no end.
      if (kept.stale && placeKnown.current) return;
      const place = await readWalletPlace(membershipId, treasuryId, forWallet, kept.board);
      if (mine !== turn.current) return;
      placeKnown.current = true;
      setMember(place.member);
      setStandings(place.standings);
    },
    [membershipId, treasuryId],
  );

  // As the page loads, and again whenever another wallet is connected.
  useEffect(() => {
    placeKnown.current = false;
    setMember(null);
    setStandings(NO_STANDINGS);
    void read(wallet);
  }, [read, wallet]);

  /** After a step went through: the treasury and the wallet's test XLM are read again, once. */
  const afterStep = useCallback(() => {
    void read(wallet);
    setWalletTurn((count) => count + 1);
  }, [read, wallet]);

  /** The person asked for older proposals: one reading further back than the board shows now. */
  const showOlder = useCallback(() => {
    const shown = shownBoard.current;
    olderAsked.current = (shown.kind === 'shown' ? shown.olderShown : 0) + 1;
    void read(wallet);
  }, [read, wallet]);

  const seat: Seat = seatView(report, board, member, locale);
  const step = { locale, busy, onBusy: setBusy, onDone: afterStep };

  return (
    <div className="hall-layout" data-board={boardShape(board)}>
      <div className="hall-clock-area">
        <TreasuryState board={board} busy={busy} locale={locale} onReadAgain={() => void read(wallet)} stale={stale} />
      </div>

      <div className="hall-wallet-area">
        <WalletCard intro={t('treasury.walletIntro', locale)} locale={locale} onWallet={setReport} readAgain={walletTurn} />
      </div>

      <div className="hall-board-area">
        {board.kind === 'not-published' ? (
          <>
            <ExampleBoard locale={locale} />
            <PublishGuide
              locale={locale}
              testMoneyContract={props.testMoneyContract}
              walletAddress={report.kind === 'connected' ? report.address : null}
            />
          </>
        ) : null}
        {board.kind === 'reading' ? <WaitingBoard locale={locale} /> : null}
        {board.kind === 'shown' && treasuryId !== null ? (
          <Proposals {...step} board={board} onOlder={showOlder} seat={seat} standings={standings} treasuryId={treasuryId} wallet={wallet} />
        ) : null}
      </div>

      <aside className="hall-side">
        {board.kind === 'shown' && membershipId !== null && treasuryId !== null ? (
          <TakePart {...step} board={board} membershipId={membershipId} seat={seat} treasuryId={treasuryId} />
        ) : null}
        <HowItWorks locale={locale} />
      </aside>
    </div>
  );
}
