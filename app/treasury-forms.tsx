'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { CallStage } from '../lib/shared-treasury/signed-call.ts';
import { giveMembership } from '../lib/stellar/membership.ts';
import { approveProposal, payIn, payOut, proposePayment } from '../lib/stellar/treasury.ts';
import type { Proposal } from '../lib/stellar/treasury.ts';

import { checkNewMember, checkPayIn, checkProposal, stepOutcome } from './treasury-steps.ts';
import { seatWords, testMoneyWords } from './treasury-view.ts';
import type { NoticeActions, Seat, ShownBoard } from './treasury-view.ts';
import { OutcomeLine, ProblemLine, WaitButton, useWait } from './wallet-card.tsx';
import type { Outcome } from './wallet-card.tsx';
import { shortAddress } from './wallet-report.ts';
import type { ChangeStage } from './wallet-wait.ts';

/**
 * The steps a connected wallet takes in the shared treasury: pay in, propose
 * a payment, approve one, pay one out, and (the owner) give a membership.
 *
 * Each step checks what was typed (`treasury-steps.ts`), then calls the app's
 * own library in `lib/stellar/`, which prepares the step, asks the wallet to
 * approve it and sends it. Each button is the wallet card's own
 * (`wallet-card.tsx`), so every step waits and answers the same way. While one
 * step is underway, every other button on the page rests (`busy`).
 */

/** What every step is handed. */
type StepProps = {
  readonly locale: Locale;
  /** Whether another step on the page is underway. */
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  /** Called after the step went through, so the page reads the treasury again. */
  readonly onDone: () => void;
};

/** The library calls the wait in the wallet "signing"; the wallet card's button calls it "approving". */
function follow(onStage: (stage: ChangeStage) => void): (stage: CallStage) => void {
  return (stage) => onStage(stage === 'signing' ? 'approving' : stage);
}

/** Any wallet pays its own test XLM into the treasury. */
export function PayInForm(props: StepProps & { readonly treasuryId: string; readonly wallet: string; readonly testMoney: bigint }) {
  const { locale } = props;
  const ids = useId();
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { wait, run } = useWait();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.busy) return;
    const checked = checkPayIn(amount, props.testMoney, locale);
    setProblem(checked.ok ? null : checked.words);
    setOutcome(null);
    if (!checked.ok) return;
    const sent = await run((onStage) => payIn(props.treasuryId, props.wallet, checked.amount, follow(onStage)), props.onBusy);
    const done = t('treasury.paidIn', locale, { amount: testMoneyWords(checked.amount, locale) });
    setOutcome(stepOutcome(sent, 'pay-in', done, locale));
    if (!sent.ok) return;
    setAmount('');
    props.onDone();
  };

  return (
    <form className="hall-form" data-treasury-step="pay-in" noValidate onSubmit={submit}>
      <h3 className="hall-subheading">{t('treasury.payInTitle', locale)}</h3>
      <Field data-invalid={problem !== null}>
        <FieldLabel htmlFor={`${ids}-amount`}>{t('treasury.amountLabel', locale)}</FieldLabel>
        <Input
          aria-invalid={problem !== null}
          autoComplete="off"
          disabled={wait !== null}
          id={`${ids}-amount`}
          inputMode="decimal"
          onChange={(event) => setAmount(event.target.value)}
          value={amount}
        />
        {problem === null ? null : <FieldError>{problem}</FieldError>}
      </Field>
      <WaitButton busy={props.busy} locale={locale} type="submit" variant="outline" wait={wait}>
        {t('treasury.payInAction', locale)}
      </WaitButton>
      <OutcomeLine locale={locale} outcome={outcome} />
    </form>
  );
}

