/**
 * The shared treasury's page drawn by React itself, on the server, from the
 * real components and the real locale files, in English and in Turkish.
 *
 * Held here: the first page opens with what the app is and that its money is
 * test money, then the working part with how it works in five steps, then
 * what it shows about Stellar and what a group should know; before publishing it shows an
 * example and what to fill in, with the test money's address handed down from
 * the kit's own constant; after publishing its first paint only says that the
 * treasury is being read; a treasury that was read shows its figures and its
 * notices; each wallet gets exactly the forms it may use, and each proposal
 * exactly the buttons a press can succeed on; every control is a kit piece;
 * no bare message key reaches the page; and nothing is written to the console
 * or asked of the network while any of it draws.
 *
 * The last checks hold what the page asks the network once it is published,
 * against a stand-in network: three reads as it loads, and for a connected
 * wallet one read and one more for each proposal that is still open.
 *
 * How the pages are drawn, and how the project's language is pinned to
 * English and then Turkish, is in `fixtures/shared-treasury/drawing.mjs`.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { StrKey } from '@stellar/stellar-sdk';

import { answerReads, scList, scRecord, scText, scU128, scU32, withNetwork } from './fixtures/shared-treasury/contract-answers.mjs';
import { assertCleanPage, draw, inLanguage, says, text } from './fixtures/shared-treasury/drawing.mjs';
import {
  CONTRACT_ID,
  ENDPOINTS,
  FRIEND,
  WALLET,
  scAddress,
  scBool,
  scI128,
  scU64,
  simulationSuccess,
  testAccount,
} from './fixtures/stellar/fake-network.mjs';

const { createElement } = await import('react');
const { default: Page } = await import('../app/page.tsx');
const { TreasuryArea } = await import('../app/treasury-area.tsx');
const { NoticeSteps, TakePart } = await import('../app/treasury-forms.tsx');
const { ProposalNotice, TreasuryFigures } = await import('../app/treasury-parts.tsx');
const { readBoard, readWalletPlace } = await import('../app/treasury-reading.ts');
const { boardView, membersWords, noticeView, openDaysWords, seatWords, testMoneyWords } = await import('../app/treasury-view.ts');
const { problemWords } = await import('../app/stellar-problems.ts');
const { getLocale, t } = await import('../lib/i18n/index.js');
const { TEST_MONEY_CONTRACT } = await import('../lib/stellar/deployment.ts');

const BOTH = ['en', 'tr'];
const OWNER = WALLET.publicKey();
const MEMBER = FRIEND.publicKey();
const GUEST = testAccount(4).publicKey();
const TREASURY_ID = CONTRACT_ID;
const MEMBERSHIP_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const NOW = 1_800_000_000;
const DAY = 86_400;
const xlm = (whole) => BigInt(whole) * BigInt(10_000_000);

/** The steps drawn, by the name each form carries. */
function stepsDrawn(html) {
  return [...html.matchAll(/data-treasury-step="([a-z-]+)"/g)].map((match) => match[1]);
}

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

function board(over = {}) {
  const readings = {
    membership: { ok: true, owner: OWNER, members: 5, mostMembers: 50 },
    treasury: { ok: true, membership: MEMBERSHIP_ID, moneyContract: TREASURY_ID, openDays: 7, balance: xlm(120), proposals: 1 },
    proposals: { ok: true, proposals: [proposal()] },
  };
  return { ...boardView(true, readings, NOW), ...over };
}

const resting = { busy: false, onBusy() {}, onDone() {} };

test('the pinned language is the one the first page reads, whatever language.json holds', async () => {
  assert.equal(getLocale(), 'en');
  assert.equal(await inLanguage('tr', () => getLocale()), 'tr');
  assert.equal(getLocale(), 'en');
});

/* ------------------------------------------------------------------------ */
/* The first page                                                           */
/* ------------------------------------------------------------------------ */

