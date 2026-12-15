/**
 * What the shared treasury's page shows, decided from what it knows.
 *
 * The page (`treasury-area.tsx`) finds things out one at a time: whether the
 * two contracts are published, what they answer, what the wallet card reports
 * (`wallet-report.ts`), whether the connected wallet is a member, and where it
 * stands on each proposal. The functions here turn what is known so far into
 * exactly one thing to show, so every combination is decided in one place, and
 * the checks in `tests/` hold it without a browser, a wallet or a network.
 *
 * The rules it keeps:
 *  - Before both contracts are published, nothing is read from the network.
 *    The page explains itself with an example made from fixed numbers.
 *  - A control is drawn only where a press can succeed: a wallet needs test XLM
 *    for the network's small fee, only a member proposes and approves, only the
 *    owner gives memberships, and a pay-out waits until the treasury holds
 *    enough.
 *  - A member reads the whole address a payment goes to before approving it.
 *  - A contract that is gone after the test network was cleared is an ordinary
 *    state, in words, never an error.
 *
 * What a wallet's own step checks and how it ends is in `treasury-steps.ts`.
 *
 * Pure, with no network. The clock is always handed in.
 */

import { formatDate, formatDecimal, formatTime } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { CallProblem } from '../lib/shared-treasury/signed-call.ts';
import type { MemberReading, MembershipReading } from '../lib/stellar/membership.ts';
import { formatTestMoney, toStroops } from '../lib/stellar/network.ts';
import type { StellarProblem } from '../lib/stellar/network.ts';
import { powerNeeded, proposalStage } from '../lib/stellar/treasury.ts';
import type { Proposal, ProposalStage, ProposalsReading, StandingReading, TreasuryReading } from '../lib/stellar/treasury.ts';

import { problemWords } from './stellar-problems.ts';
import { shortAddress } from './wallet-report.ts';
import type { WalletReport } from './wallet-report.ts';

const NOTHING = BigInt(0);
const HUNDRED = BigInt(100);

/** An amount of test XLM in words: "12.5 test XLM", "12,5 test XLM". */
export function testMoneyWords(stroops: bigint, locale: Locale): string {
  return t('stellar.testMoney', locale, { amount: formatDecimal(formatTestMoney(stroops), locale) });
}

/* ------------------------------------------------------------------------ */
/* The board: the treasury and its proposals                                */
/* ------------------------------------------------------------------------ */

/** What the two contracts answered as the page read them. */
export type BoardReadings = {
  readonly membership: MembershipReading;
  readonly treasury: TreasuryReading;
  /** The newest proposals. */
  readonly proposals: ProposalsReading;
  /** Each further reading of older proposals that the person asked for, in the order read. */
  readonly older?: readonly ProposalsReading[];
};

/** A treasury that was read. */
export type ShownBoard = {
  readonly kind: 'shown';
  /** The wallet that gives memberships. */
  readonly owner: string;
  readonly members: number;
  readonly mostMembers: number;
  /** How many days a proposal stays open. */
  readonly openDays: number;
  /** The test XLM the treasury holds, in its smallest unit. */
  readonly balance: bigint;
  /** The proposals shown, the newest first: the newest ten, then each older reading the person asked for. */
  readonly proposals: readonly Proposal[];
  /** How many proposals are older than the oldest one shown. Above zero, the board offers to show older ones. */
  readonly olderLeft: number;
  /** How many readings of older proposals are shown. */
  readonly olderShown: number;
  /** Why the last reading of older proposals did not come, or `null`. The newer ones stay shown. */
  readonly olderProblem: StellarProblem | null;
  /** The clock when this was read, in seconds since 1970: a proposal's days are counted against it. */
  readonly readAt: number;
};