/** A member proposes a payment: who gets paid, how much, and why. */
export function ProposeForm(props: StepProps & { readonly treasuryId: string; readonly wallet: string }) {
  const { locale } = props;
  const ids = useId();
  const [receiver, setReceiver] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<{ readonly receiver: string | null; readonly amount: string | null; readonly reason: string | null }>({
    receiver: null,
    amount: null,
    reason: null,
  });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { wait, run } = useWait();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.busy) return;
    const checked = checkProposal({ receiver, amount, reason }, locale);
    setProblems(checked.ok ? { receiver: null, amount: null, reason: null } : checked);
    setOutcome(null);
    if (!checked.ok) return;
    const sent = await run(
      (onStage) => proposePayment(props.treasuryId, props.wallet, checked.receiver, checked.amount, checked.reason, follow(onStage)),
      props.onBusy,
    );
    setOutcome(stepOutcome(sent, 'propose', t('treasury.proposed', locale), locale));
    if (!sent.ok) return;
    setReceiver('');
    setAmount('');
    setReason('');
    props.onDone();
  };

  return (
    <form className="hall-form" data-treasury-step="propose" noValidate onSubmit={submit}>
      <h3 className="hall-subheading">{t('treasury.proposeTitle', locale)}</h3>
      <Field data-invalid={problems.receiver !== null}>
        <FieldLabel htmlFor={`${ids}-receiver`}>{t('treasury.proposeReceiver', locale)}</FieldLabel>
        <Input
          aria-invalid={problems.receiver !== null}
          autoCapitalize="characters"
          autoComplete="off"
          disabled={wait !== null}
          id={`${ids}-receiver`}
          onChange={(event) => setReceiver(event.target.value)}
          spellCheck={false}
          value={receiver}
        />
        <FieldDescription>{t('treasury.addressHint', locale)}</FieldDescription>
        {problems.receiver === null ? null : <FieldError>{problems.receiver}</FieldError>}
      </Field>
      <Field data-invalid={problems.amount !== null}>
        <FieldLabel htmlFor={`${ids}-amount`}>{t('treasury.amountLabel', locale)}</FieldLabel>
        <Input
          aria-invalid={problems.amount !== null}
          autoComplete="off"
          disabled={wait !== null}
          id={`${ids}-amount`}
          inputMode="decimal"
          onChange={(event) => setAmount(event.target.value)}
          value={amount}
        />
        {problems.amount === null ? null : <FieldError>{problems.amount}</FieldError>}
      </Field>
      <Field data-invalid={problems.reason !== null}>
        <FieldLabel htmlFor={`${ids}-reason`}>{t('treasury.proposeReason', locale)}</FieldLabel>
        <Input
          aria-invalid={problems.reason !== null}
          autoComplete="off"
          disabled={wait !== null}
          id={`${ids}-reason`}
          onChange={(event) => setReason(event.target.value)}
          value={reason}
        />
        <FieldDescription>{t('treasury.proposeReasonHint', locale)}</FieldDescription>
        {problems.reason === null ? null : <FieldError>{problems.reason}</FieldError>}
      </Field>
      <WaitButton busy={props.busy} locale={locale} type="submit" variant="outline" wait={wait}>
        {t('treasury.proposeAction', locale)}
      </WaitButton>
      <OutcomeLine locale={locale} outcome={outcome} />
    </form>
  );
}

/**
 * The owner gives a wallet one membership. An owner who is not a member yet
 * also gets one button that gives their own wallet a membership. Once every
 * membership is given, a line says so in place of the form.
 */
export function GiveForm(
  props: StepProps & {
    readonly membershipId: string;
    readonly owner: string;
    readonly ownerIsMember: boolean;
    readonly members: number;
    readonly mostMembers: number;
  },
) {
  const { locale } = props;
  const ids = useId();
  const [to, setTo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const typedWait = useWait();
  const ownWait = useWait();

  const give = async (wallet: string, run: typeof typedWait.run) => {
    setOutcome(null);
    const sent = await run((onStage) => giveMembership(props.membershipId, props.owner, wallet, follow(onStage)), props.onBusy);
    setOutcome(stepOutcome(sent, 'give', t('treasury.given', locale, { wallet: shortAddress(wallet) }), locale));
    if (!sent.ok) return;
    setTo('');
    props.onDone();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.busy) return;
    const checked = checkNewMember(to, locale);
    setProblem(checked.ok ? null : checked.words);
    if (checked.ok) await give(checked.wallet, typedWait.run);
  };

  const heading = <h3 className="hall-subheading">{t('treasury.giveTitle', locale)}</h3>;
  if (props.members >= props.mostMembers) {
    return (
      <div className="hall-form" data-treasury-step="give">
        {heading}
        <p className="m-0">{t('treasury.allGiven', locale, { most: String(props.mostMembers) })}</p>
        <OutcomeLine locale={locale} outcome={outcome} />
      </div>
    );
  }

  return (
    <form className="hall-form" data-treasury-step="give" noValidate onSubmit={submit}>
      {heading}
      <Field data-invalid={problem !== null}>
        <FieldLabel htmlFor={`${ids}-to`}>{t('treasury.giveTo', locale)}</FieldLabel>
        <Input
          aria-invalid={problem !== null}
          autoCapitalize="characters"
          autoComplete="off"
          disabled={typedWait.wait !== null || ownWait.wait !== null}
          id={`${ids}-to`}
          onChange={(event) => setTo(event.target.value)}
          spellCheck={false}
          value={to}
        />
        <FieldDescription>{t('treasury.giveHint', locale)}</FieldDescription>
        {problem === null ? null : <FieldError>{problem}</FieldError>}
      </Field>
      <div className="flex flex-wrap items-start gap-3">
        <WaitButton busy={props.busy} locale={locale} type="submit" variant="outline" wait={typedWait.wait}>
          {t('treasury.giveAction', locale)}
        </WaitButton>
        {props.ownerIsMember ? null : (
          <WaitButton
            busy={props.busy}
            locale={locale}
            onClick={() => {
              setProblem(null);
              void give(props.owner, ownWait.run);
            }}
            variant="outline"
            wait={ownWait.wait}
          >
            {t('treasury.giveSelfAction', locale)}
          </WaitButton>
        )}
      </div>
      <OutcomeLine locale={locale} outcome={outcome} />
    </form>
  );
}

