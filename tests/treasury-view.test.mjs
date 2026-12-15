/**
 * What the shared treasury's page shows, checked without a browser, a wallet
 * or a network.
 *
 * The page decides what to show in `app/treasury-view.ts` and what the wallet
 * card reports in `app/wallet-report.ts`, both pure, so these checks call them
 * with made-up states: the board before and after publishing and when the
 * treasury is gone, one proposal at each stage, the example, the wallet's
 * place and what each proposal offers it, the checks a pay-in, a proposal and
 * a give pass before the wallet opens, and the words for every number a
 * contract refuses with.
 *
 * Every check that reads words runs in English and in Turkish. Expected words
 * are looked up in `lib/i18n/locales/`, never written here. The last checks
 * hold the page's own words: translated, with the same blanks in both
 * languages, with no word for how Stellar works inside, and with no claim that
 * anyone looked a contract over.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { problemWords } from '../app/stellar-problems.ts';
import { checkNewMember, checkPayIn, checkProposal, refusalWords, stepOutcome } from '../app/treasury-steps.ts';
import {
  balanceLength,
  boardShape,
  boardView,
  exampleView,
  keptBoard,
  membersShare,
  membersWords,
  momentWords,
  noticeActions,
  noticeView,
  openDaysWords,
  seatView,
  seatWords,
  testMoneyWords,
  walletHint,
} from '../app/treasury-view.ts';
import { shortAddress, walletReport } from '../app/wallet-report.ts';
import { MESSAGES, t } from '../lib/i18n/index.js';
import { MEMBERSHIP_REFUSALS } from '../lib/stellar/membership.ts';
import { MOST_REASON_BYTES, TREASURY_REFUSALS } from '../lib/stellar/treasury.ts';

import { CONTRACT_ID, FRIEND, WALLET, testAccount } from './fixtures/stellar/fake-network.mjs';

const BOTH = ['en', 'tr'];
const OWNER = WALLET.publicKey();
const MEMBER = FRIEND.publicKey();
const GUEST = testAccount(4).publicKey();
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Test XLM in its smallest unit. */
const xlm = (whole) => BigInt(whole) * BigInt(10_000_000);

const NOW = 1_800_000_000;
const DAY = 86_400;

/** A proposal as the calls library answers it. */
function proposal(over = {}) {
  return {
    id: 1,
    proposer: MEMBER,
    receiver: GUEST,
    amount: xlm(25),
    reason: 'Paint',
    madeAt: NOW - DAY,
    closesAt: NOW + 6 * DAY,
    powerLedger: 100,
    totalPower: BigInt(5),
    approvedPower: BigInt(2),
    paid: false,
    ...over,
  };
}

const GOOD = {
  membership: { ok: true, owner: OWNER, members: 5, mostMembers: 50 },
  treasury: { ok: true, membership: CONTRACT_ID, moneyContract: CONTRACT_ID, openDays: 7, balance: xlm(120), proposals: 12 },
  proposals: { ok: true, proposals: [proposal({ id: 12 }), proposal({ id: 11, paid: true })] },
};

const shown = (over = {}) => ({ ...boardView(true, GOOD, NOW), ...over });
const connected = (address, testMoney) => ({ kind: 'connected', address, testMoney });

/* ------------------------------------------------------------------------ */
/* The board                                                                */
/* ------------------------------------------------------------------------ */

test('before both contracts are published the board is "not published", whatever was read', () => {
  assert.deepEqual(boardView(false, null, NOW), { kind: 'not-published' });
  assert.deepEqual(boardView(false, GOOD, NOW), { kind: 'not-published' });
});

test('a published treasury is being read, then shown with what the two contracts answered', () => {
  assert.deepEqual(boardView(true, null, NOW), { kind: 'reading' });
  assert.deepEqual(boardView(true, GOOD, NOW), {
    kind: 'shown',
    owner: OWNER,
    members: 5,
    mostMembers: 50,
    openDays: 7,
    balance: xlm(120),
    proposals: GOOD.proposals.proposals,
    // The oldest proposal shown is number 11, so ten are older.
    olderLeft: 10,
    olderShown: 0,
    olderProblem: null,
    readAt: NOW,
  });
});

test('older proposals the person asked for follow the newest ones, and the board knows how many are still older, exactly', () => {
  const page = (...ids) => ({ ok: true, proposals: ids.map((id) => proposal({ id })) });
  const with_ = (proposals, older) => boardView(true, { ...GOOD, proposals, older }, NOW);
  const ids = (board) => board.proposals.map((one) => one.id);
  // No proposal yet: nothing shown, nothing older.
  assert.equal(with_(page(), []).olderLeft, 0);
  // The oldest one shown is the first proposal ever made: nothing is older. One above it: one is.
  assert.equal(with_(page(3, 2, 1), []).olderLeft, 0);
  assert.equal(with_(page(3, 2), []).olderLeft, 1);
  // Two readings further back, in the order they were read.
  const far = with_(page(25, 24, 23), [page(22, 21, 20), page(19, 18)]);
  assert.deepEqual(ids(far), [25, 24, 23, 22, 21, 20, 19, 18]);
  assert.deepEqual([far.olderLeft, far.olderShown, far.olderProblem], [17, 2, null]);
  // Back to the first proposal: nothing is left to ask for.
  const all = with_(page(4, 3), [page(2, 1)]);
  assert.deepEqual([ids(all), all.olderLeft, all.olderShown], [[4, 3, 2, 1], 0, 1]);
  // An older reading that failed keeps the newer proposals, says why, and stops there: nothing is placed after a gap.
  for (const reason of ['busy', 'unreachable', 'contract-archived', 'unexpected-answer']) {
    const cut = with_(page(25, 24, 23), [page(22, 21), { ok: false, reason }, page(10, 9)]);
    assert.equal(cut.kind, 'shown', reason);
    assert.deepEqual(ids(cut), [25, 24, 23, 22, 21], reason);
    assert.deepEqual([cut.olderLeft, cut.olderShown, cut.olderProblem], [20, 1, reason]);
  }
  // A treasury that is gone is gone, whatever older reading says so.
  assert.deepEqual(with_({ ok: false, reason: 'contract-not-found' }, []), { kind: 'gone' });
});