test('the first page opens with what the app is, then the working part with how it works in five steps, then what to know', async () => {
  for (const locale of BOTH) {
    const html = await inLanguage(locale, async () => draw(await Page()));
    assert.match(html, /^<main [^>]*data-tellop-app-marker="ok"/, `${locale}: the marker is on the outermost element`);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, locale);
    for (const key of ['app.title', 'app.tagline', 'treasury.introWhat', 'treasury.introStellar', 'stellar.testNetwork', 'stellar.testMoneyApp']) {
      assert.ok(says(html, t(key, locale)), `${locale} ${key}`);
    }
    // The opening and the test-money line come first, then the wallet and the board,
    // then "How it works", and the three things to know at the foot.
    const order = [
      'app.title',
      'treasury.introWhat',
      'stellar.testMoneyApp',
      'wallet.title',
      'treasury.proposalsTitle',
      'treasury.howTitle',
      'treasury.stepOneTitle',
      'treasury.stepTwoTitle',
      'treasury.stepThreeTitle',
      'treasury.stepFourTitle',
      'treasury.stepFiveTitle',
      'treasury.notesTitle',
      'treasury.noteStellarTitle',
      'treasury.noteOwnerTitle',
      'treasury.noteMajorityTitle',
    ];
    const places = order.map((key) => text(html).indexOf(t(key, locale)));
    assert.ok(places.every((place) => place >= 0), `${locale}: ${JSON.stringify(places)}`);
    assert.deepEqual([...places].sort((a, b) => a - b), places, `${locale}: the page's parts are out of order`);
    for (const key of ['treasury.stepOneBody', 'treasury.stepTwoBody', 'treasury.stepThreeBody', 'treasury.stepFourBody', 'treasury.stepFiveBody', 'treasury.ownerNote', 'treasury.majorityNote']) {
      assert.ok(says(html, t(key, locale)), `${locale} ${key}`);
    }
    // Each of the three things to know stands under its own heading, in sight: none is folded away.
    const notes = html.slice(html.indexOf('id="good-to-know"'));
    assert.ok(notes.length > 0 && !/\shidden(?:=|\s|>)/.test(notes), `${locale}: a thing to know is hidden`);
    const noteOrder = ['treasury.noteStellarTitle', 'treasury.introStellar', 'treasury.noteOwnerTitle', 'treasury.ownerNote', 'treasury.noteMajorityTitle', 'treasury.majorityNote'].map((key) => text(notes).indexOf(t(key, locale)));
    assert.ok(noteOrder.every((place) => place >= 0), `${locale}: ${JSON.stringify(noteOrder)}`);
    assert.deepEqual([...noteOrder].sort((a, b) => a - b), noteOrder, `${locale}: a thing to know is under another's heading`);
    assert.equal((html.match(/class="hall-step"/g) ?? []).length, 5, locale);
    // The wallet card is the kit's, still looking for a wallet on its first paint: no button yet.
    assert.ok(html.includes('data-stellar-wallet-panel'), locale);
    assert.ok(says(html, t('wallet.checking', locale)), locale);
    assert.ok(says(html, t('treasury.walletIntro', locale)), locale);
    assert.ok(!says(html, t('wallet.connect', locale)), `${locale}: a connect button is drawn before the wallet was looked for`);
    assertCleanPage(html, locale);
  }
});

test('the first page draws no part of the kit’s start page that this app does not use', async () => {
  const html = await inLanguage('en', async () => draw(await Page()));
  for (const key of ['notes.fieldLabel', 'notes.saveAction', 'print.savePdf', 'fundraiser.progressTitle']) {
    assert.ok(!says(html, t(key, 'en')), key);
  }
  assert.ok(!html.includes('starting-page'));
});

/* ------------------------------------------------------------------------ */
/* Before publishing                                                        */
/* ------------------------------------------------------------------------ */

const notPublished = (locale, over = {}) =>
  draw(createElement(TreasuryArea, { locale, membershipId: null, treasuryId: null, testMoneyContract: TEST_MONEY_CONTRACT, ...over }));