export type BoardView =
  /** Not both contracts are published yet. Nothing is read. */
  | { readonly kind: 'not-published' }
  | { readonly kind: 'reading' }
  | ShownBoard
  /** No contract at the published address: the test network was cleared. An ordinary state. */
  | { readonly kind: 'gone' }
  /** A contract's record needs restoring before it answers. An ordinary state. */
  | { readonly kind: 'archived' }
  | { readonly kind: 'problem'; readonly reason: StellarProblem };

/** The board for contracts that are published (`published`) and read as `readings` (`null`: still being read) at `readAt`. */
export function boardView(published: boolean, readings: BoardReadings | null, readAt: number): BoardView {
  if (!published) return { kind: 'not-published' };
  if (readings === null) return { kind: 'reading' };
  const { membership, treasury, proposals } = readings;
  const failed = [membership, treasury, proposals].filter((reading) => !reading.ok).map((reading) => (reading as CallProblem).reason);
  if (failed.includes('contract-not-found')) return { kind: 'gone' };
  if (failed.includes('contract-archived')) return { kind: 'archived' };
  if (!membership.ok || !treasury.ok || !proposals.ok) return { kind: 'problem', reason: failed[0] };
  const listed = [...proposals.proposals];
  let olderShown = 0;
  let olderProblem: StellarProblem | null = null;
  // An older reading that failed stops the list there: the newer proposals stay, and the board says why.
  for (const reading of readings.older ?? []) {
    if (!reading.ok) {
      olderProblem = reading.reason;
      break;
    }
    listed.push(...reading.proposals);
    olderShown += 1;
  }
  return {
    kind: 'shown',
    owner: membership.owner,
    members: membership.members,
    mostMembers: membership.mostMembers,
    openDays: treasury.openDays,
    balance: treasury.balance,
    proposals: listed,
    // Proposals are numbered from 1, so the oldest one shown says how many came before it.
    olderLeft: listed.length === 0 ? 0 : listed[listed.length - 1].id - 1,
    olderShown,
    olderProblem,
    readAt,
  };
}

/**
 * The board after reading again. A reading that failed for a passing reason
 * (the network is busy or out of reach) keeps the treasury that was already
 * shown and marks it `stale`, so a form never vanishes under a line that says
 * its step went through. A treasury that is gone or archived replaces it.
 */
export function keptBoard(previous: BoardView, next: BoardView): { readonly board: BoardView; readonly stale: boolean } {
  if (previous.kind === 'shown' && next.kind === 'problem') return { board: previous, stale: true };
  return { board: next, stale: false };
}

/**
 * Which board the page has to lay out. It chooses a shape of the page's grid
 * and nothing else (`.hall-layout` in `globals.css`):
 *  - `none`: a treasury that is gone, put away or out of reach has no board.
 *  - `example`: before publishing, the board is the example.
 *  - `bare`: a treasury that was read and holds no proposal yet.
 *  - `drawn`: every other board.
 */
export function boardShape(board: BoardView): 'none' | 'example' | 'bare' | 'drawn' {
  if (board.kind === 'not-published') return 'example';
  if (board.kind === 'reading') return 'drawn';
  if (board.kind === 'shown') return board.proposals.length === 0 ? 'bare' : 'drawn';
  return 'none';
}

/**
 * How long the balance's words are, in two steps, so the band sets a long
 * balance in smaller figures and never breaks inside the number: `long` from
 * 15 characters, `longer` from 21, and nothing for a balance that fits as it is.
 */
export function balanceLength(balanceWords: string): 'long' | 'longer' | undefined {
  if (balanceWords.length > 20) return 'longer';
  return balanceWords.length > 14 ? 'long' : undefined;
}

/** "3 of 50": the memberships given, of the most there can be. */
export function membersWords(members: number, mostMembers: number, locale: Locale): string {
  return t('treasury.membersCount', locale, { members: String(members), most: String(mostMembers) });
}

/** How many of the memberships are given, as a whole number from 0 to 100, for the meter under the count. */
export function membersShare(members: number, mostMembers: number): number {
  if (mostMembers <= 0) return 0;
  return Math.min(100, Math.max(0, Math.floor((members * 100) / mostMembers)));
}