test('a contract that is gone or archived is an ordinary state, whichever of the three reads met it', () => {
  for (const part of ['membership', 'treasury', 'proposals']) {
    assert.deepEqual(boardView(true, { ...GOOD, [part]: { ok: false, reason: 'contract-not-found' } }, NOW), { kind: 'gone' }, part);
    assert.deepEqual(boardView(true, { ...GOOD, [part]: { ok: false, reason: 'contract-archived' } }, NOW), { kind: 'archived' }, part);
    assert.deepEqual(boardView(true, { ...GOOD, [part]: { ok: false, reason: 'busy' } }, NOW), { kind: 'problem', reason: 'busy' }, part);
  }
  // Gone wins over a passing problem beside it: publishing again is what helps.
  const mixed = { ...GOOD, membership: { ok: false, reason: 'unreachable' }, treasury: { ok: false, reason: 'contract-not-found' } };
  assert.deepEqual(boardView(true, mixed, NOW), { kind: 'gone' });
});

test('a reading again that fails for a passing reason keeps the treasury already shown; gone and archived replace it', () => {
  const before = shown();
  assert.deepEqual(keptBoard(before, { kind: 'problem', reason: 'busy' }), { board: before, stale: true });
  assert.deepEqual(keptBoard(before, { kind: 'gone' }), { board: { kind: 'gone' }, stale: false });
  assert.deepEqual(keptBoard(before, { kind: 'archived' }), { board: { kind: 'archived' }, stale: false });
  const next = shown({ members: 6 });
  assert.deepEqual(keptBoard(before, next), { board: next, stale: false });
  // A first reading that fails has nothing to keep.
  assert.deepEqual(keptBoard({ kind: 'reading' }, { kind: 'problem', reason: 'busy' }), { board: { kind: 'problem', reason: 'busy' }, stale: false });
});

test('the figures read in the reader’s language: test XLM, members of the most, and days with "1 day" said as one', () => {
  for (const locale of BOTH) {
    assert.equal(testMoneyWords(xlm(1250), locale), t('stellar.testMoney', locale, { amount: locale === 'tr' ? '1.250' : '1,250' }));
    assert.equal(testMoneyWords(BigInt(125_000_000), locale), t('stellar.testMoney', locale, { amount: locale === 'tr' ? '12,5' : '12.5' }));
    assert.equal(membersWords(3, 50, locale), t('treasury.membersCount', locale, { members: '3', most: '50' }));
    assert.equal(openDaysWords(1, locale), t('treasury.openDaysOne', locale));
    assert.equal(openDaysWords(2, locale), t('treasury.openDays', locale, { days: '2' }));
    assert.equal(openDaysWords(30, locale), t('treasury.openDays', locale, { days: '30' }));
  }
});

/* ------------------------------------------------------------------------ */
/* One proposal                                                             */
/* ------------------------------------------------------------------------ */

test('a notice says who is paid how much, who proposed it, and how many votes it has of how many', () => {
  for (const locale of BOTH) {
    const view = noticeView(proposal({ id: 7 }), NOW, locale);
    assert.equal(view.id, 7);
    assert.equal(view.title, t('treasury.noticeNumber', locale, { number: '7' }));
    assert.equal(view.reason, 'Paint');
    assert.equal(view.payWords, t('treasury.noticePay', locale, { amount: testMoneyWords(xlm(25), locale), receiver: shortAddress(GUEST) }));
    assert.equal(view.byWords, t('treasury.noticeBy', locale, { proposer: shortAddress(MEMBER) }));
    assert.equal(view.tallyWords, t('treasury.tally', locale, { approved: '2', total: '5' }));
    assert.equal(view.neededWords, t('treasury.tallyNeeded', locale, { needed: '3' }));
    assert.ok(!view.payWords.includes(GUEST), 'the whole address is not in the line');
    // The whole address a member approves a payment to is kept beside the short one, to be drawn in full.
    assert.equal(view.receiverAddress, GUEST);
    assert.equal(view.receiverAddress.length, 56);
    assert.equal(view.proposerAddress, MEMBER);
  }
});

test('a proposal whose reason cannot be shown says so in words, and stays a notice like any other', () => {
  for (const locale of BOTH) {
    const view = noticeView(proposal({ id: 7, reason: '' }), NOW, locale);
    assert.equal(view.reason, t('treasury.reasonUnreadable', locale));
    assert.notEqual(view.reason, 'treasury.reasonUnreadable');
    assert.equal(view.stage, 'open');
    assert.equal(view.receiverAddress, GUEST);
    assert.equal(noticeView(proposal({ reason: 'x' }), NOW, locale).reason, 'x');
  }
});

