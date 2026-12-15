/**
 * What the shared treasury's page asks the network, and nothing else it asks.
 *
 * Two readings, both through the app's own calls in `lib/stellar/`:
 *  - {@link readBoard}, as the page loads once both contracts are published:
 *    the members, the treasury and its newest proposals. Three reads. Each
 *    time the person asked to see older proposals adds one read, so a proposal
 *    never drops out of reach behind newer ones.
 *  - {@link readWalletPlace}, after a wallet with test XLM is connected:
 *    whether it is a member, and where it stands on each proposal that can
 *    still be approved or paid out. One read, and one more for each of those.
 *
 * The page asks again once after one of its steps went through, and when the
 * person presses "Read again". Never on a timer.
 */

import { readIsMember, readMembership } from '../lib/stellar/membership.ts';
import type { MemberReading } from '../lib/stellar/membership.ts';
import type { Endpoints } from '../lib/stellar/network.ts';
import { proposalStage, readLatestProposals, readProposalsBefore, readStanding, readTreasury } from '../lib/stellar/treasury.ts';
import type { ProposalsReading, StandingReading } from '../lib/stellar/treasury.ts';

import type { BoardReadings, ShownBoard } from './treasury-view.ts';

/** Where the connected wallet stands on each proposal that is still open, by the proposal's number. */
export type Standings = Readonly<Record<number, StandingReading>>;

export const NO_STANDINGS: Standings = Object.freeze({});

/** The connected wallet's place in the group. */
export type WalletPlace = { readonly member: MemberReading; readonly standings: Standings };

/**
 * The two contracts' own readings: three reads, nothing signed, and then one
 * more for each of the `olderAsked` times the person asked for older proposals.
 */
export async function readBoard(membershipId: string, treasuryId: string, olderAsked: number = 0, endpoints?: Endpoints): Promise<BoardReadings> {
  const [membership, treasury, proposals] = await Promise.all([
    readMembership(membershipId, endpoints),
    readTreasury(treasuryId, endpoints),
    readLatestProposals(treasuryId, undefined, endpoints),
  ]);
  return { membership, treasury, proposals, older: await readOlder(treasuryId, proposals, olderAsked, endpoints) };
}

/**
 * Up to `asked` further readings, each of the proposals made before the oldest
 * one read so far. It stops at the first proposal ever made, and at a reading
 * that failed: nothing older can be placed after a gap.
 */
async function readOlder(treasuryId: string, newest: ProposalsReading, asked: number, endpoints?: Endpoints): Promise<readonly ProposalsReading[]> {
  const older: ProposalsReading[] = [];
  let last = newest;
  while (older.length < asked && last.ok && last.proposals.length > 0) {
    const oldest = last.proposals[last.proposals.length - 1].id;
    if (oldest <= 1) break;
    last = await readProposalsBefore(treasuryId, oldest, undefined, endpoints);
    older.push(last);
  }
  return older;
}

/**
 * Whether `wallet` is a member, and where it stands on each proposal of
 * `board` that was still open or ready when the board was read. A proposal
 * that is paid or ended offers nothing, so nothing is read for it.
 */
export async function readWalletPlace(
  membershipId: string,
  treasuryId: string,
  wallet: string,
  board: ShownBoard,
  endpoints?: Endpoints,
): Promise<WalletPlace> {
  const live = board.proposals.filter((proposal) => {
    const stage = proposalStage(proposal, board.readAt);
    return stage === 'open' || stage === 'ready';
  });
  const [member, ...standings] = await Promise.all([
    readIsMember(membershipId, wallet, endpoints),
    ...live.map((proposal) => readStanding(treasuryId, proposal.id, wallet, endpoints)),
  ]);
  return { member, standings: Object.fromEntries(live.map((proposal, at) => [proposal.id, standings[at]])) };
}