/** "7 days", "1 day": how long a proposal stays open. */
export function openDaysWords(days: number, locale: Locale): string {
  return days === 1 ? t('treasury.openDaysOne', locale) : t('treasury.openDays', locale, { days: String(days) });
}

/* ------------------------------------------------------------------------ */
/* One proposal on the board                                                */
/* ------------------------------------------------------------------------ */

/** One proposal as the board draws it: every line already in words. */
export type NoticeView = {
  readonly id: number;
  readonly title: string;
  /** The reason the proposer wrote, or a line saying that it cannot be shown. */
  readonly reason: string;
  /** How much goes to whom, with the receiver's address shortened. */
  readonly payWords: string;
  /**
   * The receiver's whole address, for a member to compare, letter by letter,
   * with the address they were given before they approve. `null` in the
   * example, whose wallets are made up.
   */
  readonly receiverAddress: string | null;
  readonly byWords: string;
  /** The proposer's whole address; `null` in the example. */
  readonly proposerAddress: string | null;
  readonly stage: ProposalStage;
  readonly stageWords: string;
  /** "2 of 5 votes". */
  readonly tallyWords: string;
  /** "3 needed". */
  readonly neededWords: string;
  /** How much of the voting power approved, from 0 to 100, for the bar. */
  readonly share: number;
  /** Where "more than half" sits on the bar, from 0 to 100. */
  readonly neededShare: number;
  /** Until when it is open, or when it ended; `null` once it is paid. */
  readonly whenWords: string | null;
};

type NoticeParts = {
  readonly id: number;
  readonly reason: string;
  readonly amount: bigint;
  /** The receiver and the proposer as the lines show them: shortened. */
  readonly receiver: string;
  readonly proposer: string;
  readonly receiverAddress: string | null;
  readonly proposerAddress: string | null;
  readonly stage: ProposalStage;
  readonly approved: bigint;
  readonly total: bigint;
  readonly whenWords: string | null;
};

function stageWords(stage: ProposalStage, locale: Locale): string {
  switch (stage) {
    case 'open':
      return t('treasury.stageOpen', locale);
    case 'ready':
      return t('treasury.stageReady', locale);
    case 'paid':
      return t('treasury.stagePaid', locale);
    case 'ended':
      return t('treasury.stageEnded', locale);
  }
}

/** A share of `total` as a whole number from 0 to 100. */
function shareOf(part: bigint, total: bigint): number {
  if (total <= NOTHING) return 0;
  const share = Number((part * HUNDRED) / total);
  return Math.min(100, Math.max(0, share));
}

function notice(parts: NoticeParts, locale: Locale): NoticeView {
  const needed = powerNeeded({ totalPower: parts.total });
  return {
    id: parts.id,
    title: t('treasury.noticeNumber', locale, { number: String(parts.id) }),
    // A reason with nothing in it that can be shown still has its proposal on the board.
    reason: parts.reason === '' ? t('treasury.reasonUnreadable', locale) : parts.reason,
    payWords: t('treasury.noticePay', locale, { amount: testMoneyWords(parts.amount, locale), receiver: parts.receiver }),
    receiverAddress: parts.receiverAddress,
    byWords: t('treasury.noticeBy', locale, { proposer: parts.proposer }),
    proposerAddress: parts.proposerAddress,
    stage: parts.stage,
    stageWords: stageWords(parts.stage, locale),
    tallyWords: t('treasury.tally', locale, { approved: String(parts.approved), total: String(parts.total) }),
    neededWords: t('treasury.tallyNeeded', locale, { needed: String(needed) }),
    share: shareOf(parts.approved, parts.total),
    neededShare: shareOf(needed, parts.total),
    whenWords: parts.whenWords,
  };
}