test('more than half is needed: exactly half is still open, one more is ready, for even and odd groups', () => {
  const stageOf = (approved, total) => noticeView(proposal({ approvedPower: BigInt(approved), totalPower: BigInt(total) }), NOW, 'en');
  // Four votes: 2 is exactly half.
  assert.equal(stageOf(1, 4).stage, 'open');
  assert.equal(stageOf(2, 4).stage, 'open');
  assert.equal(stageOf(3, 4).stage, 'ready');
  assert.equal(stageOf(2, 4).neededWords, t('treasury.tallyNeeded', 'en', { needed: '3' }));
  // Five votes: 3 is the first number above half.
  assert.equal(stageOf(2, 5).stage, 'open');
  assert.equal(stageOf(3, 5).stage, 'ready');
  assert.equal(stageOf(4, 5).stage, 'ready');
  // One member alone decides.
  assert.equal(stageOf(0, 1).stage, 'open');
  assert.equal(stageOf(1, 1).stage, 'ready');
  // The bar and its mark stay inside the bar.
  assert.deepEqual([stageOf(2, 5).share, stageOf(2, 5).neededShare], [40, 60]);
  assert.deepEqual([stageOf(1, 1).share, stageOf(1, 1).neededShare], [100, 100]);
  assert.deepEqual([stageOf(0, 4).share, stageOf(0, 4).neededShare], [0, 75]);
});

test('a proposal is open until its last second, then ended; a paid one stays paid', () => {
  const ends = NOW + 100;
  for (const locale of BOTH) {
    const when = momentWords(ends, locale);
    const before = noticeView(proposal({ closesAt: ends }), ends - 1, locale);
    assert.equal(before.stage, 'open');
    assert.equal(before.stageWords, t('treasury.stageOpen', locale));
    assert.equal(before.whenWords, t('treasury.openUntil', locale, { when }));
    for (const now of [ends, ends + 1]) {
      const after = noticeView(proposal({ closesAt: ends }), now, locale);
      assert.equal(after.stage, 'ended', String(now));
      assert.equal(after.stageWords, t('treasury.stageEnded', locale));
      assert.equal(after.whenWords, t('treasury.endedOn', locale, { when }));
    }
    const ready = noticeView(proposal({ approvedPower: BigInt(3) }), NOW, locale);
    assert.equal(ready.stageWords, t('treasury.stageReady', locale));
    const paid = noticeView(proposal({ approvedPower: BigInt(3), paid: true, closesAt: ends }), ends + 1, locale);
    assert.equal(paid.stage, 'paid');
    assert.equal(paid.stageWords, t('treasury.stagePaid', locale));
    assert.equal(paid.whenWords, null);
  }
});

test('the members’ meter shows the share of the memberships that are given, from nothing to all of them', () => {
  assert.equal(membersShare(0, 50), 0);
  assert.equal(membersShare(5, 50), 10);
  assert.equal(membersShare(49, 50), 98);
  assert.equal(membersShare(50, 50), 100);
  // Never past the ends, whatever a treasury answers.
  assert.equal(membersShare(51, 50), 100);
  assert.equal(membersShare(3, 0), 0);
});

test('the page’s grid takes one of four shapes, by the board it has to place', () => {
  assert.equal(boardShape({ kind: 'not-published' }), 'example');
  assert.equal(boardShape({ kind: 'reading' }), 'drawn');
  for (const board of [{ kind: 'gone' }, { kind: 'archived' }, { kind: 'problem', reason: 'unreachable' }]) {
    assert.equal(boardShape(board), 'none', board.kind);
  }
  // A treasury that was read is bare with no proposal, and drawn from the first one on.
  assert.equal(boardShape(shown({ proposals: [] })), 'bare');
  assert.equal(boardShape(shown({ proposals: [proposal()] })), 'drawn');
  assert.equal(boardShape(shown()), 'drawn');
});

test('a long balance is set smaller in two steps, exactly from 15 and from 21 characters', () => {
  assert.equal(balanceLength('0 test XLM'), undefined);
  assert.equal(balanceLength('1,240 test XLM'), undefined);
  assert.equal('1,240 test XLM'.length, 14);
  assert.equal(balanceLength('12,405 test XLM'), 'long');
  assert.equal(balanceLength('1,234,567.8 test XLM'), 'long');
  assert.equal('1,234,567.8 test XLM'.length, 20);
  assert.equal(balanceLength('1,234,567.89 test XLM'), 'longer');
  // The words the band is really handed, in both languages.
  for (const locale of BOTH) {
    assert.equal(balanceLength(testMoneyWords(xlm(310), locale)), undefined, locale);
    assert.equal(balanceLength(testMoneyWords(BigInt('12345678912345'), locale)), 'longer', locale);
  }
});

test('the example shows one proposal open, one ready and one paid, from fixed numbers, in both languages', () => {
  for (const locale of BOTH) {
    const example = exampleView(locale);
    assert.deepEqual(example.notices.map((notice) => notice.stage), ['open', 'ready', 'paid']);
    assert.deepEqual(example.notices.map((notice) => notice.id), [3, 2, 1]);
    assert.equal(example.balanceWords, testMoneyWords(xlm(310), locale));
    assert.equal(example.membersWords, membersWords(5, 50, locale));
    assert.equal(example.membersShare, 10);
    assert.equal(example.openDaysWords, openDaysWords(7, locale));
    assert.equal(example.notices[0].reason, t('treasury.exampleReasonThree', locale));
    assert.equal(example.notices[0].tallyWords, t('treasury.tally', locale, { approved: '2', total: '5' }));
    assert.equal(example.notices[1].tallyWords, t('treasury.tally', locale, { approved: '3', total: '5' }));
    assert.equal(example.notices[0].whenWords, t('treasury.exampleDaysLeft', locale, { days: '5' }));
    assert.equal(example.notices[2].whenWords, null);
    // No whole wallet address is written into the example: its wallets are made up, so none is drawn in full.
    assert.ok(!/G[A-Z2-7]{55}/.test(JSON.stringify(example)));
    for (const notice of example.notices) assert.deepEqual([notice.receiverAddress, notice.proposerAddress], [null, null]);
  }
  // The example does not depend on the clock: asked twice, it is the same.
  assert.deepEqual(exampleView('en'), exampleView('en'));
});

