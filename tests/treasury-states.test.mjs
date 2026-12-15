/**
 * Every state the shared treasury's page can be in, drawn by React itself from
 * the real components and the real locale files, in English and in Turkish.
 *
 * `tests/treasury-view.test.mjs` holds which state the page decides on. This
 * file holds what each one then puts in front of a person: the treasury that
 * was read, with its empty states; the treasury that is gone with a cleared
 * test network, or put away after a long quiet spell; a passing problem; the
 * proposals with the way back to older ones; and the wallet card for each
 * state of a wallet. A button is on the page only where a press can help.
 *
 * Nothing here reaches the network, a wallet or the console: `draw` fails a
 * test that does. How the pages are drawn is in
 * `fixtures/shared-treasury/drawing.mjs`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { StrKey } from '@stellar/stellar-sdk';

import { assertCleanPage, draw, says, text } from './fixtures/shared-treasury/drawing.mjs';
import { CONTRACT_ID, FRIEND, WALLET, testAccount } from './fixtures/stellar/fake-network.mjs';

const { createElement } = await import('react');
const { Proposals, TreasuryState } = await import('../app/treasury-board.tsx');
const { ExampleBoard, ExampleFigures } = await import('../app/treasury-parts.tsx');
const { boardView, testMoneyWords } = await import('../app/treasury-view.ts');
const { problemWords } = await import('../app/stellar-problems.ts');
const { OutcomeLine, WalletCardView } = await import('../app/wallet-card.tsx');
const { shortAddress } = await import('../app/wallet-report.ts');
const { t } = await import('../lib/i18n/index.js');

const BOTH = ['en', 'tr'];
const OWNER = WALLET.publicKey();
const MEMBER = FRIEND.publicKey();
const GUEST = testAccount(4).publicKey();
const TREASURY_ID = CONTRACT_ID;
const MEMBERSHIP_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const NOW = 1_800_000_000;
const DAY = 86_400;
const xlm = (whole) => BigInt(whole) * BigInt(10_000_000);

/** A proposal as the calls library answers it. */
function proposal(over = {}) {
  return {
    id: 1,
    proposer: MEMBER,
    receiver: GUEST,
    amount: xlm(25),
    reason: 'New chairs',
    madeAt: NOW - DAY,
    closesAt: NOW + 6 * DAY,
    powerLedger: 100,
    totalPower: BigInt(5),
    approvedPower: BigInt(2),
    paid: false,
    ...over,
  };
}

/** A treasury that was read, with the proposals numbered `ids`, newest first. */
function shown(ids = [1], over = {}) {
  const readings = {
    membership: { ok: true, owner: OWNER, members: 5, mostMembers: 50 },
    treasury: { ok: true, membership: MEMBERSHIP_ID, moneyContract: TREASURY_ID, openDays: 7, balance: xlm(120), proposals: ids.length },
    proposals: { ok: true, proposals: ids.map((id) => proposal({ id })) },
  };
  return { ...boardView(true, readings, NOW), ...over };
}

