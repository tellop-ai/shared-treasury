/**
 * What the wallet card knows about the person's wallet, and what it tells the
 * rest of the page.
 *
 * The wallet card (`wallet-card.tsx`) is the page's one wallet flow: it looks
 * for Varial, connects it, reads its test XLM and offers free test XLM. The
 * treasury's own parts never ask the wallet anything by themselves. They get a
 * {@link WalletReport} from the card and decide from it what a person can do.
 *
 * Pure, with no network.
 */

import { balanceToStroops } from '../lib/stellar/network.ts';
import type { StellarProblem } from '../lib/stellar/network.ts';

/** The person's wallet, as far as the card has found out. */
export type Wallet =
  /** Not looked yet: the first paint, on the server and in the browser alike. */
  | { readonly kind: 'checking' }
  /** Inside Tellop's preview, where no wallet can run. */
  | { readonly kind: 'preview' }
  /** No Varial in this browser. */
  | { readonly kind: 'missing' }
  /** Varial is here; the person has not connected it on this visit. */
  | { readonly kind: 'ready'; readonly problem: StellarProblem | null }
  /** Waiting for the person to answer Varial. */
  | { readonly kind: 'connecting' }
  | { readonly kind: 'wrong-network'; readonly address: string; readonly busy: boolean }
  | { readonly kind: 'connected'; readonly address: string };

/** The connected wallet's test XLM. */
export type Balance =
  | { readonly kind: 'reading' }
  | { readonly kind: 'not-funded' }
  | { readonly kind: 'funded'; readonly testMoney: string }
  | { readonly kind: 'problem'; readonly reason: StellarProblem };

/** What the card tells the page. */
export type WalletReport =
  | { readonly kind: 'checking' }
  | { readonly kind: 'preview' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'not-connected' }
  | { readonly kind: 'wrong-network' }
  | {
      readonly kind: 'connected';
      readonly address: string;
      /**
       * The wallet's test XLM in its smallest unit. Zero means that it has
       * none yet, so it cannot pay the network's small fee. `null` means that
       * the amount is not known: still being read, or it could not be read.
       */
      readonly testMoney: bigint | null;
    };

const NOTHING = BigInt(0);

/** The report for a wallet and its test XLM. */
export function walletReport(wallet: Wallet, balance: Balance): WalletReport {
  switch (wallet.kind) {
    case 'checking':
      return { kind: 'checking' };
    case 'preview':
      return { kind: 'preview' };
    case 'missing':
      return { kind: 'missing' };
    case 'ready':
    case 'connecting':
      return { kind: 'not-connected' };
    case 'wrong-network':
      return { kind: 'wrong-network' };
    case 'connected':
      return { kind: 'connected', address: wallet.address, testMoney: knownTestMoney(balance) };
  }
}

function knownTestMoney(balance: Balance): bigint | null {
  if (balance.kind === 'not-funded') return NOTHING;
  if (balance.kind === 'funded') return balanceToStroops(balance.testMoney);
  return null;
}

/** A wallet address shortened for reading: its first and last four characters. */
export function shortAddress(address: string): string {
  return address.length <= 12 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}