/* ------------------------------------------------------------------------ */
/* The wallet                                                               */
/* ------------------------------------------------------------------------ */

test('the wallet card reports what it knows: no address before connecting, and test XLM only once it was read', () => {
  const reading = { kind: 'reading' };
  assert.deepEqual(walletReport({ kind: 'checking' }, reading), { kind: 'checking' });
  assert.deepEqual(walletReport({ kind: 'preview' }, reading), { kind: 'preview' });
  assert.deepEqual(walletReport({ kind: 'missing' }, reading), { kind: 'missing' });
  assert.deepEqual(walletReport({ kind: 'ready', problem: null }, reading), { kind: 'not-connected' });
  assert.deepEqual(walletReport({ kind: 'ready', problem: 'declined' }, reading), { kind: 'not-connected' });
  assert.deepEqual(walletReport({ kind: 'connecting' }, reading), { kind: 'not-connected' });
  assert.deepEqual(walletReport({ kind: 'wrong-network', address: GUEST, busy: false }, reading), { kind: 'wrong-network' });
  const wallet = { kind: 'connected', address: GUEST };
  assert.deepEqual(walletReport(wallet, reading), connected(GUEST, null));
  assert.deepEqual(walletReport(wallet, { kind: 'problem', reason: 'busy' }), connected(GUEST, null));
  assert.deepEqual(walletReport(wallet, { kind: 'not-funded' }), connected(GUEST, BigInt(0)));
  assert.deepEqual(walletReport(wallet, { kind: 'funded', testMoney: '0.0000001' }), connected(GUEST, BigInt(1)));
  assert.deepEqual(walletReport(wallet, { kind: 'funded', testMoney: '10000.0000000' }), connected(GUEST, xlm(10_000)));
});

test('a wallet address is shortened to its first and last four characters', () => {
  assert.equal(shortAddress(GUEST), `${GUEST.slice(0, 4)}…${GUEST.slice(-4)}`);
  assert.equal(shortAddress('GABCDEFGHIJK'), 'GABCDEFGHIJK');
  assert.equal(shortAddress('GABCDEFGHIJKL'), 'GABC…IJKL');
});

test('where no wallet can press, one line says why: the preview, no wallet, not connected, another network, no test XLM', () => {
  for (const locale of BOTH) {
    assert.equal(walletHint({ kind: 'checking' }, locale), null);
    assert.equal(walletHint({ kind: 'preview' }, locale), problemWords('open-in-browser', locale));
    assert.equal(walletHint({ kind: 'missing' }, locale), problemWords('wallet-missing', locale));
    assert.equal(walletHint({ kind: 'not-connected' }, locale), t('treasury.connectFirst', locale));
    assert.equal(walletHint({ kind: 'wrong-network' }, locale), problemWords('wrong-network', locale));
    assert.equal(walletHint(connected(GUEST, BigInt(0)), locale), problemWords('not-funded', locale));
    assert.equal(walletHint(connected(GUEST, null), locale), null);
    assert.equal(walletHint(connected(GUEST, BigInt(1)), locale), null);
  }
});

test('a wallet gets a seat only with test XLM, on a treasury that was read, once its membership is known', () => {
  const board = shown();
  const isMember = { ok: true, member: true };
  // No test XLM, or not known yet: no seat, exactly on zero and one step above it.
  assert.equal(seatView(connected(MEMBER, BigInt(0)), board, isMember, 'en').kind, 'none');
  assert.equal(seatView(connected(MEMBER, null), board, isMember, 'en').kind, 'none');
  assert.equal(seatView(connected(MEMBER, BigInt(1)), board, isMember, 'en').kind, 'seated');
  for (const report of [{ kind: 'checking' }, { kind: 'preview' }, { kind: 'missing' }, { kind: 'not-connected' }, { kind: 'wrong-network' }]) {
    assert.deepEqual(seatView(report, board, isMember, 'en'), { kind: 'none', hint: walletHint(report, 'en') }, report.kind);
  }
  // A treasury that is not shown offers nothing to press.
  for (const other of [{ kind: 'not-published' }, { kind: 'reading' }, { kind: 'gone' }, { kind: 'archived' }, { kind: 'problem', reason: 'busy' }]) {
    assert.deepEqual(seatView(connected(MEMBER, xlm(5)), other, isMember, 'en'), { kind: 'none', hint: null }, other.kind);
  }
  assert.deepEqual(seatView(connected(MEMBER, xlm(5)), board, null, 'en'), { kind: 'reading', address: MEMBER });
  assert.deepEqual(seatView(connected(MEMBER, xlm(5)), board, { ok: false, reason: 'busy' }, 'en'), {
    kind: 'problem',
    address: MEMBER,
    words: problemWords('busy', 'en'),
  });
});

