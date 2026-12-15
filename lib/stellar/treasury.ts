/**
 * The app's calls to its `treasury` contract (`contracts/treasury/`): group
 * test XLM that leaves only after members who hold more than half of the
 * voting power approve a proposed payment.
 *
 * Built on the three general calls of `contract.ts`, as `docs/stellar/contracts.md`
 * says ("Calling it from the page"):
 *
 *  - {@link readTreasury}: the treasury's values, the test XLM it holds and how
 *    many proposals were made, in one read;
 *  - {@link readLatestProposals}: the newest proposals first, in one read;
 *    {@link readProposalsBefore}: the ones made before a proposal, in one
 *    read, so a page can go back ten at a time;
 *    {@link readProposal}: one proposal by its number;
 *  - {@link readStanding}: one wallet's voting power for one proposal, and
 *    whether it approved;
 *  - {@link payIn}, {@link proposePayment}, {@link approveProposal} and
 *    {@link payOut}: a change prepared for the connected wallet, signed in it
 *    and sent, each step reported through `onStage`. Each has a `prepare...`
 *    beside it that stops before the wallet is asked;
 *  - {@link proposalStage}, {@link powerNeeded}, {@link reasonProblemOf} and
 *    {@link reasonFits}: the contract's own rules, for a page to show before
 *    anything is sent.
 *
 * Every answer is `{ ok: true, ... }` or `{ ok: false, reason, code? }`. When
 * the contract itself says no, `reason` is `call-refused` and `code` is one of
 * {@link TREASURY_REFUSALS}. Every answer the network gives is checked for its
 * shape before use. Test XLM is counted in its smallest unit, as a `bigint`.
 *
 * A proposal's reason is the one thing here that a member writes freely, so it
 * is read with care: whatever is stored, a proposal still reads, and its
 * reason comes back as plain words on one line, or empty when nothing in it
 * can be shown. One odd reason never hides the other proposals.
 *
 * The contract's address comes from its record, through
 * `loadContractRecord('treasury')` on the server; never written here.
 */

import { NO_STAGES, UNEXPECTED_ANSWER, preparedChange, problemOf, signAndSend } from '../shared-treasury/signed-call.ts';
import type { CallProblem, CallStage, PreparedChange, SentChange } from '../shared-treasury/signed-call.ts';
import { prepareCall, readContract } from './contract.ts';
import type { ContractArgument } from './contract.ts';
import { isRecord } from './http.ts';
import { MAX_STROOPS, isAccountAddress, isContractAddress } from './network.ts';
import type { Endpoints } from './network.ts';

/** The most proposals one reading of a list of proposals answers (the contract's own limit). */
export const MOST_LISTED = 10;

/** The longest reason, in bytes (the contract's own limit). A letter such as "ş" takes two. */
export const MOST_REASON_BYTES = 160;

/** The largest proposal number the contract can hold. */
const MOST_PROPOSALS = 4_294_967_295;

/** The numbers the contract refuses a call with. 910 is refused at publish, so no page meets it. */
export const TREASURY_REFUSALS = Object.freeze({
  /** An amount of zero or less. */
  amountNotPositive: 911,
  /** The wallet that pays in holds less test XLM than the amount. */
  notEnoughTestMoney: 912,
  /** The wallet that proposes held no membership just before the proposal. */
  notAMember: 913,
  /** The reason is empty or longer than {@link MOST_REASON_BYTES}. */
  reasonLengthWrong: 914,
  /** No proposal has this number. */
  noSuchProposal: 915,
  /** The proposal's days are over: it ended unused. */
  proposalEnded: 916,
  /** The proposal was already paid out. */
  alreadyPaid: 917,
  /** This member already approved the proposal. */
  alreadyApproved: 918,
  /** The wallet held no membership when the proposal was made. */
  noPowerForProposal: 919,
  /** The approvals do not hold more than half of the voting power yet. */
  notEnoughApprovals: 920,
  /** The treasury holds less test XLM than the proposal's amount. */
  notEnoughInTreasury: 921,
  /** The reason is not plain text on one line. */
  reasonNotText: 922,
} as const);