/** A moment (seconds since 1970) as the reader writes a day and a time, in their own time zone. */
export function momentWords(seconds: number, locale: Locale): string {
  const moment = new Date(seconds * 1000);
  return `${formatDate(moment, locale)} ${formatTime(moment, locale)}`;
}

/** `proposal` as the board draws it at `nowSeconds` (seconds since 1970). */
export function noticeView(proposal: Proposal, nowSeconds: number, locale: Locale): NoticeView {
  const stage = proposalStage(proposal, nowSeconds);
  const when = momentWords(proposal.closesAt, locale);
  const whenWords = stage === 'paid' ? null : stage === 'ended' ? t('treasury.endedOn', locale, { when }) : t('treasury.openUntil', locale, { when });
  return notice(
    {
      id: proposal.id,
      reason: proposal.reason,
      amount: proposal.amount,
      receiver: shortAddress(proposal.receiver),
      proposer: shortAddress(proposal.proposer),
      receiverAddress: proposal.receiver,
      proposerAddress: proposal.proposer,
      stage,
      approved: proposal.approvedPower,
      total: proposal.totalPower,
      whenWords,
    },
    locale,
  );
}

/* ------------------------------------------------------------------------ */
/* The example shown before publishing                                      */
/* ------------------------------------------------------------------------ */

/** An example treasury, every line in words. Made from the fixed numbers below: no network, no clock. */
export type ExampleView = {
  readonly balanceWords: string;
  readonly membersWords: string;
  /** How many of the example's memberships are given, from 0 to 100, for the meter. */
  readonly membersShare: number;
  readonly openDaysWords: string;
  readonly notices: readonly NoticeView[];
};

const EXAMPLE_MEMBERS = BigInt(5);

/** Test XLM in its smallest unit, for a whole amount written here. */
function wholeTestMoney(amount: number): bigint {
  return toStroops(String(amount)) ?? NOTHING;
}

/**
 * The example a person sees before the contracts are published: a group of
 * five with one proposal still open, one approved and ready, and one paid. The
 * wallets are shortened stand-ins, not real addresses, so no whole address is
 * shown for them.
 */
export function exampleView(locale: Locale): ExampleView {
  const daysLeft = (days: number) => t('treasury.exampleDaysLeft', locale, { days: String(days) });
  const madeUp = { receiverAddress: null, proposerAddress: null, total: EXAMPLE_MEMBERS };
  return {
    balanceWords: testMoneyWords(wholeTestMoney(310), locale),
    membersWords: membersWords(Number(EXAMPLE_MEMBERS), 50, locale),
    membersShare: membersShare(Number(EXAMPLE_MEMBERS), 50),
    openDaysWords: openDaysWords(7, locale),
    notices: [
      notice(
        { id: 3, reason: t('treasury.exampleReasonThree', locale), amount: wholeTestMoney(40), receiver: 'GDQ4…7KWP', proposer: 'GBR2…M5TA', stage: 'open', approved: BigInt(2), whenWords: daysLeft(5), ...madeUp },
        locale,
      ),
      notice(
        { id: 2, reason: t('treasury.exampleReasonTwo', locale), amount: wholeTestMoney(120), receiver: 'GCX7…J3NE', proposer: 'GAH6…V2QC', stage: 'ready', approved: BigInt(3), whenWords: daysLeft(2), ...madeUp },
        locale,
      ),
      notice(
        { id: 1, reason: t('treasury.exampleReasonOne', locale), amount: wholeTestMoney(75), receiver: 'GBL3…R6SD', proposer: 'GBR2…M5TA', stage: 'paid', approved: BigInt(4), whenWords: null, ...madeUp },
        locale,
      ),
    ],
  };
}

/* ------------------------------------------------------------------------ */
/* The connected wallet's place in the group                                */
/* ------------------------------------------------------------------------ */

/**
 * The one line shown where a wallet's buttons would be, while there is no
 * wallet that can press them. `null` when there is nothing to say: the card is
 * still looking, or the wallet is ready.
 */