test('the seat says who the wallet is: the owner, a member, both, or neither', () => {
  const board = shown();
  const seat = (address, member) => seatView(connected(address, xlm(5)), board, { ok: true, member }, 'en');
  assert.deepEqual(seat(OWNER, false), { kind: 'seated', address: OWNER, owner: true, member: false, testMoney: xlm(5) });
  assert.deepEqual(seat(OWNER, true), { kind: 'seated', address: OWNER, owner: true, member: true, testMoney: xlm(5) });
  assert.deepEqual(seat(MEMBER, true), { kind: 'seated', address: MEMBER, owner: false, member: true, testMoney: xlm(5) });
  assert.deepEqual(seat(GUEST, false), { kind: 'seated', address: GUEST, owner: false, member: false, testMoney: xlm(5) });
  for (const locale of BOTH) {
    assert.deepEqual(seatWords(seat(OWNER, false), locale), [t('treasury.seatOwner', locale), t('treasury.seatOwnerNotMember', locale)]);
    assert.deepEqual(seatWords(seat(OWNER, true), locale), [t('treasury.seatOwner', locale), t('treasury.seatMember', locale)]);
    assert.deepEqual(seatWords(seat(MEMBER, true), locale), [t('treasury.seatMember', locale)]);
    assert.deepEqual(seatWords(seat(GUEST, false), locale), [t('treasury.seatGuest', locale)]);
  }
});

/* ------------------------------------------------------------------------ */
/* What a proposal offers the wallet                                        */
/* ------------------------------------------------------------------------ */

const seated = (member, owner = false) => ({ kind: 'seated', address: member ? MEMBER : GUEST, owner, member, testMoney: xlm(5) });
const standing = (power, approved) => ({ ok: true, power: BigInt(power), approved });
const NO_SEAT = { kind: 'none', hint: null };

test('Approve is offered only to a wallet whose membership counts for the proposal and that has not approved yet', () => {
  const one = proposal();
  const offer = (stage, seat, stand) => noticeActions(one, stage, seat, stand, xlm(100)).approve;
  for (const stage of ['open', 'ready']) {
    assert.equal(offer(stage, seated(true), standing(1, false)), 'offer', stage);
    assert.equal(offer(stage, seated(true), standing(1, true)), 'done', stage);
    // A member whose membership came after the proposal is told so, and gets no button.
    assert.equal(offer(stage, seated(true), standing(0, false)), 'came-later', stage);
    // A wallet that is not a member is told nothing.
    assert.equal(offer(stage, seated(false), standing(0, false)), 'none', stage);
    // Until the standing is read, or when it could not be read, there is no button.
    assert.equal(offer(stage, seated(true), null), 'none', stage);
    assert.equal(offer(stage, seated(true), { ok: false, reason: 'busy' }), 'none', stage);
    assert.equal(offer(stage, NO_SEAT, standing(1, false)), 'none', stage);
    assert.equal(offer(stage, { kind: 'reading', address: MEMBER }, standing(1, false)), 'none', stage);
  }
  for (const stage of ['paid', 'ended']) {
    assert.equal(offer(stage, seated(true), standing(1, false)), 'none', stage);
    assert.equal(offer(stage, seated(true), standing(1, true)), 'none', stage);
  }
});

test('Pay out is offered to any seated wallet once a proposal is ready and the treasury holds its amount, exactly', () => {
  const one = proposal({ amount: xlm(25) });
  const offer = (stage, seat, balance) => noticeActions(one, stage, seat, null, balance).payOut;
  // On the amount, and one step on each side.
  assert.equal(offer('ready', seated(false), xlm(25) - BigInt(1)), 'waits-for-money');
  assert.equal(offer('ready', seated(false), xlm(25)), 'offer');
  assert.equal(offer('ready', seated(false), xlm(25) + BigInt(1)), 'offer');
  // Members and the owner may as well; a visitor with no wallet sees no button, only the wait.
  assert.equal(offer('ready', seated(true), xlm(25)), 'offer');
  assert.equal(offer('ready', seated(true, true), xlm(25)), 'offer');
  assert.equal(offer('ready', NO_SEAT, xlm(25)), 'none');
  assert.equal(offer('ready', NO_SEAT, BigInt(0)), 'waits-for-money');
  for (const stage of ['open', 'paid', 'ended']) {
    assert.equal(offer(stage, seated(true), xlm(100)), 'none', stage);
    assert.equal(offer(stage, seated(true), BigInt(0)), 'none', stage);
  }
});

/* ------------------------------------------------------------------------ */
/* Typed values                                                             */
/* ------------------------------------------------------------------------ */

test('a pay-in is above zero and no more than the wallet holds, each edge exactly on it and one on each side', () => {
  const holds = xlm(10);
  assert.deepEqual(checkPayIn('10', holds, 'en'), { ok: true, amount: xlm(10) });
  assert.deepEqual(checkPayIn('9.9999999', holds, 'en'), { ok: true, amount: xlm(10) - BigInt(1) });
  assert.deepEqual(checkPayIn('10.0000001', holds, 'en'), { ok: false, words: t('treasury.refusedNotEnoughInWallet', 'en') });
  assert.deepEqual(checkPayIn('0.0000001', holds, 'en'), { ok: true, amount: BigInt(1) });
  assert.equal(checkPayIn('0', holds, 'en').ok, false);
  assert.equal(checkPayIn('-1', holds, 'en').ok, false);
  assert.equal(checkPayIn('', holds, 'en').ok, false);
  assert.equal(checkPayIn('ten', holds, 'en').ok, false);
  // The reader's own decimal mark.
  assert.deepEqual(checkPayIn('2,5', holds, 'tr'), { ok: true, amount: BigInt(25_000_000) });
  for (const locale of BOTH) {
    assert.equal(checkPayIn('11', holds, locale).words, t('treasury.refusedNotEnoughInWallet', locale));
    assert.equal(checkPayIn('', holds, locale).words, t('wallet.amountEmpty', locale));
    assert.equal(checkPayIn('0', holds, locale).words, problemWords('amount-not-positive', locale));
  }
});