test('before publishing, the page says so and shows an example treasury marked as an example', () => {
  for (const locale of BOTH) {
    const html = notPublished(locale);
    for (const key of [
      'treasury.notPublishedTitle',
      'treasury.notPublishedBody',
      'treasury.exampleBadge',
      'treasury.exampleNote',
      'treasury.exampleReasonOne',
      'treasury.exampleReasonTwo',
      'treasury.exampleReasonThree',
      'treasury.stageOpen',
      'treasury.stageReady',
      'treasury.stagePaid',
      'treasury.proposalsTitle',
    ]) {
      assert.ok(says(html, t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(says(html, testMoneyWords(xlm(310), locale)), locale);
    assert.ok(says(html, t('treasury.tally', locale, { approved: '2', total: '5' })), locale);
    assert.ok(says(html, t('treasury.tallyNeeded', locale, { needed: '3' })), locale);
    assert.equal((html.match(/class="hall-notice"/g) ?? []).length, 3, locale);
    // Nothing to press but Copy: no form, no approve, no pay-out. ("How it works" names "Pay out" in its words,
    // so the buttons themselves are counted.)
    assert.deepEqual(stepsDrawn(html), [], locale);
    const pressed = [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((match) => text(match[1]).trim());
    assert.deepEqual(pressed, [t('treasury.copy', locale)], locale);
    for (const key of ['treasury.takePartTitle', 'treasury.reading']) {
      assert.ok(!says(html, t(key, locale)), `${locale} ${key}`);
    }
    // The example's figures stand in the treasury's band, with the meter of its memberships, and the slip
    // under them leads down to what to fill in.
    assert.ok(says(html, t('treasury.membersCount', locale, { members: '5', most: '50' })), locale);
    assert.ok(/role="progressbar"[^>]*aria-valuenow="10"|aria-valuenow="10"[^>]*role="progressbar"/.test(html), `${locale}: the members' meter is not drawn`);
    assert.ok(says(html, t('treasury.guideJump', locale)), locale);
    assert.ok(html.includes('href="#before-you-publish"') && html.includes('id="before-you-publish"'), `${locale}: the link to the guide leads nowhere`);
    assert.ok(html.indexOf('href="#before-you-publish"') < html.indexOf('id="before-you-publish"'), locale);
    assertCleanPage(html, locale);
  }
});

test('before publishing, the page says what goes into each value, and shows the test money’s address for copying', () => {
  for (const locale of BOTH) {
    const html = notPublished(locale);
    for (const key of [
      'treasury.guideTitle',
      'treasury.guideIntro',
      'treasury.guideMembership',
      'treasury.guideTreasury',
      'treasury.guideOwner',
      'treasury.guideMoney',
      'treasury.guideDays',
      'treasury.guideMembershipValue',
      'treasury.guideAfter',
      'treasury.copy',
    ]) {
      assert.ok(says(html, t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(html.includes(TEST_MONEY_CONTRACT), `${locale}: the test money's address is not shown`);
    // With no wallet connected, no wallet's address is offered for the owner.
    assert.ok(!says(html, t('treasury.guideOwnerConnected', locale)), locale);
  }
});

/**
 * A value's or a contract's name as Tellop's Stellar page writes it for a
 * person, in every language: `money_contract` reads "Money contract".
 */
function labelOnTellop(name) {
  const words = name.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

test('the guide names each contract and each value by the label a person sees on Tellop’s Stellar page, never by its name in the code', () => {
  const values = (name) => Object.keys(JSON.parse(readFileSync(new URL(`../stellar/contracts/${name}.values.json`, import.meta.url), 'utf8')));
  assert.deepEqual(values('membership'), ['owner']);
  assert.deepEqual(values('treasury').sort(), ['membership', 'money_contract', 'open_days']);
  assert.equal(labelOnTellop('money_contract'), 'Money contract');
  const labels = [...values('membership'), 'money_contract', 'open_days', 'membership'].map(labelOnTellop);
  assert.deepEqual(labels, ['Owner', 'Money contract', 'Open days', 'Membership']);
  for (const locale of BOTH) {
    const html = notPublished(locale);
    // One label for each value of the two values files, in the order of the guide. Turkish adds what the label means.
    const drawn = [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map((match) => match[1]);
    assert.equal(drawn.length, labels.length, `${locale}: ${drawn}`);
    drawn.forEach((words, at) => {
      if (locale === 'en') assert.equal(words, labels[at]);
      else assert.ok(words.startsWith(`${labels[at]} (`) && words.endsWith(')'), `${locale}: ${words}`);
    });
    // The two contracts by the names Tellop gives them, which it does not translate.
    for (const [key, contract] of [['treasury.guideMembership', 'membership'], ['treasury.guideTreasury', 'treasury']]) {
      assert.ok(t(key, locale).includes(`“${labelOnTellop(contract)}”`), `${locale} ${key}: ${t(key, locale)}`);
    }
    // No name written as the code writes it reaches the page ("owner" and "membership" are ordinary words too,
    // and the labels above hold those two).
    assert.ok(!/[a-z]_[a-z]/.test(text(html)), `${locale}: a name from the code is on the page`);
    // The publish button is quoted as it reads once this app's two contracts are ready.
    assert.ok(says(html, locale === 'en' ? '“Publish 2 contracts to the test network”' : '“2 sözleşmeyi test ağında yayımla”'), locale);
  }
});

test('the address shown for the test money is the one handed down, and no address is typed into the page’s own files', () => {
  // Whatever address the server hands down is the one shown: the page holds no copy of its own.
  const html = notPublished('en', { testMoneyContract: MEMBERSHIP_ID });
  assert.ok(html.includes(MEMBERSHIP_ID));
  assert.ok(!html.includes(TEST_MONEY_CONTRACT));
  // And no file of the page's own has a contract's or a wallet's address typed into it.
  const own = readdirSync(new URL('../app/', import.meta.url)).filter((name) => /^(?:page|treasury-[a-z]+|wallet-report)\.tsx?$/.test(name));
  assert.ok(own.length >= 6, 'the page’s files were not found, so nothing was measured');
  for (const name of own) {
    assert.ok(!/\b[CG][A-Z2-7]{55}\b/.test(readFileSync(new URL(`../app/${name}`, import.meta.url), 'utf8')), name);
  }
});

test('with only one of the two contracts published, the page still reads nothing and shows the guide', () => {
  for (const ids of [{ membershipId: MEMBERSHIP_ID }, { treasuryId: TREASURY_ID }]) {
    const html = notPublished('en', ids);
    assert.ok(says(html, t('treasury.notPublishedTitle', 'en')));
    assert.ok(html.includes('data-treasury-guide'));
    assert.ok(!says(html, t('treasury.reading', 'en')));
  }
});

/* ------------------------------------------------------------------------ */
/* After publishing                                                         */
/* ------------------------------------------------------------------------ */

test('after publishing, the first paint only says that the treasury is being read: no example, no guide, nothing asked yet', () => {
  for (const locale of BOTH) {
    const html = draw(createElement(TreasuryArea, { locale, membershipId: MEMBERSHIP_ID, treasuryId: TREASURY_ID, testMoneyContract: TEST_MONEY_CONTRACT }));
    assert.ok(says(html, t('treasury.reading', locale)), locale);
    assert.ok(!html.includes('data-treasury-example'), locale);
    assert.ok(!html.includes('data-treasury-guide'), locale);
    assert.ok(!html.includes(TEST_MONEY_CONTRACT), locale);
    for (const key of ['treasury.notPublishedTitle', 'treasury.exampleBadge', 'treasury.takePartTitle']) {
      assert.ok(!says(html, t(key, locale)), `${locale} ${key}`);
    }
    assert.deepEqual(stepsDrawn(html), [], locale);
    assert.ok(html.includes('data-stellar-wallet-panel'), locale);
    assertCleanPage(html, locale);
  }
});

test('a treasury that was read shows what it holds, its members and its notices, each with its votes on a bar', () => {
  for (const locale of BOTH) {
    const shown = board();
    const figures = draw(
      createElement(TreasuryFigures, {
        locale,
        balanceWords: testMoneyWords(shown.balance, locale),
        membersWords: membersWords(shown.members, shown.mostMembers, locale),
        openDaysWords: openDaysWords(shown.openDays, locale),
      }),
    );
    for (const words of [
      t('treasury.boardTitle', locale),
      t('treasury.balanceLabel', locale),
      testMoneyWords(xlm(120), locale),
      t('treasury.membersLabel', locale),
      t('treasury.membersCount', locale, { members: '5', most: '50' }),
      t('treasury.openDaysLabel', locale),
      t('treasury.openDays', locale, { days: '7' }),
    ]) {
      assert.ok(says(figures, words), `${locale}: ${words}`);
    }
    // Real numbers are never marked as an example.
    assert.ok(!says(figures, t('treasury.exampleBadge', locale)), locale);

    const view = noticeView(shown.proposals[0], NOW, locale);
    const notice = draw(createElement(ProposalNotice, { locale, notice: view }));
    assert.match(notice, /^<li class="hall-notice" data-stage="open"/);
    // The receiver's address is written out whole, so a member can compare all of it before approving.
    assert.equal(GUEST.length, 56);
    assert.ok(says(notice, t('treasury.noticeReceiverWhole', locale)), locale);
    assert.ok(text(notice).includes(GUEST), `${locale}: the whole receiver address is not on the notice`);
    assert.ok(notice.includes(`title="${MEMBER}"`), `${locale}: the proposer's whole address is not kept on its line`);
    for (const words of [view.title, 'New chairs', view.payWords, view.byWords, view.stageWords, view.tallyWords, view.neededWords, view.whenWords]) {
      assert.ok(says(notice, words), `${locale}: ${words}`);
    }
    // Two bars: the approvals, read out by their words, and the mark for "more than half", hidden from a screen reader.
    const bars = [...notice.matchAll(/<div[^>]*role="progressbar"[^>]*>/g)].map((match) => match[0]);
    assert.equal(bars.length, 2, locale);
    assert.ok(bars[0].includes('aria-valuenow="40"') && bars[0].includes(`aria-label="${view.tallyWords}"`), bars[0]);
    assert.ok(bars[1].includes('aria-valuenow="60"') && bars[1].includes('aria-hidden="true"'), bars[1]);
    assertCleanPage(notice, locale);
  }
});

/* ------------------------------------------------------------------------ */
/* The connected wallet's steps                                             */
/* ------------------------------------------------------------------------ */

const seat = (address, owner, member) => ({ kind: 'seated', address, owner, member, testMoney: xlm(50) });

function takePart(locale, theSeat, theBoard = board()) {
  return draw(createElement(TakePart, { ...resting, locale, seat: theSeat, board: theBoard, membershipId: MEMBERSHIP_ID, treasuryId: TREASURY_ID }));
}

test('each wallet gets exactly the forms it may use: anyone pays in, a member proposes, the owner gives memberships', () => {
  for (const locale of BOTH) {
    const guest = takePart(locale, seat(GUEST, false, false));
    assert.deepEqual(stepsDrawn(guest), ['pay-in'], locale);
    assert.ok(says(guest, t('treasury.seatGuest', locale)), locale);
    assert.ok(says(guest, t('treasury.payInAction', locale)), locale);

    const member = takePart(locale, seat(MEMBER, false, true));
    assert.deepEqual(stepsDrawn(member), ['pay-in', 'propose'], locale);
    for (const key of ['treasury.seatMember', 'treasury.proposeTitle', 'treasury.proposeReceiver', 'treasury.proposeReason', 'treasury.proposeReasonHint', 'treasury.proposeAction']) {
      assert.ok(says(member, t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(!says(member, t('treasury.giveTitle', locale)), locale);

    // The owner is not a member until it gives itself a membership: it is told so, and offered one press to do it.
    const owner = takePart(locale, seat(OWNER, true, false));
    assert.deepEqual(stepsDrawn(owner), ['pay-in', 'give'], locale);
    for (const key of ['treasury.seatOwner', 'treasury.seatOwnerNotMember', 'treasury.giveTitle', 'treasury.giveTo', 'treasury.giveHint', 'treasury.giveAction', 'treasury.giveSelfAction']) {
      assert.ok(says(owner, t(key, locale)), `${locale} ${key}`);
    }

    const ownerAndMember = takePart(locale, seat(OWNER, true, true));
    assert.deepEqual(stepsDrawn(ownerAndMember), ['pay-in', 'propose', 'give'], locale);
    assert.ok(!says(ownerAndMember, t('treasury.giveSelfAction', locale)), locale);
    assert.deepEqual(seatWords(seat(OWNER, true, true), locale).filter((line) => !says(ownerAndMember, line)), [], locale);

    for (const html of [guest, member, owner, ownerAndMember]) {
      assert.ok(says(html, t('treasury.takePartTitle', locale)), locale);
      assertCleanPage(html, locale);
      // Every field has its own label.
      const fields = [...html.matchAll(/<input\b[^>]*\bid="([^"]+)"/g)].map((match) => match[1]);
      assert.ok(fields.length >= 1, locale);
      for (const id of fields) assert.ok(html.includes(`for="${id}"`), `${locale}: a field has no label`);
    }
  }
});

test('the give form is there while a membership is left, exactly: at the last one it is drawn, with none left a line says so', () => {
  for (const locale of BOTH) {
    const lastOne = takePart(locale, seat(OWNER, true, true), board({ members: 49 }));
    assert.ok(says(lastOne, t('treasury.giveAction', locale)), locale);
    assert.ok(!says(lastOne, t('treasury.allGiven', locale, { most: '50' })), locale);
    for (const members of [50, 51]) {
      const full = takePart(locale, seat(OWNER, true, false), board({ members }));
      assert.ok(says(full, t('treasury.allGiven', locale, { most: '50' })), `${locale} ${members}`);
      assert.ok(!says(full, t('treasury.giveAction', locale)), `${locale} ${members}`);
      assert.ok(!says(full, t('treasury.giveSelfAction', locale)), `${locale} ${members}`);
    }
  }
});

test('a wallet that cannot press anything gets no forms: nothing, a line while it is looked up, or the reason it could not be', () => {
  for (const locale of BOTH) {
    assert.equal(takePart(locale, { kind: 'none', hint: null }), '', locale);
    assert.equal(takePart(locale, { kind: 'none', hint: problemWords('not-funded', locale) }), '', locale);
    const reading = takePart(locale, { kind: 'reading', address: MEMBER });
    assert.ok(says(reading, t('treasury.seatReading', locale)), locale);
    assert.deepEqual(stepsDrawn(reading), [], locale);
    const problem = takePart(locale, { kind: 'problem', address: MEMBER, words: problemWords('busy', locale) });
    assert.ok(says(problem, problemWords('busy', locale)), locale);
    assert.deepEqual(stepsDrawn(problem), [], locale);
  }
});

function noticeSteps(locale, actions, wallet = MEMBER) {
  return draw(createElement(NoticeSteps, { ...resting, locale, actions, wallet, proposal: proposal(), treasuryId: TREASURY_ID }));
}

test('a proposal draws a button only where a press can succeed, and says in words why one is missing', () => {
  for (const locale of BOTH) {
    const approve = t('treasury.approveAction', locale);
    const payOut = t('treasury.payOutAction', locale);
    const buttons = (html) => (html.match(/<button\b/g) ?? []).length;

    assert.equal(noticeSteps(locale, { approve: 'none', payOut: 'none' }), '', locale);

    const offered = noticeSteps(locale, { approve: 'offer', payOut: 'none' });
    assert.ok(says(offered, approve) && !says(offered, payOut) && buttons(offered) === 1, locale);

    const done = noticeSteps(locale, { approve: 'done', payOut: 'none' });
    assert.ok(says(done, t('treasury.youApproved', locale)) && buttons(done) === 0, locale);

    const later = noticeSteps(locale, { approve: 'came-later', payOut: 'none' });
    assert.ok(says(later, t('treasury.cameLater', locale)) && buttons(later) === 0, locale);

    // A ready proposal still takes approvals, so both buttons can stand side by side.
    const both = noticeSteps(locale, { approve: 'offer', payOut: 'offer' });
    assert.ok(says(both, approve) && says(both, payOut) && buttons(both) === 2, locale);

    const approvedAndReady = noticeSteps(locale, { approve: 'done', payOut: 'offer' });
    assert.ok(says(approvedAndReady, t('treasury.youApproved', locale)) && says(approvedAndReady, payOut) && buttons(approvedAndReady) === 1, locale);

    const waits = noticeSteps(locale, { approve: 'done', payOut: 'waits-for-money' });
    assert.ok(says(waits, t('treasury.payOutWaits', locale)) && buttons(waits) === 0, locale);

    // With no wallet that can press, the wait is still said, and no button is drawn whatever was decided.
    const visitor = noticeSteps(locale, { approve: 'none', payOut: 'waits-for-money' }, null);
    assert.ok(says(visitor, t('treasury.payOutWaits', locale)) && buttons(visitor) === 0, locale);
    assert.equal(buttons(noticeSteps(locale, { approve: 'offer', payOut: 'offer' }, null)), 0, locale);

    for (const html of [offered, done, later, both, waits]) assertCleanPage(html, locale);
  }
});

/* ------------------------------------------------------------------------ */
/* What the page asks the network                                           */
/* ------------------------------------------------------------------------ */

const scProposal = (one) =>
  scRecord({
    id: scU32(one.id),
    proposer: scAddress(one.proposer),
    receiver: scAddress(one.receiver),
    amount: scI128(one.amount),
    reason: scText(one.reason),
    made_at: scU64(one.madeAt),
    closes_at: scU64(one.closesAt),
    power_ledger: scU32(one.powerLedger),
    total_power: scU128(one.totalPower),
    approved_power: scU128(one.approvedPower),
    paid: scBool(one.paid),
  });

const membershipSummary = scRecord({ owner: scAddress(OWNER), members: scU32(5), most_members: scU32(50) });
const treasurySummary = scRecord({
  membership: scAddress(MEMBERSHIP_ID),
  money_contract: scAddress(TEST_MONEY_CONTRACT),
  open_days: scU32(7),
  balance: scI128(xlm(120)),
  proposals: scU32(4),
});

/** Four proposals, newest first: one open, one ready, one paid, one whose days are over. */
const FOUR = [
  proposal({ id: 4 }),
  proposal({ id: 3, approvedPower: BigInt(3) }),
  proposal({ id: 2, approvedPower: BigInt(4), paid: true }),
  proposal({ id: 1, madeAt: NOW - 8 * DAY, closesAt: NOW - DAY }),
];

test('as a published page loads it asks three things, each of the right contract, and shows what they answer', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, {
      summary: (call) => simulationSuccess(call.contract === MEMBERSHIP_ID ? membershipSummary : treasurySummary),
      latest: scList(FOUR.map(scProposal)),
    });
    const readings = await readBoard(MEMBERSHIP_ID, TREASURY_ID, 0, ENDPOINTS);
    assert.deepEqual(asked.map((call) => `${call.contract === MEMBERSHIP_ID ? 'membership' : 'treasury'}.${call.name}`).sort(), [
      'membership.summary',
      'treasury.latest',
      'treasury.summary',
    ]);
    assert.ok(asked.every((call) => call.signatures === 0), 'a read is never signed');
    const shown = boardView(true, readings, NOW);
    assert.equal(shown.kind, 'shown');
    assert.equal(shown.owner, OWNER);
    assert.equal(shown.balance, xlm(120));
    assert.deepEqual(shown.proposals, FOUR);
    // Proposal 1 is shown, so nothing is older, and nothing more is asked.
    assert.deepEqual([shown.olderLeft, shown.olderShown, shown.olderProblem], [0, 0, null]);
  });
});

/** Proposals `from` down to `to`, newest first, as the contract answers a list. */
const numbered = (from, to) => Array.from({ length: from - to + 1 }, (_, at) => proposal({ id: from - at }));

test('older proposals are one more read each time the person asked, before the oldest one read so far, and never past the first', async () => {
  /** A treasury with 23 proposals: the newest ten, and those before any number, ten at a time. */
  const answers = (asked) => ({
    summary: (call) => simulationSuccess(call.contract === MEMBERSHIP_ID ? membershipSummary : treasurySummary),
    latest: scList(numbered(23, 14).map(scProposal)),
    before: (call) => {
      const before = Number(call.args[0].u32());
      asked.push(before);
      return simulationSuccess(scList(numbered(before - 1, Math.max(1, before - 10)).map(scProposal)));
    },
  });
  const ids = (shown) => shown.proposals.map((one) => one.id);
  for (const [olderAsked, reads, first, last, left] of [
    [0, [], 23, 14, 13],
    [1, [14], 23, 4, 3],
    [2, [14, 4], 23, 1, 0],
    // Asked once more than there is: the first proposal was reached, so no fourth read is made.
    [3, [14, 4], 23, 1, 0],
  ]) {
    await withNetwork(async (network) => {
      const before = [];
      const asked = answerReads(network, answers(before));
      const shown = boardView(true, await readBoard(MEMBERSHIP_ID, TREASURY_ID, olderAsked, ENDPOINTS), NOW);
      assert.deepEqual(before, reads, `asked ${olderAsked}`);
      assert.equal(asked.length, 3 + reads.length, `asked ${olderAsked}`);
      assert.deepEqual([ids(shown)[0], ids(shown).at(-1), shown.olderLeft, shown.olderShown], [first, last, left, reads.length], `asked ${olderAsked}`);
      assert.deepEqual(ids(shown), numbered(first, last).map((one) => one.id), 'no proposal twice, none left out');
    });
  }
  // An older read that fails keeps what was read before it, and nothing further back is asked.
  await withNetwork(async (network) => {
    const before = [];
    const asked = answerReads(network, {
      ...answers(before),
      before: (call) => {
        before.push(Number(call.args[0].u32()));
        return simulationSuccess(scU32(1));
      },
    });
    const shown = boardView(true, await readBoard(MEMBERSHIP_ID, TREASURY_ID, 2, ENDPOINTS), NOW);
    assert.deepEqual(before, [14]);
    assert.equal(asked.length, 4);
    assert.deepEqual([ids(shown).length, shown.olderLeft, shown.olderShown, shown.olderProblem], [10, 13, 0, 'unexpected-answer']);
  });
});

test('for a connected wallet the page asks whether it is a member, and its standing only on proposals still open', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, {
      is_member: xdrBool(true),
      standing: (call) => simulationSuccess(scRecord({ power: scU128(1), approved: scBool(Number(call.args[0].u32()) === 3) })),
    });
    const place = await readWalletPlace(MEMBERSHIP_ID, TREASURY_ID, MEMBER, board({ proposals: FOUR }), ENDPOINTS);
    assert.deepEqual(place.member, { ok: true, member: true });
    // Proposal 4 is open and 3 is ready; 2 is paid and 1 has ended, so nothing is asked about them.
    assert.deepEqual(Object.keys(place.standings).sort(), ['3', '4']);
    assert.deepEqual(place.standings[4], { ok: true, power: BigInt(1), approved: false });
    assert.deepEqual(place.standings[3], { ok: true, power: BigInt(1), approved: true });
    assert.deepEqual(asked.map((call) => `${call.contract === MEMBERSHIP_ID ? 'membership' : 'treasury'}.${call.name}`).sort(), [
      'membership.is_member',
      'treasury.standing',
      'treasury.standing',
    ]);
  });
});

test('with no proposal open, a connected wallet costs one read', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, { is_member: xdrBool(false) });
    const place = await readWalletPlace(MEMBERSHIP_ID, TREASURY_ID, GUEST, board({ proposals: [FOUR[2], FOUR[3]] }), ENDPOINTS);
    assert.deepEqual(place, { member: { ok: true, member: false }, standings: {} });
    assert.equal(asked.length, 1);
  });
});

/** A plain yes or no, as a contract answers it. */
function xdrBool(value) {
  return scBool(value);
}