/** Every `<button>` drawn, as its tag and its words. */
function buttons(html) {
  return [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((match) => ({ rests: /\sdisabled=""/.test(match[1]), words: text(match[2]).trim() }));
}

/* ------------------------------------------------------------------------ */
/* The treasury's own card                                                  */
/* ------------------------------------------------------------------------ */

function treasuryState(locale, board, over = {}) {
  return draw(createElement(TreasuryState, { locale, board, stale: false, busy: false, onReadAgain() {}, ...over }));
}

test('a treasury gone with a cleared test network says so and how to start again, with no button that cannot help', () => {
  for (const locale of BOTH) {
    const html = treasuryState(locale, { kind: 'gone' });
    for (const words of [t('treasury.goneTitle', locale), problemWords('contract-not-found', locale), t('treasury.goneBody', locale)]) {
      assert.ok(says(html, words), `${locale}: ${words}`);
    }
    assert.deepEqual(buttons(html), [], locale);
    assertCleanPage(html, locale);
  }
});

test('a treasury put away after a long quiet spell says what to do next, and offers no reading that can only fail', () => {
  for (const locale of BOTH) {
    const html = treasuryState(locale, { kind: 'archived' });
    for (const key of ['treasury.archivedTitle', 'treasury.archivedBody', 'treasury.archivedNext']) {
      assert.ok(says(html, t(key, locale)), `${locale} ${key}`);
    }
    // No reading brings it back, so "Read again" is not there to be pressed in vain.
    assert.deepEqual(buttons(html), [], locale);
    assert.ok(!says(html, t('treasury.readAgain', locale)), locale);
    assertCleanPage(html, locale);
  }
  // The next step names where to publish again, and what is left behind.
  assert.match(t('treasury.archivedNext', 'en'), /publish the app’s contracts again on Tellop’s Stellar page/);
  assert.match(t('treasury.archivedNext', 'tr'), /Tellop’un Stellar sayfasında .* yeniden yayımla/);
});

test('a passing problem is said in the kit’s words, with one button to read again that rests while a step is underway', () => {
  for (const locale of BOTH) {
    for (const reason of ['busy', 'unreachable', 'unexpected-answer']) {
      const html = treasuryState(locale, { kind: 'problem', reason });
      assert.ok(says(html, problemWords(reason, locale)), `${locale} ${reason}`);
      assert.deepEqual(buttons(html), [{ rests: false, words: t('treasury.readAgain', locale) }], `${locale} ${reason}`);
      assertCleanPage(html, locale);
    }
    const underway = treasuryState(locale, { kind: 'problem', reason: 'busy' }, { busy: true });
    assert.deepEqual(buttons(underway), [{ rests: true, words: t('treasury.readAgain', locale) }], locale);
  }
});

test('before publishing and while it is read, the card says so and draws no button', () => {
  for (const locale of BOTH) {
    const before = treasuryState(locale, { kind: 'not-published' });
    assert.ok(says(before, t('treasury.notPublishedTitle', locale)) && says(before, t('treasury.notPublishedBody', locale)), locale);
    // The numbers it shows meanwhile are the example's, marked as an example, and it reads nothing.
    assert.ok(says(before, t('treasury.exampleBadge', locale)) && says(before, testMoneyWords(xlm(310), locale)), locale);
    assert.ok(!says(treasuryState(locale, { kind: 'reading' }), t('treasury.exampleBadge', locale)), locale);
    const reading = treasuryState(locale, { kind: 'reading' });
    assert.ok(says(reading, t('treasury.reading', locale)), locale);
    for (const html of [before, reading]) {
      assert.deepEqual(buttons(html), [], locale);
      assertCleanPage(html, locale);
    }
  }
});

test('a treasury that was read names the wallet that gives memberships, and says when it has no member or no test XLM, exactly', () => {
  for (const locale of BOTH) {
    const full = treasuryState(locale, shown());
    assert.ok(says(full, t('treasury.ownerLine', locale, { owner: shortAddress(OWNER) })), locale);
    // The owner's whole address is kept on its line, for a reader who wants all of it.
    assert.ok(full.includes(`title="${OWNER}"`), locale);
    assert.ok(says(full, testMoneyWords(xlm(120), locale)), locale);
    for (const key of ['treasury.noMembers', 'treasury.emptyTreasury', 'treasury.staleNote']) {
      assert.ok(!says(full, t(key, locale)), `${locale} ${key} is said of a treasury with members and test XLM`);
    }
    assert.deepEqual(buttons(full), [{ rests: false, words: t('treasury.readAgain', locale) }], locale);
    // The meter under the members' count shows how many of the memberships are given: 5 of 50.
    assert.ok(/aria-valuenow="10"/.test(full) && !/aria-valuenow="10"/.test(treasuryState(locale, shown([1], { members: 0 }))), locale);

    // No member yet, and one member.
    assert.ok(says(treasuryState(locale, shown([1], { members: 0 })), t('treasury.noMembers', locale)), locale);
    assert.ok(!says(treasuryState(locale, shown([1], { members: 1 })), t('treasury.noMembers', locale)), locale);
    // Nothing in the treasury, and the smallest amount there is.
    assert.ok(says(treasuryState(locale, shown([1], { balance: BigInt(0) })), t('treasury.emptyTreasury', locale)), locale);
    assert.ok(!says(treasuryState(locale, shown([1], { balance: BigInt(1) })), t('treasury.emptyTreasury', locale)), locale);

    // After a reading that failed, the earlier numbers stay and a line says that they may be old.
    const stale = treasuryState(locale, shown(), { stale: true });
    assert.ok(says(stale, t('treasury.staleNote', locale)) && says(stale, testMoneyWords(xlm(120), locale)), locale);
    assert.deepEqual(buttons(stale), [{ rests: false, words: t('treasury.readAgain', locale) }], locale);
    for (const html of [full, stale]) assertCleanPage(html, locale);
  }
});

/* ------------------------------------------------------------------------ */
/* The proposals, and the way back to older ones                            */
/* ------------------------------------------------------------------------ */

const NO_SEAT = { kind: 'none', hint: null };

function proposals(locale, board, over = {}) {
  const resting = { busy: false, onBusy() {}, onDone() {}, onOlder() {} };
  return draw(createElement(Proposals, { ...resting, locale, board, seat: NO_SEAT, standings: {}, treasuryId: TREASURY_ID, wallet: null, ...over }));
}

const noticesDrawn = (html) => (html.match(/class="hall-notice"/g) ?? []).length;

test('with no proposal yet the board says so; with some, each is a notice with its receiver’s whole address', () => {
  for (const locale of BOTH) {
    const none = proposals(locale, shown([]));
    assert.ok(says(none, t('treasury.noProposals', locale)), locale);
    assert.equal(noticesDrawn(none), 0, locale);
    assert.ok(!none.includes('data-treasury-older'), locale);

    const three = proposals(locale, shown([3, 2, 1]));
    assert.ok(!says(three, t('treasury.noProposals', locale)), locale);
    assert.equal(noticesDrawn(three), 3, locale);
    assert.equal((three.match(/data-treasury-receiver/g) ?? []).length, 3, locale);
    assert.equal(text(three).split(GUEST).length - 1, 3, `${locale}: each notice shows the whole receiver address once`);
    for (const html of [none, three]) assertCleanPage(html, locale);
  }
});

test('the one line for a wallet that cannot press anything stands above the proposals, or in the blank notice of a board with none', () => {
  for (const locale of BOTH) {
    const hint = t('treasury.connectFirst', locale);
    const some = proposals(locale, shown(), { seat: { kind: 'none', hint } });
    assert.ok(says(some, hint), locale);
    assert.ok(text(some).indexOf(hint) < some.indexOf('class="hall-notice"'), `${locale}: the line does not stand above the notices`);
    assert.ok(!says(proposals(locale, shown()), hint), locale);
    // With no proposal yet the board is one blank notice: who posts the first one, then the same line, once.
    const none = proposals(locale, shown([]), { seat: { kind: 'none', hint } });
    const blank = none.slice(none.indexOf('class="hall-empty"'));
    assert.ok(none.includes('class="hall-empty"') && says(blank, t('treasury.noProposals', locale)) && says(blank, hint), locale);
    assert.ok(text(blank).indexOf(t('treasury.noProposals', locale)) < text(blank).indexOf(hint), locale);
    assert.equal(text(none).split(hint).length - 1, 1, `${locale}: the line is said twice`);
  }
});

test('the receiver’s whole address is a line of the notice, never the guide’s box for copying', () => {
  for (const locale of BOTH) {
    const html = proposals(locale, shown([3, 2, 1]));
    assert.equal((html.match(/class="hall-notice-address"/g) ?? []).length, 3, locale);
    assert.ok(!html.includes('hall-copy-value'), locale);
  }
});

test('a treasury that was just published shows what comes next as one slip each, with a mark, exactly while it applies', () => {
  const slips = (html) => (html.match(/class="hall-next-step"/g) ?? []).length;
  for (const locale of BOTH) {
    assert.equal(slips(treasuryState(locale, shown())), 0, locale);
    assert.equal(slips(treasuryState(locale, shown([1], { members: 0 }))), 1, locale);
    assert.equal(slips(treasuryState(locale, shown([1], { balance: BigInt(0) }))), 1, locale);
    const both = treasuryState(locale, shown([], { members: 0, balance: BigInt(0) }));
    assert.equal(slips(both), 2, locale);
    // Each slip is a mark for the eye, then its words: the first membership, then the first test XLM.
    const [, first, second] = both.split('class="hall-next-step"');
    assert.ok(first.includes('<svg') && says(first, t('treasury.noMembers', locale)), locale);
    assert.ok(second.includes('<svg') && says(second, t('treasury.emptyTreasury', locale)), locale);
    // The owner's line stays above them.
    assert.ok(text(both).indexOf(t('treasury.ownerLine', locale, { owner: shortAddress(OWNER) })) < text(both).indexOf(t('treasury.noMembers', locale)), locale);
  }
});

test('the line after a press carries a mark: a step that went through and a problem never differ by colour alone', () => {
  for (const locale of BOTH) {
    const done = draw(createElement(OutcomeLine, { locale, outcome: { ok: true, hash: null, words: t('treasury.approvedDone', locale) } }));
    assert.ok(/<p[^>]*data-outcome="done"[^>]*role="status"|<p[^>]*role="status"[^>]*data-outcome="done"/.test(done), locale);
    assert.ok(done.includes('<svg') && done.includes('aria-hidden="true"') && says(done, t('treasury.approvedDone', locale)), locale);
    assert.ok(!done.includes('role="alert"'), locale);

    const refused = draw(createElement(OutcomeLine, { locale, outcome: { ok: false, reason: 'declined', hash: null } }));
    assert.ok(refused.includes('role="alert"') && refused.includes('<svg') && says(refused, problemWords('declined', locale)), locale);
    assert.ok(!refused.includes('data-outcome="done"'), locale);
    // The page's own words for a step that did not go through win over the kit's.
    const own = draw(createElement(OutcomeLine, { locale, outcome: { ok: false, reason: 'rejected', hash: null, words: t('treasury.payOutWaits', locale) } }));
    assert.ok(says(own, t('treasury.payOutWaits', locale)) && !says(own, problemWords('rejected', locale)), locale);
    assert.equal(draw(createElement(OutcomeLine, { locale, outcome: null })), '', locale);

    // Older proposals that could not be read: the same kind of line, said as a status.
    const older = proposals(locale, shown([9, 8], { olderProblem: 'busy' }));
    const line = older.slice(older.indexOf('data-outcome="note"'));
    assert.ok(older.includes('data-outcome="note"') && line.slice(0, line.indexOf('</p>')).includes('<svg'), locale);
  }
});

test('while older proposals are left the board says how many are shown and offers the next ones back, exactly', () => {
  for (const locale of BOTH) {
    const older = t('treasury.showOlder', locale);
    // The first proposal ever made is shown: nothing is older, so nothing is offered.
    const all = proposals(locale, shown([2, 1]));
    assert.ok(!all.includes('data-treasury-older') && !says(all, older), locale);
    // One proposal is older than the oldest one shown.
    const one = proposals(locale, shown([3, 2]));
    assert.ok(says(one, t('treasury.newestOnly', locale, { shown: '2', all: '3' })), locale);
    assert.deepEqual(buttons(one), [{ rests: false, words: older }], locale);
    // Ten shown of twenty-three, and the button rests while a step is underway.
    const many = proposals(locale, shown([23, 22, 21, 20, 19, 18, 17, 16, 15, 14]), { busy: true });
    assert.ok(says(many, t('treasury.newestOnly', locale, { shown: '10', all: '23' })), locale);
    assert.deepEqual(buttons(many), [{ rests: true, words: older }], locale);
    // The offer stands below the notices, where the older ones will follow.
    assert.ok(one.indexOf('data-treasury-older') > one.lastIndexOf('class="hall-notice"'), locale);
    for (const html of [all, one, many]) assertCleanPage(html, locale);
  }
});

test('older proposals that could not be read keep the newer ones on the board, with the reason, and a button only if a press can help', () => {
  for (const locale of BOTH) {
    // A passing problem: its words, and the button to try again.
    const busy = proposals(locale, shown([9, 8], { olderProblem: 'busy' }));
    assert.equal(noticesDrawn(busy), 2, locale);
    assert.ok(says(busy, t('treasury.olderProblem', locale)) && says(busy, problemWords('busy', locale)), locale);
    assert.deepEqual(buttons(busy), [{ rests: false, words: t('treasury.showOlder', locale) }], locale);
    // Older proposals that the test network put away: no reading brings them back, so no button.
    const away = proposals(locale, shown([9, 8], { olderProblem: 'contract-archived' }));
    assert.equal(noticesDrawn(away), 2, locale);
    assert.ok(says(away, t('treasury.olderArchived', locale)), locale);
    assert.deepEqual(buttons(away), [], locale);
    for (const html of [busy, away]) assertCleanPage(html, locale);
  }
});

test('each notice’s buttons are read out with their proposal’s number', () => {
  for (const locale of BOTH) {
    const seat = { kind: 'seated', address: MEMBER, owner: false, member: true, testMoney: xlm(50) };
    const standing = { ok: true, power: BigInt(1), approved: false };
    const board = { ...shown([7, 6]), proposals: [proposal({ id: 7, approvedPower: BigInt(3) }), proposal({ id: 6 })] };
    const html = proposals(locale, board, { seat, standings: { 7: standing, 6: standing }, wallet: MEMBER });
    const named = (key, number) => `${t(key, locale)} ${t('treasury.forProposal', locale, { number })}`.replace(/\s+/g, ' ');
    assert.deepEqual(
      buttons(html).map((button) => button.words.replace(/\s+/g, ' ')),
      [named('treasury.approveAction', '7'), named('treasury.payOutAction', '7'), named('treasury.approveAction', '6'), t('treasury.showOlder', locale)],
      locale,
    );
    // The number is for a screen reader only: what is seen stays the short word.
    assert.equal((html.match(/<span class="sr-only">/g) ?? []).length, 3, locale);
  }
});

test('the example’s notices carry the example mark of their own, beside the one on its figures', () => {
  for (const locale of BOTH) {
    // The figures stand in the treasury's band and the notices on the board: each part carries the mark once.
    const figures = draw(createElement(ExampleFigures, { locale }));
    const board = draw(createElement(ExampleBoard, { locale }));
    assert.equal(text(figures).split(t('treasury.exampleBadge', locale)).length - 1, 1, locale);
    assert.equal(text(board).split(t('treasury.exampleBadge', locale)).length - 1, 1, locale);
    const html = figures + board;
    // The example's wallets are made up: no whole address is drawn for them.
    assert.ok(!html.includes('data-treasury-receiver'), locale);
    assert.ok(!/G[A-Z2-7]{55}/.test(html), locale);
  }
});

/* ------------------------------------------------------------------------ */
/* The wallet card, for each state of a wallet                              */
/* ------------------------------------------------------------------------ */

function walletCard(locale, wallet, over = {}) {
  const resting = {
    balance: { kind: 'reading' },
    fundingProblem: null,
    fundingOutcome: null,
    busy: false,
    connectWait: null,
    fundingWait: null,
    onConnect() {},
    onGetTestMoney() {},
    onReadBalance() {},
  };
  const html = draw(createElement(WalletCardView, { ...resting, locale, intro: t('treasury.walletIntro', locale), wallet, ...over }));
  assert.ok(html.includes('data-stellar-wallet-panel'), locale);
  assert.ok(says(html, t('wallet.title', locale)) && says(html, t('treasury.walletIntro', locale)), locale);
  assertCleanPage(html, locale);
  return html;
}

test('before a wallet is connected the card says where things stand: looking, the preview, no wallet, ready, waiting', () => {
  for (const locale of BOTH) {
    const connect = t('wallet.connect', locale);
    const checking = walletCard(locale, { kind: 'checking' });
    assert.ok(says(checking, t('wallet.checking', locale)), locale);
    assert.deepEqual(buttons(checking), [], locale);

    // Inside Tellop's preview no wallet can run: one line says to open the app in the browser, and no button is drawn.
    const preview = walletCard(locale, { kind: 'preview' });
    assert.ok(says(preview, problemWords('open-in-browser', locale)), locale);
    assert.deepEqual(buttons(preview), [], locale);

    // No wallet in this browser: the reason, where to get one, and a Connect that rests.
    const missing = walletCard(locale, { kind: 'missing' });
    assert.ok(says(missing, problemWords('wallet-missing', locale)) && says(missing, t('wallet.getFreighter', locale)), locale);
    assert.deepEqual(buttons(missing), [{ rests: true, words: connect }], locale);

    const ready = walletCard(locale, { kind: 'ready', problem: null });
    assert.deepEqual(buttons(ready), [{ rests: false, words: connect }], locale);
    assert.ok(!ready.includes('role="alert"'), locale);

    // The person said no in their wallet: an ordinary state, said in words, and Connect is there again.
    const declined = walletCard(locale, { kind: 'ready', problem: 'declined' });
    assert.ok(says(declined, problemWords('declined', locale)) && declined.includes('role="alert"'), locale);
    assert.deepEqual(buttons(declined), [{ rests: false, words: connect }], locale);

    const connecting = walletCard(locale, { kind: 'connecting' });
    assert.deepEqual(buttons(connecting), [{ rests: true, words: connect }], locale);
  }
});

test('a wallet set to another network is told how to switch, with one button to check again', () => {
  for (const locale of BOTH) {
    const html = walletCard(locale, { kind: 'wrong-network', address: MEMBER, busy: false });
    assert.ok(says(html, t('wallet.wrongNetwork', locale)) && says(html, shortAddress(MEMBER)), locale);
    assert.deepEqual(buttons(html), [{ rests: false, words: t('wallet.checkAgain', locale) }], locale);
    assert.deepEqual(buttons(walletCard(locale, { kind: 'wrong-network', address: MEMBER, busy: true })), [{ rests: true, words: t('wallet.checkAgain', locale) }], locale);
  }
});

test('a connected wallet shows its address and its test XLM, and offers free test XLM only while it has none', () => {
  for (const locale of BOTH) {
    const connected = { kind: 'connected', address: MEMBER };
    const getTestMoney = t('wallet.getTestMoney', locale);

    const reading = walletCard(locale, connected);
    assert.ok(says(reading, shortAddress(MEMBER)) && reading.includes(`title="${MEMBER}"`), locale);
    assert.ok(says(reading, t('wallet.balanceReading', locale)), locale);
    assert.deepEqual(buttons(reading), [], locale);

    const empty = walletCard(locale, connected, { balance: { kind: 'not-funded' } });
    assert.ok(says(empty, t('stellar.testMoney', locale, { amount: '0' })), locale);
    assert.deepEqual(buttons(empty), [{ rests: false, words: getTestMoney }], locale);
    // Free test XLM could not be given just now: the reason, and the button stays.
    const refused = walletCard(locale, connected, { balance: { kind: 'not-funded' }, fundingProblem: 'busy' });
    assert.ok(says(refused, problemWords('busy', locale)), locale);
    assert.deepEqual(buttons(refused), [{ rests: false, words: getTestMoney }], locale);

    // With test XLM, in the reader's own way of writing a number, and never under a real currency's name.
    const funded = walletCard(locale, connected, { balance: { kind: 'funded', testMoney: '12.5000000' }, fundingOutcome: { ok: true, hash: null, words: t('wallet.funded', locale) } });
    assert.ok(says(funded, t('stellar.testMoney', locale, { amount: locale === 'tr' ? '12,5' : '12.5' })), locale);
    assert.ok(says(funded, t('wallet.funded', locale)), locale);
    assert.deepEqual(buttons(funded), [], locale);

    // The amount could not be read: the reason, and a button that reads it again.
    const unread = walletCard(locale, connected, { balance: { kind: 'problem', reason: 'unreachable' } });
    assert.ok(says(unread, problemWords('unreachable', locale)), locale);
    assert.deepEqual(buttons(unread), [{ rests: false, words: t('wallet.tryAgain', locale) }], locale);
  }
});