test('a proposal names a wallet, an amount above zero and a reason of 1 to 160 bytes, counted as the contract counts', () => {
  const typed = (over = {}) => ({ receiver: GUEST, amount: '25', reason: 'Paint', ...over });
  assert.deepEqual(checkProposal(typed(), 'en'), { ok: true, receiver: GUEST, amount: xlm(25), reason: 'Paint' });
  // Spaces around what was typed are not part of it.
  assert.deepEqual(checkProposal(typed({ receiver: ` ${GUEST} `, reason: '  Paint ' }), 'en'), { ok: true, receiver: GUEST, amount: xlm(25), reason: 'Paint' });
  // The reason's length: 1 byte, exactly the most, and one more. A letter such as "ş" counts as two.
  assert.equal(checkProposal(typed({ reason: 'a' }), 'en').ok, true);
  assert.equal(checkProposal(typed({ reason: 'a'.repeat(MOST_REASON_BYTES) }), 'en').ok, true);
  assert.equal(checkProposal(typed({ reason: 'a'.repeat(MOST_REASON_BYTES + 1) }), 'en').ok, false);
  assert.equal(checkProposal(typed({ reason: 'ş'.repeat(MOST_REASON_BYTES / 2) }), 'en').ok, true);
  assert.equal(checkProposal(typed({ reason: `${'ş'.repeat(MOST_REASON_BYTES / 2)}a` }), 'en').ok, false);
  for (const locale of BOTH) {
    assert.deepEqual(checkProposal(typed({ reason: '   ' }), locale), { ok: false, receiver: null, amount: null, reason: t('treasury.reasonEmpty', locale) });
    assert.deepEqual(checkProposal(typed({ reason: 'a'.repeat(MOST_REASON_BYTES + 1) }), locale), {
      ok: false,
      receiver: null,
      amount: null,
      reason: t('treasury.reasonTooLong', locale),
    });
    // A reason is plain words on one line: a tab pasted into it is said before the wallet opens.
    for (const reason of ['New\tchairs', 'New\u0085chairs']) {
      assert.deepEqual(checkProposal(typed({ reason }), locale), { ok: false, receiver: null, amount: null, reason: t('treasury.reasonNotPlain', locale) });
    }
    // A contract's address, a shortened address and nothing at all are not a wallet.
    for (const receiver of [CONTRACT_ID, shortAddress(GUEST), '']) {
      assert.deepEqual(checkProposal(typed({ receiver }), locale), { ok: false, receiver: problemWords('invalid-address', locale), amount: null, reason: null });
    }
    // Every field that cannot be used is named at once.
    assert.deepEqual(checkProposal({ receiver: 'x', amount: '', reason: '' }, locale), {
      ok: false,
      receiver: problemWords('invalid-address', locale),
      amount: t('wallet.amountEmpty', locale),
      reason: t('treasury.reasonEmpty', locale),
    });
  }
});

test('a new member is a wallet address, and nothing else', () => {
  assert.deepEqual(checkNewMember(` ${GUEST}\n`, 'en'), { ok: true, wallet: GUEST });
  for (const locale of BOTH) {
    for (const typed of ['', 'GABC', CONTRACT_ID, GUEST.slice(0, -1), `${GUEST}A`]) {
      assert.deepEqual(checkNewMember(typed, locale), { ok: false, words: problemWords('invalid-address', locale) }, typed);
    }
  }
});

/* ------------------------------------------------------------------------ */
/* Refusals                                                                 */
/* ------------------------------------------------------------------------ */

const refused = (code) => ({ ok: false, reason: 'call-refused', code });

/** The key of the words each number gets, by the step that can meet it. */
const NUMBER_WORDS = [
  [MEMBERSHIP_REFUSALS.alreadyMember, 'give', 'treasury.refusedAlreadyMember'],
  [MEMBERSHIP_REFUSALS.noMembershipLeft, 'give', 'treasury.refusedNoMembershipLeft'],
  [TREASURY_REFUSALS.amountNotPositive, 'pay-in', 'treasury.refusedAmount'],
  [TREASURY_REFUSALS.notEnoughTestMoney, 'pay-in', 'treasury.refusedNotEnoughInWallet'],
  [TREASURY_REFUSALS.notAMember, 'propose', 'treasury.refusedNotMember'],
  [TREASURY_REFUSALS.reasonLengthWrong, 'propose', 'treasury.refusedReason'],
  [TREASURY_REFUSALS.noSuchProposal, 'approve', 'treasury.refusedNoProposal'],
  [TREASURY_REFUSALS.proposalEnded, 'approve', 'treasury.refusedEnded'],
  [TREASURY_REFUSALS.alreadyPaid, 'pay-out', 'treasury.refusedPaid'],
  [TREASURY_REFUSALS.alreadyApproved, 'approve', 'treasury.refusedApproved'],
  [TREASURY_REFUSALS.noPowerForProposal, 'approve', 'treasury.refusedCameLater'],
  [TREASURY_REFUSALS.notEnoughApprovals, 'pay-out', 'treasury.refusedNotEnoughApprovals'],
  [TREASURY_REFUSALS.notEnoughInTreasury, 'pay-out', 'treasury.refusedNotEnoughInTreasury'],
  [TREASURY_REFUSALS.reasonNotText, 'propose', 'treasury.refusedReasonNotText'],
];

