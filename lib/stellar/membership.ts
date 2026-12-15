/**
 * The app's calls to its `membership` contract (`contracts/membership/`): the
 * owner gives a wallet one membership of the shared treasury, at most 50 in
 * all, and anyone reads who is a member.
 *
 * Built on the three general calls of `contract.ts`, as `docs/stellar/contracts.md`
 * says ("Calling it from the page"):
 *
 *  - {@link readMembership}: the owner's wallet, how many memberships are given
 *    and the most there can be, in one read, nothing signed;
 *  - {@link readIsMember}: whether one wallet holds a membership, one read;
 *  - {@link prepareGive}: the owner's give, prepared for the owner's wallet;
 *  - {@link giveMembership}: prepared, signed in the wallet and sent, each step
 *    reported through `onStage`.
 *
 * Every answer is `{ ok: true, ... }` or `{ ok: false, reason, code? }`. When
 * the contract itself says no, `reason` is `call-refused` and `code` is one of
 * {@link MEMBERSHIP_REFUSALS}. Every answer the network gives is checked for
 * its shape before use.
 *
 * The treasury asks this contract about voting power by itself; no page does.
 * The contract's address comes from its record, through
 * `loadContractRecord('membership')` on the server; never written here.
 */

import { NO_STAGES, UNEXPECTED_ANSWER, preparedChange, problemOf, signAndSend } from '../shared-treasury/signed-call.ts';
import type { CallProblem, CallStage, PreparedChange, SentChange } from '../shared-treasury/signed-call.ts';
import { prepareCall, readContract } from './contract.ts';
import { isRecord } from './http.ts';
import { isAccountAddress, isContractAddress } from './network.ts';
import type { Endpoints } from './network.ts';

/**
 * The numbers the contract refuses a give with. A wallet that is not the
 * owner gets no number: its give is `needs-another-signature`.
 */
export const MEMBERSHIP_REFUSALS = Object.freeze({
  /** This wallet already holds a membership. */
  alreadyMember: 900,
  /** Every membership has been given. */
  noMembershipLeft: 106,
} as const);

export type MembershipReading =
  | {
      readonly ok: true;
      /** The owner's wallet: the only one that gives memberships. */
      readonly owner: string;
      /** How many memberships have been given. */
      readonly members: number;
      /** The most memberships there can ever be. */
      readonly mostMembers: number;
    }
  | CallProblem;

export type MemberReading = { readonly ok: true; readonly member: boolean } | CallProblem;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** The owner, the memberships given and the most there can be: one read, nothing signed. */
export async function readMembership(contractId: string, endpoints?: Endpoints): Promise<MembershipReading> {
  const reading = await readContract(contractId, 'summary', [], endpoints);
  if (!reading.ok) return problemOf(reading);
  const summary = reading.value;
  if (!isRecord(summary)) return UNEXPECTED_ANSWER;
  const { owner, members, most_members: mostMembers } = summary;
  if (!isAccountAddress(owner) && !isContractAddress(owner)) return UNEXPECTED_ANSWER;
  if (!isCount(members) || !isCount(mostMembers) || members > mostMembers) return UNEXPECTED_ANSWER;
  return { ok: true, owner, members, mostMembers };
}

/** Whether `wallet` (`G...`) holds a membership: one read, nothing signed. */
export async function readIsMember(contractId: string, wallet: string, endpoints?: Endpoints): Promise<MemberReading> {
  if (!isAccountAddress(wallet)) return { ok: false, reason: 'invalid-address' };
  const reading = await readContract(contractId, 'is_member', [{ type: 'address', value: wallet }], endpoints);
  if (!reading.ok) return problemOf(reading);
  return typeof reading.value === 'boolean' ? { ok: true, member: reading.value } : UNEXPECTED_ANSWER;
}

/** The owner's give of one membership to the wallet `to` (`G...`), prepared for the owner's wallet to sign. */
export async function prepareGive(contractId: string, owner: string, to: string, endpoints?: Endpoints): Promise<PreparedChange> {
  if (!isAccountAddress(to)) return { ok: false, reason: 'invalid-address' };
  return preparedChange(await prepareCall(contractId, 'give', [{ type: 'address', value: to }], owner, endpoints));
}

/** The owner gives `to` one membership: prepared, signed in the owner's wallet, sent. */
export function giveMembership(
  contractId: string,
  owner: string,
  to: string,
  onStage: (stage: CallStage) => void = NO_STAGES,
  endpoints?: Endpoints,
): Promise<SentChange> {
  return signAndSend(owner, () => prepareGive(contractId, owner, to, endpoints), onStage, endpoints);
}