/**
 * What one proposal offers the connected wallet: Approve, Pay out, or a line
 * that says why neither is there. `wallet` is `null` with no wallet that can
 * press, and then `actions` offers no button.
 */
export function NoticeSteps(
  props: StepProps & {
    readonly treasuryId: string;
    readonly wallet: string | null;
    readonly proposal: Proposal;
    readonly actions: NoticeActions;
  },
) {
  const { locale, actions, proposal, wallet } = props;
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const approveWait = useWait();
  const payOutWait = useWait();

  const approve = async (member: string) => {
    setOutcome(null);
    const sent = await approveWait.run((onStage) => approveProposal(props.treasuryId, member, proposal.id, follow(onStage)), props.onBusy);
    setOutcome(stepOutcome(sent, 'approve', t('treasury.approvedDone', locale), locale));
    if (sent.ok) props.onDone();
  };

  const carryOut = async (sender: string) => {
    setOutcome(null);
    const sent = await payOutWait.run((onStage) => payOut(props.treasuryId, sender, proposal.id, follow(onStage)), props.onBusy);
    const done = t('treasury.paidOutDone', locale, { amount: testMoneyWords(proposal.amount, locale) });
    setOutcome(stepOutcome(sent, 'pay-out', done, locale));
    if (sent.ok) props.onDone();
  };

  /** Read out after each button's words, so two notices' buttons do not sound the same. */
  const which = <span className="sr-only">{t('treasury.forProposal', locale, { number: String(proposal.id) })}</span>;
  const offersApprove = actions.approve === 'offer' && wallet !== null;
  const offersPayOut = actions.payOut === 'offer' && wallet !== null;
  if (!offersApprove && !offersPayOut && actions.approve === 'none' && actions.payOut === 'none' && outcome === null) return null;

  return (
    <div className="hall-notice-steps">
      {actions.approve === 'done' ? <p className="hall-quiet">{t('treasury.youApproved', locale)}</p> : null}
      {actions.approve === 'came-later' ? <p className="hall-quiet">{t('treasury.cameLater', locale)}</p> : null}
      {actions.payOut === 'waits-for-money' ? <p className="hall-quiet">{t('treasury.payOutWaits', locale)}</p> : null}
      {offersApprove || offersPayOut ? (
        <div className="flex flex-wrap items-start gap-3">
          {offersApprove ? (
            <WaitButton busy={props.busy} locale={locale} onClick={() => void approve(wallet)} wait={approveWait.wait}>
              {t('treasury.approveAction', locale)}
              {which}
            </WaitButton>
          ) : null}
          {offersPayOut ? (
            <WaitButton busy={props.busy} locale={locale} onClick={() => void carryOut(wallet)} variant={offersApprove ? 'outline' : undefined} wait={payOutWait.wait}>
              {t('treasury.payOutAction', locale)}
              {which}
            </WaitButton>
          ) : null}
        </div>
      ) : null}
      <OutcomeLine locale={locale} outcome={outcome} />
    </div>
  );
}

/**
 * The connected wallet's place in the group, and the forms it may use: anyone
 * pays in, a member proposes, the owner gives memberships. Drawn only for a
 * wallet that can press something; until then the wallet card says what is
 * missing.
 */
export function TakePart(
  props: StepProps & {
    readonly seat: Seat;
    readonly board: ShownBoard;
    readonly membershipId: string;
    readonly treasuryId: string;
  },
) {
  const { locale, seat, board } = props;
  if (seat.kind === 'none') return null;
  const step = { locale, busy: props.busy, onBusy: props.onBusy, onDone: props.onDone };
  return (
    <Card className="hall-seat" data-treasury-seat={seat.kind}>
      <CardHeader>
        <CardTitle>{t('treasury.takePartTitle', locale)}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {seat.kind === 'reading' ? (
          <p className="hall-quiet" role="status">
            {t('treasury.seatReading', locale)}
          </p>
        ) : null}
        {seat.kind === 'problem' ? <ProblemLine>{seat.words}</ProblemLine> : null}
        {seat.kind === 'seated' ? (
          <>
            <div className="hall-seat-place">
              {seatWords(seat, locale).map((line) => (
                <p className="m-0" key={line}>
                  {line}
                </p>
              ))}
            </div>
            <PayInForm {...step} testMoney={seat.testMoney} treasuryId={props.treasuryId} wallet={seat.address} />
            {seat.member ? <ProposeForm {...step} treasuryId={props.treasuryId} wallet={seat.address} /> : null}
            {seat.owner ? (
              <GiveForm
                {...step}
                members={board.members}
                membershipId={props.membershipId}
                mostMembers={board.mostMembers}
                owner={seat.address}
                ownerIsMember={seat.member}
              />
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