test('every number a contract refuses with has its own words, in both languages', () => {
  const numbers = [...Object.values(MEMBERSHIP_REFUSALS), ...Object.values(TREASURY_REFUSALS)];
  assert.deepEqual(NUMBER_WORDS.map(([code]) => code).sort(), [...numbers].sort(), 'a number the contracts have is missing here');
  const keys = NUMBER_WORDS.map(([, , key]) => key);
  assert.equal(new Set(keys).size, keys.length, 'two numbers share one line');
  for (const locale of BOTH) {
    const general = problemWords('call-refused', locale);
    for (const [code, step, key] of NUMBER_WORDS) {
      const words = refusalWords(refused(code), step, locale);
      assert.equal(words, t(key, locale), `${locale} ${code}`);
      assert.notEqual(words, general, `${locale} ${code}`);
      assert.notEqual(words, key, `${locale} ${code} has no words`);
    }
  }
});

test('the test money’s own numbers read as what they mean here; any other number gets the kit’s general words', () => {
  for (const locale of BOTH) {
    const general = problemWords('call-refused', locale);
    // 10: the wallet that pays in holds too little, the same words as the treasury's own number.
    assert.equal(refusalWords(refused(10), 'pay-in', locale), t('treasury.refusedNotEnoughInWallet', locale));
    assert.equal(refusalWords(refused(9), 'pay-in', locale), general);
    assert.equal(refusalWords(refused(11), 'pay-in', locale), general);
    // 1 to 15 on a pay-out: the receiver cannot take the payment yet. 0 and 16 are not the test money's.
    for (const code of [1, 10, 11, 15]) assert.equal(refusalWords(refused(code), 'pay-out', locale), t('treasury.refusedReceiver', locale), String(code));
    // 923 is the first number above the treasury's own.
    for (const code of [0, 16, 899, 923]) assert.equal(refusalWords(refused(code), 'pay-out', locale), general, String(code));
    // The membership's numbers mean something only on a give.
    assert.equal(refusalWords(refused(MEMBERSHIP_REFUSALS.alreadyMember), 'approve', locale), general);
    assert.equal(refusalWords(refused(TREASURY_REFUSALS.alreadyApproved), 'give', locale), general);
    // A refusal with no number.
    assert.equal(refusalWords({ ok: false, reason: 'call-refused' }, 'approve', locale), general);
  }
});

test('a give from a wallet that is not the owner says that only the owner gives; every other reason keeps the kit’s words', () => {
  for (const locale of BOTH) {
    const another = { ok: false, reason: 'needs-another-signature' };
    assert.equal(refusalWords(another, 'give', locale), t('treasury.refusedOwnerOnly', locale));
    assert.equal(refusalWords(another, 'approve', locale), problemWords('needs-another-signature', locale));
    for (const reason of ['declined', 'wrong-account', 'unreachable', 'busy', 'still-pending', 'contract-not-found', 'contract-archived', 'invalid-address']) {
      for (const step of ['pay-in', 'propose', 'approve', 'pay-out', 'give']) {
        assert.equal(refusalWords({ ok: false, reason }, step, locale), problemWords(reason, locale), `${reason} ${step}`);
      }
    }
  }
});

test('a step that went through says so with its reference; one that did not keeps its reason, its words and any reference', () => {
  assert.deepEqual(stepOutcome({ ok: true, hash: 'abc' }, 'pay-in', 'Done.', 'en'), { ok: true, hash: 'abc', words: 'Done.' });
  assert.deepEqual(stepOutcome({ ok: false, reason: 'call-refused', code: TREASURY_REFUSALS.alreadyApproved, hash: 'abc' }, 'approve', 'Done.', 'en'), {
    ok: false,
    reason: 'call-refused',
    hash: 'abc',
    words: t('treasury.refusedApproved', 'en'),
  });
  assert.deepEqual(stepOutcome({ ok: false, reason: 'declined', hash: null }, 'approve', 'Done.', 'tr'), {
    ok: false,
    reason: 'declined',
    hash: null,
    words: problemWords('declined', 'tr'),
  });
});

/* ------------------------------------------------------------------------ */
/* The page's own words                                                     */
/* ------------------------------------------------------------------------ */

const OWN_KEYS = Object.keys(MESSAGES.en).filter((key) => key.startsWith('treasury.') || key === 'app.title' || key === 'app.tagline');