/* ------------------------------------------------------------------------ */
/* What the contract answers                                                */
/* ------------------------------------------------------------------------ */

export type TreasuryReading =
  | {
      readonly ok: true;
      /** The membership contract whose voting power counts. */
      readonly membership: string;
      /** The test money's contract. */
      readonly moneyContract: string;
      /** How many days a proposal stays open. */
      readonly openDays: number;
      /** The test XLM the treasury holds, in its smallest unit. */
      readonly balance: bigint;
      /** How many proposals have been made: the newest proposal's number. */
      readonly proposals: number;
    }
  | CallProblem;

/** One proposed payment, as it stands. */
export type Proposal = {
  /** Its number: 1 for the first proposal. */
  readonly id: number;
  /** The member who proposed it. */
  readonly proposer: string;
  /** Who the payment goes to. */
  readonly receiver: string;
  /** The test XLM to pay, in its smallest unit. */
  readonly amount: bigint;
  /** The short reason the proposer wrote, as plain words on one line. Empty when nothing in it can be shown. */
  readonly reason: string;
  /** When it was made, in seconds since 1970. */
  readonly madeAt: number;
  /** When it ends unused, in seconds since 1970: it is open while the clock is before this. */
  readonly closesAt: number;
  /** The ledger whose voting power counts: the one just before the proposal. */
  readonly powerLedger: number;
  /** The voting power of all members together in that ledger. */
  readonly totalPower: bigint;
  /** The voting power of the members who approved so far. */
  readonly approvedPower: bigint;
  /** Whether the payment was carried out. */
  readonly paid: boolean;
};

export type ProposalReading = { readonly ok: true; readonly proposal: Proposal } | CallProblem;

export type ProposalsReading = { readonly ok: true; readonly proposals: readonly Proposal[] } | CallProblem;

export type StandingReading =
  | {
      readonly ok: true;
      /** The voting power the wallet had when the proposal was made: 0 means it cannot approve. */
      readonly power: bigint;
      /** Whether the wallet approved the proposal. */
      readonly approved: boolean;
    }
  | CallProblem;

/** Where a proposal stands: paid out, ended unused, approved and ready to pay out, or still open for approvals. */
export type ProposalStage = 'paid' | 'ended' | 'ready' | 'open';

/* ------------------------------------------------------------------------ */
/* The contract's own rules, for a page to show                             */
/* ------------------------------------------------------------------------ */

/** The smallest voting power that is more than half of the proposal's total: 3 of 4, and 3 of 5. */
export function powerNeeded(proposal: Pick<Proposal, 'totalPower'>): bigint {
  return proposal.totalPower / BigInt(2) + BigInt(1);
}

/** Where `proposal` stands at `nowSeconds` (seconds since 1970), by the contract's own rules. */
export function proposalStage(
  proposal: Pick<Proposal, 'paid' | 'closesAt' | 'approvedPower' | 'totalPower'>,
  nowSeconds: number,
): ProposalStage {
  if (proposal.paid) return 'paid';
  if (nowSeconds >= proposal.closesAt) return 'ended';
  return proposal.approvedPower >= powerNeeded(proposal) ? 'ready' : 'open';
}

/** Why the contract would not take a reason: nothing written, too long, or not plain text on one line. */
export type ReasonProblem = 'empty' | 'too-long' | 'not-plain';

/** A line break, a tab and the other control characters: the ones the contract refuses in a reason. */
const CONTROL_CHARACTER = new RegExp('\\p{Cc}', 'u');

/**
 * Why the contract would not take `reason`, or `null` when it takes it: 1 to
 * {@link MOST_REASON_BYTES} bytes of plain text with no control character.
 */