export function walletHint(report: WalletReport, locale: Locale): string | null {
  switch (report.kind) {
    case 'checking':
      return null;
    case 'preview':
      return problemWords('open-in-browser', locale);
    case 'missing':
      return problemWords('wallet-missing', locale);
    case 'not-connected':
      return t('treasury.connectFirst', locale);
    case 'wrong-network':
      return problemWords('wrong-network', locale);
    case 'connected':
      return report.testMoney === NOTHING ? problemWords('not-funded', locale) : null;
  }
}

/** What the connected wallet may do here. */
export type Seat =
  /** No wallet that can press anything: `hint` says why, when there is something to say. */
  | { readonly kind: 'none'; readonly hint: string | null }
  /** A wallet with test XLM, while the page reads whether it is a member. */
  | { readonly kind: 'reading'; readonly address: string }
  | { readonly kind: 'problem'; readonly address: string; readonly words: string }
  | {
      readonly kind: 'seated';
      readonly address: string;
      /** The wallet that gives memberships. */
      readonly owner: boolean;
      /** Holds a membership now. */
      readonly member: boolean;
      /** Its test XLM, in the smallest unit: always above zero here. */
      readonly testMoney: bigint;
    };

/** The seat of the wallet the card reports, on `board`, once `member` (`null`: still being read) is known. */
export function seatView(report: WalletReport, board: BoardView, member: MemberReading | null, locale: Locale): Seat {
  if (report.kind !== 'connected' || report.testMoney === null || report.testMoney === NOTHING) {
    return { kind: 'none', hint: walletHint(report, locale) };
  }
  if (board.kind !== 'shown') return { kind: 'none', hint: null };
  if (member === null) return { kind: 'reading', address: report.address };
  if (!member.ok) return { kind: 'problem', address: report.address, words: problemWords(member.reason, locale) };
  return { kind: 'seated', address: report.address, owner: board.owner === report.address, member: member.member, testMoney: report.testMoney };
}

/** What a seated wallet is told about its place. */
export function seatWords(seat: Extract<Seat, { kind: 'seated' }>, locale: Locale): readonly string[] {
  if (seat.owner) {
    return seat.member ? [t('treasury.seatOwner', locale), t('treasury.seatMember', locale)] : [t('treasury.seatOwner', locale), t('treasury.seatOwnerNotMember', locale)];
  }
  return [seat.member ? t('treasury.seatMember', locale) : t('treasury.seatGuest', locale)];
}

/** What a proposal offers the seated wallet. */
export type NoticeActions = {
  /** `offer`: an Approve button. `done`: it approved. `came-later`: a member whose membership does not count for this proposal. */
  readonly approve: 'offer' | 'done' | 'came-later' | 'none';
  /** `offer`: a Pay out button. `waits-for-money`: approved, but the treasury holds too little. */
  readonly payOut: 'offer' | 'waits-for-money' | 'none';
};

/**
 * What `proposal`, at `stage`, offers `seat`, whose standing on it is
 * `standing` (`null`: not read), in a treasury that holds `balance`.
 */
export function noticeActions(
  proposal: Pick<Proposal, 'amount'>,
  stage: ProposalStage,
  seat: Seat,
  standing: StandingReading | null,
  balance: bigint,
): NoticeActions {
  const live = stage === 'open' || stage === 'ready';
  const seated = seat.kind === 'seated';
  let approve: NoticeActions['approve'] = 'none';
  if (live && seated && standing !== null && standing.ok) {
    if (standing.approved) approve = 'done';
    else if (standing.power > NOTHING) approve = 'offer';
    else if (seat.member) approve = 'came-later';
  }
  let payOut: NoticeActions['payOut'] = 'none';
  if (stage === 'ready') {
    if (balance < proposal.amount) payOut = 'waits-for-money';
    else if (seated) payOut = 'offer';
  }
  return { approve, payOut };
}