/** Every key the page's own files write out. */
function keysWrittenInThePage() {
  const files = readdirSync(path.join(APP, 'app')).filter((name) => /^(?:page|treasury-[a-z]+|wallet-report)\.tsx?$/.test(name));
  assert.ok(files.length >= 6, `only ${files.length} of the page's files were found, so nothing was measured`);
  const written = new Set();
  for (const file of files) {
    for (const match of readFileSync(path.join(APP, 'app', file), 'utf8').matchAll(/['"]((?:treasury|app|stellar|wallet)\.[A-Za-z]+)['"]/g)) written.add(match[1]);
  }
  return written;
}

test('every word the page looks up exists, and every word of its own is looked up by a key written out in its files', () => {
  const written = keysWrittenInThePage();
  assert.ok(OWN_KEYS.length >= 80, `only ${OWN_KEYS.length} of the page's words were found, so nothing was measured`);
  assert.deepEqual([...written].filter((key) => !Object.hasOwn(MESSAGES.en, key)).sort(), []);
  assert.deepEqual(OWN_KEYS.filter((key) => !written.has(key)).sort(), []);
});

test('the page’s words are in both languages, translated, with the same blanks to fill', () => {
  const blanks = (words) => [...words.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const key of OWN_KEYS) {
    for (const locale of BOTH) {
      const words = MESSAGES[locale][key];
      assert.ok(typeof words === 'string' && words.trim().length > 0, `${locale} ${key} is missing`);
    }
    assert.notEqual(MESSAGES.tr[key], MESSAGES.en[key], `${key} reads the same in Turkish as in English`);
    assert.deepEqual(blanks(MESSAGES.tr[key]), blanks(MESSAGES.en[key]), key);
  }
});

/** Words for how Stellar works inside, and for a membership as the machinery names it. */
const INSIDE_WORDS = /\b(?:transactions?|hash(?:es)?|xdr|soroban|stroops?|lumens?|wasm|keypairs?|ledgers?|horizon|friendbot|rpc|tokens?|delegat\w*|checkpoints?|smart contracts?)\b|İşlem|işlem|jeton|akıllı sözleşme/i;

/** Words that would say or suggest that somebody looked a contract over, or that it cannot go wrong. */
const CLAIM_WORDS = /\b(?:audit\w*|review\w*|verified|certif\w*|safe|secure\w*|guarantee\w*|trusted by|approved by)\b|denetle\w*|güvenli\w*|garanti\w*|onaylı|incelen\w*|doğrulan\w*/i;

/** A real currency's name or sign, or the main network. */
const MONEY_WORDS = /[$€£₺]|\b(?:usd|eur|dollars?|euros?|lira\w*|mainnet|main network|public network)\b|ana ağ/i;

test('the page’s words name no machinery, make no claim about the contracts, and never name real money or the main network', () => {
  for (const key of OWN_KEYS) {
    for (const locale of BOTH) {
      const words = MESSAGES[locale][key];
      assert.ok(!INSIDE_WORDS.test(words), `${locale} ${key}: ${words}`);
      assert.ok(!CLAIM_WORDS.test(words), `${locale} ${key}: ${words}`);
      assert.ok(!MONEY_WORDS.test(words), `${locale} ${key}: ${words}`);
    }
  }
});

/** The owner named by the bare word, which in Turkish reads as an unfinished "this wallet has". */
const BARE_OWNER = /(?<![\p{L}])sahip(?![\p{L}])/iu;

test('Turkish names the owner with what is owned, never by the bare word', () => {
  assert.ok(BARE_OWNER.test('Bu cüzdan sahip: üyelikleri o verir.'));
  assert.ok(BARE_OWNER.test('Sahip üyelikleri verir'));
  assert.ok(!BARE_OWNER.test('Üyelikleri kasa sahibi verir'));
  assert.ok(!BARE_OWNER.test('kasa sahibinin cüzdanı'));
  for (const key of OWN_KEYS) assert.ok(!BARE_OWNER.test(MESSAGES.tr[key]), `${key}: ${MESSAGES.tr[key]}`);
  // The owner is named, so the check above measured something.
  assert.ok(OWN_KEYS.filter((key) => /kasa sahibi/.test(MESSAGES.tr[key])).length >= 5);
});

test('the page never says that nobody alone decides: the owner gives the votes, and one member is a majority', () => {
  const PROMISE = /no single|no wallet can|alone can never|tek bir kişinin|hiçbir cüzdan tek başına/i;
  assert.ok(PROMISE.test('Group money that no single person controls.'));
  assert.ok(PROMISE.test('hiçbir cüzdan tek başına ödeme yapamaz'));
  for (const key of OWN_KEYS) {
    for (const locale of BOTH) assert.ok(!PROMISE.test(MESSAGES[locale][key]), `${locale} ${key}: ${MESSAGES[locale][key]}`);
  }
  // What it says instead, in both languages: the owner can hold a majority, and one member pays out alone.
  assert.match(MESSAGES.en['treasury.ownerNote'], /wallets of their own .* more than half of the votes/);
  assert.match(MESSAGES.tr['treasury.ownerNote'], /Kendi cüzdanlarına .* yarısından fazlasını/);
  assert.match(MESSAGES.en['treasury.majorityNote'], /one member, that member approves and pays out alone/);
  assert.match(MESSAGES.tr['treasury.majorityNote'], /tek üye varken o üye tek başına/);
});

test('the three word checks do catch what they are for', () => {
  // Without this, a check that could never fire would pass as well as one that works.
  assert.ok(INSIDE_WORDS.test('Your transaction was sent.'));
  assert.ok(INSIDE_WORDS.test('Each member holds one token.'));
  assert.ok(INSIDE_WORDS.test('İşlem gönderildi.'));
  assert.ok(!INSIDE_WORDS.test('Each member holds one membership.'));
  assert.ok(CLAIM_WORDS.test('This contract was audited.'));
  assert.ok(CLAIM_WORDS.test('Bu sözleşme güvenlidir.'));
  assert.ok(!CLAIM_WORDS.test('Members approve a payment.'));
  assert.ok(MONEY_WORDS.test('Pay 5 dollars.'));
  assert.ok(MONEY_WORDS.test('Ana ağda yayımla.'));
  assert.ok(!MONEY_WORDS.test('Pay 5 test XLM.'));
});

test('an amount always reads as test XLM', () => {
  for (const locale of BOTH) {
    for (const key of ['treasury.balanceLabel', 'treasury.amountLabel']) assert.ok(typeof MESSAGES[locale][key] === 'string');
    assert.match(testMoneyWords(xlm(5), locale), /test XLM/);
    assert.match(MESSAGES[locale]['treasury.amountLabel'], /test XLM/i);
  }
});