export function reasonProblemOf(reason: string): ReasonProblem | null {
  const bytes = new TextEncoder().encode(reason).length;
  if (bytes === 0) return 'empty';
  if (bytes > MOST_REASON_BYTES) return 'too-long';
  return CONTROL_CHARACTER.test(reason) ? 'not-plain' : null;
}

/** Whether the contract takes `reason`. */
export function reasonFits(reason: unknown): reason is string {
  return typeof reason === 'string' && reasonProblemOf(reason) === null;
}

/* ------------------------------------------------------------------------ */
/* Shapes                                                                   */
/* ------------------------------------------------------------------------ */

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isAmount(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= BigInt(0);
}

function isAddress(value: unknown): value is string {
  return isAccountAddress(value) || isContractAddress(value);
}

/** A time the contract answers (a `u64`, read as a `bigint`) as seconds, or `null` when it is not one. */
function toSeconds(value: unknown): number | null {
  return typeof value === 'bigint' && value >= BigInt(0) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

/** A proposal's number: 1 or more, within the contract's own kind of number. */
function isProposalId(value: unknown): value is number {
  return isCount(value) && value >= 1 && value <= MOST_PROPOSALS;
}

/**
 * What a page cannot show as words on one line: control characters, marks
 * that cannot be seen, and the sign that stands for bytes that are no letters.
 */
const NOT_SHOWN = new RegExp('[\\p{Cc}\\p{Cf}\\p{Co}\\p{Zl}\\p{Zp}\\uFFFD]+', 'gu');

/**
 * A stored reason as plain words on one line, or `null` when it is no text at
 * all. The contract published with this app takes only plain text, but a page
 * shows whatever a treasury holds, so nothing here trusts that: what cannot be
 * shown is taken out, and a reason with nothing left reads as empty.
 */
function shownReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const words = value.replace(NOT_SHOWN, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(words).slice(0, MOST_REASON_BYTES).join('');
}

/** One proposal as the contract answers it, or `null` when it is not one. */
function toProposal(value: unknown): Proposal | null {
  if (!isRecord(value)) return null;
  const madeAt = toSeconds(value.made_at);
  const closesAt = toSeconds(value.closes_at);
  if (madeAt === null || closesAt === null || closesAt <= madeAt) return null;
  const { id, proposer, receiver, amount, power_ledger: powerLedger, total_power: totalPower, approved_power: approvedPower, paid } = value;
  const reason = shownReason(value.reason);
  if (!isProposalId(id) || !isAddress(proposer) || !isAddress(receiver)) return null;
  if (!isAmount(amount) || amount === BigInt(0) || reason === null) return null;
  if (!isCount(powerLedger) || !isAmount(totalPower) || !isAmount(approvedPower) || approvedPower > totalPower) return null;
  if (typeof paid !== 'boolean') return null;
  return { id, proposer, receiver, amount, reason, madeAt, closesAt, powerLedger, totalPower, approvedPower, paid };
}

/* ------------------------------------------------------------------------ */
/* Reading                                                                  */
/* ------------------------------------------------------------------------ */

const address = (value: string): ContractArgument => ({ type: 'address', value });
const whole = (value: number): ContractArgument => ({ type: 'u32', value: BigInt(value) });
const testMoney = (value: bigint): ContractArgument => ({ type: 'i128', value });

/** The treasury's values, the test XLM it holds and how many proposals were made: one read, nothing signed. */
export async function readTreasury(contractId: string, endpoints?: Endpoints): Promise<TreasuryReading> {
  const reading = await readContract(contractId, 'summary', [], endpoints);
  if (!reading.ok) return problemOf(reading);
  const summary = reading.value;
  if (!isRecord(summary)) return UNEXPECTED_ANSWER;
  const { membership, money_contract: moneyContract, open_days: openDays, balance, proposals } = summary;
  if (!isContractAddress(membership) || !isContractAddress(moneyContract)) return UNEXPECTED_ANSWER;
  if (!isCount(openDays) || openDays < 1 || !isAmount(balance) || !isCount(proposals)) return UNEXPECTED_ANSWER;
  return { ok: true, membership, moneyContract, openDays, balance, proposals };
}

/** The newest proposals first, at most `count` of them and never more than {@link MOST_LISTED}: one read, nothing signed. */
export async function readLatestProposals(
  contractId: string,
  count: number = MOST_LISTED,
  endpoints?: Endpoints,
): Promise<ProposalsReading> {
  if (!isCount(count) || count > MOST_LISTED) return { ok: false, reason: 'invalid-value' };
  const reading = await readContract(contractId, 'latest', [whole(count)], endpoints);
  return reading.ok ? toProposals(reading.value, count, MOST_PROPOSALS + 1) : problemOf(reading);
}

/**
 * The proposals made before proposal `id`, the newest of them first, at most
 * `count` and never more than {@link MOST_LISTED}: one read, nothing signed.
 * With the oldest proposal a page shows as `id`, this is the next ones back.
 */
export async function readProposalsBefore(
  contractId: string,
  id: number,
  count: number = MOST_LISTED,
  endpoints?: Endpoints,
): Promise<ProposalsReading> {
  if (!isProposalId(id) || !isCount(count) || count > MOST_LISTED) return { ok: false, reason: 'invalid-value' };
  const reading = await readContract(contractId, 'before', [whole(id), whole(count)], endpoints);
  return reading.ok ? toProposals(reading.value, count, id) : problemOf(reading);
}

/**
 * A list of proposals as the contract answers it: at most `count`, each
 * number below `before`, and the newest first with no number twice.
 */
function toProposals(value: unknown, count: number, before: number): ProposalsReading {
  if (!Array.isArray(value) || value.length > count) return UNEXPECTED_ANSWER;
  const proposals: Proposal[] = [];
  let above = before;
  for (const one of value) {
    const proposal = toProposal(one);
    if (proposal === null || proposal.id >= above) return UNEXPECTED_ANSWER;
    proposals.push(proposal);
    above = proposal.id;
  }
  return { ok: true, proposals };
}

/** Proposal `id` as it stands: one read, nothing signed. */
export async function readProposal(contractId: string, id: number, endpoints?: Endpoints): Promise<ProposalReading> {
  if (!isProposalId(id)) return { ok: false, reason: 'invalid-value' };
  const reading = await readContract(contractId, 'proposal', [whole(id)], endpoints);
  if (!reading.ok) return problemOf(reading);
  const proposal = toProposal(reading.value);
  return proposal === null || proposal.id !== id ? UNEXPECTED_ANSWER : { ok: true, proposal };
}

/** The voting power `wallet` (`G...`) had when proposal `id` was made, and whether it approved: one read, nothing signed. */
export async function readStanding(contractId: string, id: number, wallet: string, endpoints?: Endpoints): Promise<StandingReading> {
  if (!isAccountAddress(wallet)) return { ok: false, reason: 'invalid-address' };
  if (!isProposalId(id)) return { ok: false, reason: 'invalid-value' };
  const reading = await readContract(contractId, 'standing', [whole(id), address(wallet)], endpoints);
  if (!reading.ok) return problemOf(reading);
  const standing = reading.value;
  if (!isRecord(standing) || !isAmount(standing.power) || typeof standing.approved !== 'boolean') return UNEXPECTED_ANSWER;
  return { ok: true, power: standing.power, approved: standing.approved };
}

/* ------------------------------------------------------------------------ */
/* Changes, each prepared for the connected wallet                          */
/* ------------------------------------------------------------------------ */

/** An amount a payment can carry: above zero, within the network's limit. */
function isPayable(amount: unknown): amount is bigint {
  return typeof amount === 'bigint' && amount > BigInt(0) && amount <= MAX_STROOPS;
}

/** `wallet` pays `amount` of its own test XLM into the treasury, prepared for that wallet to sign. */
export async function preparePayIn(contractId: string, wallet: string, amount: bigint, endpoints?: Endpoints): Promise<PreparedChange> {
  if (!isPayable(amount)) return { ok: false, reason: 'invalid-amount' };
  return preparedChange(await prepareCall(contractId, 'pay_in', [address(wallet), testMoney(amount)], wallet, endpoints));
}

/** A member's proposal to pay `amount` to the wallet `receiver` (`G...`) for `reason`, prepared for the member's wallet to sign. */
export async function preparePropose(
  contractId: string,
  wallet: string,
  receiver: string,
  amount: bigint,
  reason: string,
  endpoints?: Endpoints,
): Promise<PreparedChange> {
  if (!isAccountAddress(receiver)) return { ok: false, reason: 'invalid-address' };
  if (!isPayable(amount)) return { ok: false, reason: 'invalid-amount' };
  if (!reasonFits(reason)) return { ok: false, reason: 'invalid-value' };
  const args = [address(wallet), address(receiver), testMoney(amount), { type: 'string', value: reason } as const];
  return preparedChange(await prepareCall(contractId, 'propose', args, wallet, endpoints));
}

/** A member's approval of proposal `id`, prepared for the member's wallet to sign. */
export async function prepareApprove(contractId: string, wallet: string, id: number, endpoints?: Endpoints): Promise<PreparedChange> {
  if (!isProposalId(id)) return { ok: false, reason: 'invalid-value' };
  return preparedChange(await prepareCall(contractId, 'approve', [address(wallet), whole(id)], wallet, endpoints));
}

/** The pay-out of the approved proposal `id`, prepared for `wallet`, which only sends it and pays the small fee. */
export async function preparePayOut(contractId: string, wallet: string, id: number, endpoints?: Endpoints): Promise<PreparedChange> {
  if (!isProposalId(id)) return { ok: false, reason: 'invalid-value' };
  return preparedChange(await prepareCall(contractId, 'pay_out', [whole(id)], wallet, endpoints));
}

/** `wallet` pays `amount` of its own test XLM into the treasury: prepared, signed in the wallet, sent. */
export function payIn(
  contractId: string,
  wallet: string,
  amount: bigint,
  onStage: (stage: CallStage) => void = NO_STAGES,
  endpoints?: Endpoints,
): Promise<SentChange> {
  return signAndSend(wallet, () => preparePayIn(contractId, wallet, amount, endpoints), onStage, endpoints);
}

/** A member proposes paying `amount` to `receiver` for `reason`: prepared, signed in the member's wallet, sent. */
export function proposePayment(
  contractId: string,
  wallet: string,
  receiver: string,
  amount: bigint,
  reason: string,
  onStage: (stage: CallStage) => void = NO_STAGES,
  endpoints?: Endpoints,
): Promise<SentChange> {
  return signAndSend(wallet, () => preparePropose(contractId, wallet, receiver, amount, reason, endpoints), onStage, endpoints);
}

/** A member approves proposal `id`: prepared, signed in the member's wallet, sent. */
export function approveProposal(
  contractId: string,
  wallet: string,
  id: number,
  onStage: (stage: CallStage) => void = NO_STAGES,
  endpoints?: Endpoints,
): Promise<SentChange> {
  return signAndSend(wallet, () => prepareApprove(contractId, wallet, id, endpoints), onStage, endpoints);
}

/** Anyone carries out the approved proposal `id`: prepared, signed in `wallet`, sent. */
export function payOut(
  contractId: string,
  wallet: string,
  id: number,
  onStage: (stage: CallStage) => void = NO_STAGES,
  endpoints?: Endpoints,
): Promise<SentChange> {
  return signAndSend(wallet, () => preparePayOut(contractId, wallet, id, endpoints), onStage, endpoints);
}
