/**
 * A wallet's own steps in the shared treasury, before and after the wallet is
 * asked: what was typed is checked here first, and how a step ended is said
 * here in words.
 *
 * The rules it keeps:
 *  - Typed values are checked before the wallet opens: an amount above zero
 *    that the wallet holds, a real wallet address, and a short reason in plain
 *    words on one line, by the contract's own rules.
 *  - Every number a contract refuses with has its own words ({@link refusalWords}).
 *
 * Pure, with no network.
 */

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { CallProblem, SentChange } from '../lib/shared-treasury/signed-call.ts';
import { MEMBERSHIP_REFUSALS } from '../lib/stellar/membership.ts';
import { isAccountAddress } from '../lib/stellar/network.ts';
import type { StellarProblem } from '../lib/stellar/network.ts';
import { TREASURY_REFUSALS, reasonProblemOf } from '../lib/stellar/treasury.ts';

import { amountProblemWords, readAmount } from './amount-text.ts';
import { problemWords } from './stellar-problems.ts';

/* ------------------------------------------------------------------------ */
/* Typed values, checked before the wallet opens                            */
/* ------------------------------------------------------------------------ */

export type PayInCheck = { readonly ok: true; readonly amount: bigint } | { readonly ok: false; readonly words: string };

/** A typed pay-in from a wallet that holds `testMoney`: an amount above zero, and no more than the wallet holds. */
export function checkPayIn(typed: string, testMoney: bigint, locale: Locale): PayInCheck {
  const amount = readAmount(typed, locale);
  if (!amount.ok) return { ok: false, words: amountProblemWords(amount.problem, locale) };
  if (amount.stroops > testMoney) return { ok: false, words: t('treasury.refusedNotEnoughInWallet', locale) };
  return { ok: true, amount: amount.stroops };
}

export type ProposalCheck =
  | { readonly ok: true; readonly receiver: string; readonly amount: bigint; readonly reason: string }
  | {
      readonly ok: false;
      /** The words under each field that cannot be used; `null` for a field that can. */
      readonly receiver: string | null;
      readonly amount: string | null;
      readonly reason: string | null;
    };

/** The words for a reason the contract would not take, or `null` for one it takes. Each key is written out, so Tellop's word checks see it. */
function reasonProblemWords(reason: string, locale: Locale): string | null {
  switch (reasonProblemOf(reason)) {
    case 'empty':
      return t('treasury.reasonEmpty', locale);
    case 'too-long':
      return t('treasury.reasonTooLong', locale);
    case 'not-plain':
      return t('treasury.reasonNotPlain', locale);
    case null:
      return null;
  }
}

/** A typed proposal: a wallet's address, an amount above zero and a short reason in plain words on one line. */
export function checkProposal(typed: { readonly receiver: string; readonly amount: string; readonly reason: string }, locale: Locale): ProposalCheck {
  const receiver = typed.receiver.trim();
  const reason = typed.reason.trim();
  const amount = readAmount(typed.amount, locale);
  const receiverWords = isAccountAddress(receiver) ? null : problemWords('invalid-address', locale);
  const reasonWords = reasonProblemWords(reason, locale);
  if (receiverWords === null && reasonWords === null && amount.ok) return { ok: true, receiver, amount: amount.stroops, reason };
  return { ok: false, receiver: receiverWords, amount: amount.ok ? null : amountProblemWords(amount.problem, locale), reason: reasonWords };
}

export type NewMemberCheck = { readonly ok: true; readonly wallet: string } | { readonly ok: false; readonly words: string };

/** A typed new member: a wallet's address. */
export function checkNewMember(typed: string, locale: Locale): NewMemberCheck {
  const wallet = typed.trim();
  return isAccountAddress(wallet) ? { ok: true, wallet } : { ok: false, words: problemWords('invalid-address', locale) };
}

/* ------------------------------------------------------------------------ */
/* How a step ended                                                         */
/* ------------------------------------------------------------------------ */

/** The steps a wallet takes on this page. */
export type Step = 'pay-in' | 'propose' | 'approve' | 'pay-out' | 'give';

/** The test money's contract refuses with 1 to 15; 10 is "this wallet holds too little". */
const TEST_MONEY_TOO_LITTLE = 10;
const TEST_MONEY_LAST_REFUSAL = 15;

/** The words for the number a contract refused `step` with. Each key is written out, so Tellop's word checks see it. */
function refusalNumberWords(code: number, step: Step, locale: Locale): string | null {
  if (step === 'give') {
    if (code === MEMBERSHIP_REFUSALS.alreadyMember) return t('treasury.refusedAlreadyMember', locale);
    if (code === MEMBERSHIP_REFUSALS.noMembershipLeft) return t('treasury.refusedNoMembershipLeft', locale);
    return null;
  }
  switch (code) {
    case TREASURY_REFUSALS.amountNotPositive:
      return t('treasury.refusedAmount', locale);
    case TREASURY_REFUSALS.notEnoughTestMoney:
      return t('treasury.refusedNotEnoughInWallet', locale);
    case TREASURY_REFUSALS.notAMember:
      return t('treasury.refusedNotMember', locale);
    case TREASURY_REFUSALS.reasonLengthWrong:
      return t('treasury.refusedReason', locale);
    case TREASURY_REFUSALS.noSuchProposal:
      return t('treasury.refusedNoProposal', locale);
    case TREASURY_REFUSALS.proposalEnded:
      return t('treasury.refusedEnded', locale);
    case TREASURY_REFUSALS.alreadyPaid:
      return t('treasury.refusedPaid', locale);
    case TREASURY_REFUSALS.alreadyApproved:
      return t('treasury.refusedApproved', locale);
    case TREASURY_REFUSALS.noPowerForProposal:
      return t('treasury.refusedCameLater', locale);
    case TREASURY_REFUSALS.notEnoughApprovals:
      return t('treasury.refusedNotEnoughApprovals', locale);
    case TREASURY_REFUSALS.notEnoughInTreasury:
      return t('treasury.refusedNotEnoughInTreasury', locale);
    case TREASURY_REFUSALS.reasonNotText:
      return t('treasury.refusedReasonNotText', locale);
  }
  const fromTestMoney = code >= 1 && code <= TEST_MONEY_LAST_REFUSAL;
  if (step === 'pay-in' && code === TEST_MONEY_TOO_LITTLE) return t('treasury.refusedNotEnoughInWallet', locale);
  if (step === 'pay-out' && fromTestMoney) return t('treasury.refusedReceiver', locale);
  return null;
}

/** The words for a `step` that did not go ahead: the contract's own number in its own words, else the kit's words for the reason. */
export function refusalWords(problem: CallProblem, step: Step, locale: Locale): string {
  if (problem.reason === 'call-refused' && problem.code !== undefined) {
    return refusalNumberWords(problem.code, step, locale) ?? problemWords('call-refused', locale);
  }
  if (problem.reason === 'needs-another-signature' && step === 'give') return t('treasury.refusedOwnerOnly', locale);
  return problemWords(problem.reason, locale);
}

/** How `step` ended, for the wallet card's `OutcomeLine`: `doneWords` when it went through, else the words of its refusal. */
export function stepOutcome(
  sent: SentChange,
  step: Step,
  doneWords: string,
  locale: Locale,
):
  | { readonly ok: true; readonly hash: string | null; readonly words: string }
  | { readonly ok: false; readonly reason: StellarProblem; readonly hash: string | null; readonly words: string } {
  if (sent.ok) return { ok: true, hash: sent.hash, words: doneWords };
  return { ok: false, reason: sent.reason, hash: sent.hash, words: refusalWords(sent, step, locale) };
}
