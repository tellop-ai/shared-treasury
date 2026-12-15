/**
 * The steps every change in this app goes through, whichever contract it is
 * for: prepared for the connected wallet, signed in that wallet, then sent.
 * `lib/stellar/membership.ts` and `lib/stellar/treasury.ts` both build on it.
 *
 * Every answer is `{ ok: true, ... }` or `{ ok: false, reason, code? }`, where
 * `reason` is one of `STELLAR_PROBLEMS` and `code` is the contract's own number
 * when it said no (`call-refused`).
 */

import { sendCall } from '../stellar/contract.ts';
import { signWithWallet } from '../stellar/freighter.ts';
import type { Endpoints, StellarProblem } from '../stellar/network.ts';

/** A call that did not go ahead, and why. `code` is the contract's own number when it refused. */
export type CallProblem = { readonly ok: false; readonly reason: StellarProblem; readonly code?: number };

/** A change prepared for the connected wallet to sign. */
export type PreparedChange = { readonly ok: true; readonly xdr: string } | CallProblem;

/** How a change ended. `hash` is its reference on the network, set when it is, or may be, there. */
export type SentChange =
  | { readonly ok: true; readonly hash: string }
  | (CallProblem & { readonly hash: string | null });

/** The steps of a change, in order, so a page can say what it waits for. */
export type CallStage = 'preparing' | 'signing' | 'sending';

/** An answer that is not the shape this app's contracts give. */
export const UNEXPECTED_ANSWER: CallProblem = Object.freeze({ ok: false, reason: 'unexpected-answer' });

/** The reason of a failed call, with the contract's own number only when it gave one. */
export function problemOf(answer: { readonly reason: StellarProblem; readonly code?: number }): CallProblem {
  return answer.code === undefined ? { ok: false, reason: answer.reason } : { ok: false, reason: answer.reason, code: answer.code };
}

/** `prepareCall`'s answer as a {@link PreparedChange}. */
export function preparedChange(
  prepared: { readonly ok: true; readonly xdr: string } | { readonly ok: false; readonly reason: StellarProblem; readonly code?: number },
): PreparedChange {
  return prepared.ok ? { ok: true, xdr: prepared.xdr } : problemOf(prepared);
}

/**
 * Sends what the wallet signed and waits a bounded time. One that may still go
 * through is `still-pending` with its `hash`; one refused on the network keeps
 * its `hash` too. One the network never took has none.
 */
export async function sendSignedChange(signedXdr: string, endpoints?: Endpoints): Promise<SentChange> {
  const sent = await sendCall(signedXdr, endpoints);
  if (sent.ok) return { ok: true, hash: sent.hash };
  const hash = sent.hash ?? null;
  if (sent.status === 'pending') return { ok: false, reason: 'still-pending', hash };
  return { ...problemOf(sent), hash: sent.status === 'failed' ? hash : null };
}

/** One change from start to end: prepared, signed in `wallet`, sent. Each step is told to `onStage` first. */
export async function signAndSend(
  wallet: string,
  prepare: () => Promise<PreparedChange>,
  onStage: (stage: CallStage) => void,
  endpoints?: Endpoints,
): Promise<SentChange> {
  onStage('preparing');
  const prepared = await prepare();
  if (!prepared.ok) return { ...prepared, hash: null };
  onStage('signing');
  const signed = await signWithWallet(prepared.xdr, wallet);
  if (!signed.ok) return { ok: false, reason: signed.reason, hash: null };
  onStage('sending');
  return sendSignedChange(signed.signedXdr, endpoints);
}

/** For a caller that does not follow the steps. */
export const NO_STAGES = (): void => {};
