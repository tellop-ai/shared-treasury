/**
 * The app's calls to its treasury contract (`lib/stellar/treasury.ts`),
 * against the stand-in RPC service of `tests/fixtures/stellar/fake-network.mjs`.
 *
 * Held here: the treasury's summary, its newest proposals, one proposal and
 * one wallet's standing are each one read-only read, and every answer's shape
 * is checked, each limit exactly on it and one past it; where a proposal
 * stands follows the contract's own rules, on each boundary and on both sides
 * of it; each change is the contract's call with exactly its values, prepared
 * for the wallet that signs; a value the contract would refuse for its shape is
 * refused before the network is asked; the contract's refusals 911 to 921 come
 * back with their number; and an approval in another member's name is
 * `needs-another-signature` before anything is signed.
 *
 * Nothing reaches the network, and nothing is written to the console.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { READ_ONLY_SOURCE } from '../lib/stellar/fundraiser.ts';
import { MAX_STROOPS } from '../lib/stellar/network.ts';
import {
  MOST_LISTED,
  MOST_REASON_BYTES,
  TREASURY_REFUSALS,
  approveProposal,
  payIn,
  payOut,
  powerNeeded,
  prepareApprove,
  preparePayIn,
  preparePayOut,
  preparePropose,
  proposalStage,
  proposePayment,
  readLatestProposals,
  readProposal,
  readProposalsBefore,
  readStanding,
  readTreasury,
  reasonFits,
  reasonProblemOf,
} from '../lib/stellar/treasury.ts';
import {
  CONTRACT_ID,
  ENDPOINTS,
  FRIEND,
  WALLET,
  invocationOf,
  readBack,
  scAddress,
  scBool,
  scI128,
  scU64,
  simulationError,
  simulationSuccess,
  testAccount,
} from './fixtures/stellar/fake-network.mjs';
import {
  addressSignatureEntry,
  answerPrepare,
  answerReads,
  refusalsInSource,
  scList,
  scRecord,
  scText,
  scU128,
  scU32,
  withNetwork,
  xdrOf,
} from './fixtures/shared-treasury/contract-answers.mjs';

const MEMBER = WALLET.publicKey();
const OTHER_MEMBER = FRIEND.publicKey();
const RECEIVER = testAccount(4).publicKey();
const MEMBERSHIP_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const MONEY_ID = StrKey.encodeContract(Buffer.alloc(32, 5));

/** One whole test XLM in its smallest unit. */
const XLM = BigInt(10_000_000);
/** A clock time in 2026, in seconds, and one day. */
const MADE_AT = 1_790_000_000;
const DAY = 86_400;

/* ------------------------------------------------------------------------ */
/* The contract's answers, as the network gives them                        */
/* ------------------------------------------------------------------------ */

function summaryAnswer(overrides = {}) {
  return scRecord({
    membership: scAddress(MEMBERSHIP_ID),
    money_contract: scAddress(MONEY_ID),
    open_days: scU32(7),
    balance: scI128(BigInt(125) * XLM),
    proposals: scU32(4),
    ...overrides,
  });
}

function proposalAnswer(overrides = {}) {
  return scRecord({
    id: scU32(4),
    proposer: scAddress(MEMBER),
    receiver: scAddress(RECEIVER),
    amount: scI128(BigInt(12) * XLM + BigInt(1)),
    reason: scText('Paint for the meeting room'),
    made_at: scU64(MADE_AT),
    closes_at: scU64(MADE_AT + 7 * DAY),
    power_ledger: scU32(1_234_000),
    total_power: scU128(3),
    approved_power: scU128(1),
    paid: scBool(false),
    ...overrides,
  });
}

/** The proposal that {@link proposalAnswer} reads as. */
const PROPOSAL = Object.freeze({
  id: 4,
  proposer: MEMBER,
  receiver: RECEIVER,
  amount: BigInt(12) * XLM + BigInt(1),
  reason: 'Paint for the meeting room',
  madeAt: MADE_AT,
  closesAt: MADE_AT + 7 * DAY,
  powerLedger: 1_234_000,
  totalPower: BigInt(3),
  approvedPower: BigInt(1),
  paid: false,
});

const UNEXPECTED = { ok: false, reason: 'unexpected-answer' };

/* ------------------------------------------------------------------------ */
/* Reading the treasury                                                     */
/* ------------------------------------------------------------------------ */

test('the treasury’s summary is one read-only read, with its test XLM counted in the smallest unit', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, { summary: summaryAnswer() });
    assert.deepEqual(await readTreasury(CONTRACT_ID, ENDPOINTS), {
      ok: true,
      membership: MEMBERSHIP_ID,
      moneyContract: MONEY_ID,
      openDays: 7,
      balance: BigInt(1_250_000_000),
      proposals: 4,
    });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].name, 'summary');
    assert.equal(asked[0].contract, CONTRACT_ID);
    assert.equal(asked[0].source, READ_ONLY_SOURCE, 'a read is never sent from a person’s wallet');
    assert.equal(asked[0].signatures, 0);
    assert.deepEqual(asked[0].args, []);
    assert.equal(network.requests.length, 1);
  });
});

test('the summary’s shape is checked, each limit exactly on it and one past it', async () => {
  const accepted = [
    [{ balance: scI128(0) }, 'balance', BigInt(0)],
    [{ balance: scI128(1) }, 'balance', BigInt(1)],
    [{ proposals: scU32(0) }, 'proposals', 0],
    [{ open_days: scU32(1) }, 'openDays', 1],
    [{ open_days: scU32(30) }, 'openDays', 30],
  ];
  for (const [override, field, value] of accepted) {
    await withNetwork(async (network) => {
      answerReads(network, { summary: summaryAnswer(override) });
      const summary = await readTreasury(CONTRACT_ID, ENDPOINTS);
      assert.equal(summary.ok, true, JSON.stringify(Object.keys(override)));
      assert.equal(summary[field], value);
    });
  }
  const refused = [
    summaryAnswer({ balance: scI128(-1) }),
    // A `u32` comes back as a number, not a `bigint`: not the contract this app expects.
    summaryAnswer({ balance: scU32(5) }),
    summaryAnswer({ open_days: scU32(0) }),
    summaryAnswer({ proposals: scI128(4) }),
    // A wallet where a contract's address belongs.
    summaryAnswer({ membership: scAddress(MEMBER) }),
    summaryAnswer({ money_contract: scText('test money') }),
    scRecord({ balance: scI128(1) }),
    xdr.ScVal.scvVoid(),
  ];
  for (const answer of refused) {
    await withNetwork(async (network) => {
      answerReads(network, { summary: answer });
      assert.deepEqual(await readTreasury(CONTRACT_ID, ENDPOINTS), UNEXPECTED);
    });
  }
});

test('a treasury that no longer answers is named as such, and so is a network that cannot be reached', async () => {
  await withNetwork(async (network) => {
    network.rpc('simulateTransaction', () => simulationError('Error(Storage, MissingValue)'));
    assert.deepEqual(await readTreasury(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'contract-not-found' });
    assert.deepEqual(await readLatestProposals(CONTRACT_ID, 10, ENDPOINTS), { ok: false, reason: 'contract-not-found' });
  });
  await withNetwork(async (network) => {
    network.rpc('simulateTransaction', () => Promise.reject(new TypeError('fetch failed')));
    assert.deepEqual(await readTreasury(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'unreachable' });
  });
});

/* ------------------------------------------------------------------------ */
/* Reading proposals                                                        */
/* ------------------------------------------------------------------------ */

test('the newest proposals are one read of latest(count), each read as a proposal', async () => {
  await withNetwork(async (network) => {
    const older = { id: scU32(3), paid: scBool(true), approved_power: scU128(2) };
    const asked = answerReads(network, { latest: scList([proposalAnswer(), proposalAnswer(older)]) });
    const reading = await readLatestProposals(CONTRACT_ID, MOST_LISTED, ENDPOINTS);
    assert.deepEqual(reading, {
      ok: true,
      proposals: [PROPOSAL, { ...PROPOSAL, id: 3, paid: true, approvedPower: BigInt(2) }],
    });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].name, 'latest');
    assert.equal(asked[0].source, READ_ONLY_SOURCE);
    assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(10)]));
  });
  await withNetwork(async (network) => {
    // A treasury with no proposal yet answers an empty list: an ordinary state.
    answerReads(network, { latest: scList([]) });
    assert.deepEqual(await readLatestProposals(CONTRACT_ID, MOST_LISTED, ENDPOINTS), { ok: true, proposals: [] });
  });
});

test('at most ten proposals are asked for, and never more are taken than were asked for', async () => {
  assert.equal(MOST_LISTED, 10);
  for (const count of [0, 9, 10]) {
    await withNetwork(async (network) => {
      const asked = answerReads(network, { latest: scList([]) });
      assert.equal((await readLatestProposals(CONTRACT_ID, count, ENDPOINTS)).ok, true, String(count));
      assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(count)]));
    });
  }
  await withNetwork(async (network) => {
    for (const count of [11, -1, 1.5, '3']) {
      assert.deepEqual(await readLatestProposals(CONTRACT_ID, count, ENDPOINTS), { ok: false, reason: 'invalid-value' });
    }
    assert.equal(network.requests.length, 0, 'a count the contract would not keep to is refused before the network is asked');
  });
  await withNetwork(async (network) => {
    // Two proposals answered where one was asked for: not the contract this app expects.
    answerReads(network, { latest: scList([proposalAnswer(), proposalAnswer({ id: scU32(3) })]) });
    assert.deepEqual(await readLatestProposals(CONTRACT_ID, 1, ENDPOINTS), UNEXPECTED);
  });
  await withNetwork(async (network) => {
    answerReads(network, { latest: proposalAnswer() });
    assert.deepEqual(await readLatestProposals(CONTRACT_ID, 1, ENDPOINTS), UNEXPECTED);
  });
});

test('a reason that is not text never hides its proposal, or the proposals beside it', async () => {
  // What a member could store with a call made outside the page, on a treasury whose contract takes any bytes.
  const stored = [
    // 160 bytes that are no letters: each reads as a sign for "not a letter", three bytes when counted again.
    [Buffer.alloc(160, 0xff), ''],
    [Buffer.alloc(160, 0x80), ''],
    [Buffer.alloc(1, 0xff), ''],
    // The mark some programs put at the start of a text, alone: read as nothing at all.
    [Buffer.from([0xef, 0xbb, 0xbf]), ''],
    // Line breaks, a tab and an empty byte: one line of words is left.
    [Buffer.from('a\nb\0c\td'), 'a b c d'],
    [Buffer.from('  Paint \r\n for the hall  '), 'Paint for the hall'],
    // Marks that cannot be seen, among them the one that turns the reading direction around.
    [Buffer.from('Paint\u202E\u200B for the hall'), 'Paint for the hall'],
    // Letters cut in half around real words.
    [Buffer.concat([Buffer.from([0xc5]), Buffer.from('Çay ve şeker'), Buffer.from([0xc5])]), 'Çay ve şeker'],
  ];
  for (const [bytes, shown] of stored) {
    const odd = proposalAnswer({ id: scU32(3), reason: scText(bytes) });
    await withNetwork(async (network) => {
      answerReads(network, { latest: scList([proposalAnswer(), odd, proposalAnswer({ id: scU32(2) })]), proposal: odd });
      const list = await readLatestProposals(CONTRACT_ID, MOST_LISTED, ENDPOINTS);
      assert.equal(list.ok, true, `${bytes.toString('hex').slice(0, 16)}: ${list.ok ? '' : list.reason}`);
      assert.deepEqual(list.proposals.map((proposal) => [proposal.id, proposal.reason]), [[4, PROPOSAL.reason], [3, shown], [2, PROPOSAL.reason]]);
      // Everything else about the proposal is read as it stands: it can still be approved and paid by its number.
      assert.deepEqual(list.proposals[1], { ...PROPOSAL, id: 3, reason: shown });
      assert.deepEqual(await readProposal(CONTRACT_ID, 3, ENDPOINTS), { ok: true, proposal: { ...PROPOSAL, id: 3, reason: shown } });
    });
  }
});

test('the proposals before a number are one read of before(id, count), newest first, so a page goes back ten at a time', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, { before: scList([proposalAnswer({ id: scU32(3) }), proposalAnswer({ id: scU32(2), paid: scBool(true) })]) });
    assert.deepEqual(await readProposalsBefore(CONTRACT_ID, 4, MOST_LISTED, ENDPOINTS), {
      ok: true,
      proposals: [{ ...PROPOSAL, id: 3 }, { ...PROPOSAL, id: 2, paid: true }],
    });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].name, 'before');
    assert.equal(asked[0].source, READ_ONLY_SOURCE);
    assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(4), scU32(10)]));
  });
  await withNetwork(async (network) => {
    // Nothing is before the first proposal: an empty list, an ordinary answer.
    const asked = answerReads(network, { before: scList([]) });
    assert.deepEqual(await readProposalsBefore(CONTRACT_ID, 1, undefined, ENDPOINTS), { ok: true, proposals: [] });
    assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(1), scU32(10)]));
  });
  await withNetwork(async (network) => {
    for (const [id, count] of [[0, 10], [1.5, 10], [4_294_967_296, 10], ['4', 10], [4, 11], [4, -1]]) {
      assert.deepEqual(await readProposalsBefore(CONTRACT_ID, id, count, ENDPOINTS), { ok: false, reason: 'invalid-value' }, `${id} ${count}`);
    }
    assert.equal(network.requests.length, 0, 'a number or a count the contract would not keep to is refused before the network is asked');
  });
  await withNetwork(async (network) => {
    answerReads(network, { before: () => simulationError('HostError: Error(Storage, MissingValue)\ncontract instance missing') });
    assert.equal((await readProposalsBefore(CONTRACT_ID, 4, 10, ENDPOINTS)).ok, false);
  });
});

test('a list of proposals is in order, each number once and below the number asked for, exactly', async () => {
  const ids = (...numbers) => scList(numbers.map((id) => proposalAnswer({ id: scU32(id) })));
  // Before proposal 4: 3 is the highest number that can be answered, and 4 itself is not before 4.
  for (const [answer, ok] of [[ids(3, 2, 1), true], [ids(3), true], [ids(4, 3), false], [ids(5), false], [ids(2, 3), false], [ids(3, 3), false]]) {
    await withNetwork(async (network) => {
      answerReads(network, { before: answer });
      const reading = await readProposalsBefore(CONTRACT_ID, 4, 10, ENDPOINTS);
      assert.deepEqual(ok ? reading.ok : reading, ok ? true : UNEXPECTED);
    });
  }
  // The newest proposals keep the same order, from any number down.
  for (const [answer, ok] of [[ids(4_294_967_295, 7, 1), true], [ids(7, 7), false], [ids(6, 7), false]]) {
    await withNetwork(async (network) => {
      answerReads(network, { latest: answer });
      const reading = await readLatestProposals(CONTRACT_ID, 10, ENDPOINTS);
      assert.deepEqual(ok ? reading.ok : reading, ok ? true : UNEXPECTED);
    });
  }
});

test('one proposal is one read of proposal(id), and its number must be the one asked for', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, { proposal: proposalAnswer() });
    assert.deepEqual(await readProposal(CONTRACT_ID, 4, ENDPOINTS), { ok: true, proposal: PROPOSAL });
    assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(4)]));
  });
  await withNetwork(async (network) => {
    answerReads(network, { proposal: proposalAnswer() });
    assert.deepEqual(await readProposal(CONTRACT_ID, 5, ENDPOINTS), UNEXPECTED);
  });
  await withNetwork(async (network) => {
    // The contract's own refusal for a number no proposal has.
    answerReads(network, { proposal: () => simulationError('Error(Contract, #915)') });
    assert.deepEqual(await readProposal(CONTRACT_ID, 99, ENDPOINTS), { ok: false, reason: 'call-refused', code: 915 });
  });
  await withNetwork(async (network) => {
    // The first proposal is number 1; the contract's numbers end at 4294967295.
    for (const id of [0, -1, 1.5, 4_294_967_296, '4']) {
      assert.deepEqual(await readProposal(CONTRACT_ID, id, ENDPOINTS), { ok: false, reason: 'invalid-value' });
    }
    assert.equal(network.requests.length, 0);
  });
});

test('a proposal’s shape is checked, each limit exactly on it and one past it', async () => {
  const accepted = [
    [{ id: scU32(1) }, 1, 'id', 1],
    [{ amount: scI128(1) }, 4, 'amount', BigInt(1)],
    [{ reason: scText('x') }, 4, 'reason', 'x'],
    [{ reason: scText('x'.repeat(160)) }, 4, 'reason', 'x'.repeat(160)],
    [{ reason: scText('ş'.repeat(80)) }, 4, 'reason', 'ş'.repeat(80)],
    // A reason is read with care, whatever a treasury stores: an empty one, and one longer than this app's
    // contract takes, still read, and no more than 160 characters of it are kept.
    [{ reason: scText('') }, 4, 'reason', ''],
    [{ reason: scText('x'.repeat(161)) }, 4, 'reason', 'x'.repeat(160)],
    [{ reason: scText('ş'.repeat(81)) }, 4, 'reason', 'ş'.repeat(81)],
    [{ closes_at: scU64(MADE_AT + 1) }, 4, 'closesAt', MADE_AT + 1],
    [{ approved_power: scU128(0) }, 4, 'approvedPower', BigInt(0)],
    [{ approved_power: scU128(3) }, 4, 'approvedPower', BigInt(3)],
    [{ paid: scBool(true) }, 4, 'paid', true],
    // A payment to a contract is a shape the contract allows.
    [{ receiver: scAddress(MONEY_ID) }, 4, 'receiver', MONEY_ID],
  ];
  for (const [override, id, field, value] of accepted) {
    await withNetwork(async (network) => {
      answerReads(network, { proposal: proposalAnswer(override) });
      const reading = await readProposal(CONTRACT_ID, id, ENDPOINTS);
      assert.equal(reading.ok, true, JSON.stringify(Object.keys(override)));
      assert.equal(reading.proposal[field], value);
    });
  }
  const refused = [
    { id: scU32(0) },
    { amount: scI128(0) },
    { amount: scI128(-1) },
    { amount: scU32(5) },
    // A reason that is no text at all is not a proposal of this app's contract.
    { reason: scU32(1) },
    // A proposal that closes at the moment it was made, or before it.
    { closes_at: scU64(MADE_AT) },
    { closes_at: scU64(MADE_AT - 1) },
    { made_at: scU32(5) },
    // More approved than there is voting power.
    { approved_power: scU128(4) },
    { total_power: scU32(3) },
    { power_ledger: scI128(7) },
    { paid: scU32(1) },
    { proposer: scText('ada') },
    { receiver: xdr.ScVal.scvVoid() },
  ];
  for (const override of refused) {
    await withNetwork(async (network) => {
      answerReads(network, { proposal: proposalAnswer(override), latest: scList([proposalAnswer(), proposalAnswer(override)]) });
      const id = override.id === undefined ? 4 : 0;
      if (id !== 0) assert.deepEqual(await readProposal(CONTRACT_ID, id, ENDPOINTS), UNEXPECTED, JSON.stringify(Object.keys(override)));
      // One proposal of a wrong shape refuses the whole list: no half-read list is shown.
      assert.deepEqual(await readLatestProposals(CONTRACT_ID, 10, ENDPOINTS), UNEXPECTED, JSON.stringify(Object.keys(override)));
    });
  }
});

test('a wallet’s standing in a proposal is one read of standing(id, member)', async () => {
  for (const [power, approved] of [
    [0, false],
    [1, false],
    [1, true],
    [5, true],
  ]) {
    await withNetwork(async (network) => {
      const asked = answerReads(network, { standing: scRecord({ power: scU128(power), approved: scBool(approved) }) });
      assert.deepEqual(await readStanding(CONTRACT_ID, 4, OTHER_MEMBER, ENDPOINTS), { ok: true, power: BigInt(power), approved });
      assert.equal(asked.length, 1);
      assert.equal(asked[0].source, READ_ONLY_SOURCE);
      assert.deepEqual(xdrOf(asked[0].args), xdrOf([scU32(4), scAddress(OTHER_MEMBER)]));
    });
  }
  for (const answer of [
    scRecord({ power: scU32(1), approved: scBool(true) }),
    scRecord({ power: scU128(1), approved: scU32(1) }),
    scRecord({ power: scU128(1) }),
    scBool(true),
  ]) {
    await withNetwork(async (network) => {
      answerReads(network, { standing: answer });
      assert.deepEqual(await readStanding(CONTRACT_ID, 4, OTHER_MEMBER, ENDPOINTS), UNEXPECTED);
    });
  }
  await withNetwork(async (network) => {
    assert.deepEqual(await readStanding(CONTRACT_ID, 4, CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'invalid-address' });
    assert.deepEqual(await readStanding(CONTRACT_ID, 0, OTHER_MEMBER, ENDPOINTS), { ok: false, reason: 'invalid-value' });
    assert.equal(network.requests.length, 0);
  });
});

/* ------------------------------------------------------------------------ */
/* The contract's own rules, for a page to show                             */
/* ------------------------------------------------------------------------ */

test('more than half of the voting power is needed: three of four, and three of five', () => {
  for (const [total, needed] of [
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
    [10, 6],
    [50, 26],
  ]) {
    assert.equal(powerNeeded({ totalPower: BigInt(total) }), BigInt(needed), `of ${total}`);
  }
});

test('a proposal is open, then ready once more than half approved, and paid or ended at the end', () => {
  const closesAt = MADE_AT + 7 * DAY;
  const proposal = (approved, total, paid = false) => ({ paid, closesAt, approvedPower: BigInt(approved), totalPower: BigInt(total) });
  // Exactly half is still open; one more vote makes it ready.
  assert.equal(proposalStage(proposal(0, 4), MADE_AT), 'open');
  assert.equal(proposalStage(proposal(2, 4), MADE_AT), 'open');
  assert.equal(proposalStage(proposal(3, 4), MADE_AT), 'ready');
  assert.equal(proposalStage(proposal(2, 5), MADE_AT), 'open');
  assert.equal(proposalStage(proposal(3, 5), MADE_AT), 'ready');
  assert.equal(proposalStage(proposal(1, 1), MADE_AT), 'ready');
  // One second before the end it still counts; exactly at the end, and after it, it ended unused.
  assert.equal(proposalStage(proposal(3, 4), closesAt - 1), 'ready');
  assert.equal(proposalStage(proposal(3, 4), closesAt), 'ended');
  assert.equal(proposalStage(proposal(3, 4), closesAt + 1), 'ended');
  assert.equal(proposalStage(proposal(0, 4), closesAt - 1), 'open');
  assert.equal(proposalStage(proposal(0, 4), closesAt), 'ended');
  // A paid proposal stays paid, long after its days are over.
  assert.equal(proposalStage(proposal(3, 4, true), MADE_AT), 'paid');
  assert.equal(proposalStage(proposal(3, 4, true), closesAt + 30 * DAY), 'paid');
});

test('a reason is one to one hundred and sixty bytes, and some letters take two', () => {
  assert.equal(MOST_REASON_BYTES, 160);
  assert.equal(reasonFits(''), false);
  assert.equal(reasonFits('x'), true);
  assert.equal(reasonFits('x'.repeat(159)), true);
  assert.equal(reasonFits('x'.repeat(160)), true);
  assert.equal(reasonFits('x'.repeat(161)), false);
  assert.equal(reasonFits('ş'.repeat(80)), true);
  assert.equal(reasonFits('ş'.repeat(81)), false);
  assert.equal(reasonFits('Toplantı odası için boya'), true);
  for (const other of [undefined, null, 7, ['x']]) assert.equal(reasonFits(other), false);
  assert.equal(reasonProblemOf(''), 'empty');
  assert.equal(reasonProblemOf('x'.repeat(161)), 'too-long');
  assert.equal(reasonProblemOf('x'), null);
});

test('a reason is plain words on one line: no line break, tab or other control character, as the contract has it', () => {
  // The edges of the control characters, the same ones the contract's own test holds.
  const edges = [
    ['\u001f', false],
    ['\u0020', true],
    ['\u007e', true],
    ['\u007f', false],
    ['\u0080', false],
    ['\u009f', false],
    ['\u00a0', true],
  ];
  for (const [character, fits] of edges) {
    const reason = `a${character}b`;
    assert.equal(reasonFits(reason), fits, `U+${character.codePointAt(0).toString(16)}`);
    assert.equal(reasonProblemOf(reason), fits ? null : 'not-plain');
  }
  for (const reason of ['a\nb', 'a\tb', 'a\0b', 'a\r\nb']) assert.equal(reasonProblemOf(reason), 'not-plain', JSON.stringify(reason));
  // Too long is said before not plain, as the contract checks the length first.
  assert.equal(reasonProblemOf(`${'x'.repeat(160)}\n`), 'too-long');
  assert.equal(reasonProblemOf('Çay ve şeker, üç kişi için: 12,5'), null);
});

/* ------------------------------------------------------------------------ */
/* Changes                                                                  */
/* ------------------------------------------------------------------------ */

/** The call a prepared change carries, and the wallet it is sent from. */
function callOf(prepared) {
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const change = readBack(prepared.xdr);
  assert.equal(change.signatures.length, 0, 'nothing is signed here');
  return { source: change.source, ...invocationOf(change) };
}

test('each change is the contract’s own call with exactly its values, prepared for the wallet that signs', async () => {
  const amount = BigInt(12) * XLM + BigInt(1);
  const reason = 'Toplantı odası için boya';
  const changes = [
    ['pay_in', () => preparePayIn(CONTRACT_ID, MEMBER, amount, ENDPOINTS), [scAddress(MEMBER), scI128(amount)]],
    [
      'propose',
      () => preparePropose(CONTRACT_ID, MEMBER, RECEIVER, amount, reason, ENDPOINTS),
      [scAddress(MEMBER), scAddress(RECEIVER), scI128(amount), nativeToScVal(reason, { type: 'string' })],
    ],
    ['approve', () => prepareApprove(CONTRACT_ID, MEMBER, 4, ENDPOINTS), [scAddress(MEMBER), scU32(4)]],
    ['pay_out', () => preparePayOut(CONTRACT_ID, MEMBER, 4, ENDPOINTS), [scU32(4)]],
  ];
  for (const [name, prepare, values] of changes) {
    await withNetwork(async (network) => {
      const simulated = answerPrepare(network);
      const call = callOf(await prepare());
      assert.equal(simulated[0].source, MEMBER);
      assert.equal(call.source, MEMBER, `${name}: the connected wallet sends it and pays the small fee`);
      assert.equal(call.contract, CONTRACT_ID);
      assert.equal(call.name, name);
      assert.deepEqual(xdrOf(call.args), xdrOf(values), name);
    });
  }
});

test('a pay-out asks nobody to sign for anything: the wallet only sends it', async () => {
  await withNetwork(async (network) => {
    // The contract asks no signature for a pay-out, so the simulation names none.
    answerPrepare(network, { signatureEntries: () => [] });
    assert.equal(callOf(await preparePayOut(CONTRACT_ID, MEMBER, 4, ENDPOINTS)).name, 'pay_out');
  });
});

test('an amount is one unit to the network’s largest, and anything else is refused before the network is asked', async () => {
  for (const amount of [BigInt(1), MAX_STROOPS]) {
    await withNetwork(async (network) => {
      answerPrepare(network);
      assert.deepEqual(xdrOf(callOf(await preparePayIn(CONTRACT_ID, MEMBER, amount, ENDPOINTS)).args), xdrOf([scAddress(MEMBER), scI128(amount)]));
    });
    await withNetwork(async (network) => {
      answerPrepare(network);
      assert.equal(callOf(await preparePropose(CONTRACT_ID, MEMBER, RECEIVER, amount, 'x', ENDPOINTS)).name, 'propose');
    });
  }
  await withNetwork(async (network) => {
    for (const amount of [BigInt(0), BigInt(-1), MAX_STROOPS + BigInt(1), 5, '5']) {
      assert.deepEqual(await preparePayIn(CONTRACT_ID, MEMBER, amount, ENDPOINTS), { ok: false, reason: 'invalid-amount' });
      assert.deepEqual(await preparePropose(CONTRACT_ID, MEMBER, RECEIVER, amount, 'x', ENDPOINTS), { ok: false, reason: 'invalid-amount' });
    }
    assert.equal(network.requests.length, 0);
  });
});

test('a receiver that is no wallet, a reason that does not fit and a number no proposal can have are refused first', async () => {
  await withNetwork(async (network) => {
    for (const receiver of [CONTRACT_ID, '', 'ada', `${RECEIVER.slice(0, -1)}A`]) {
      assert.deepEqual(await preparePropose(CONTRACT_ID, MEMBER, receiver, XLM, 'x', ENDPOINTS), { ok: false, reason: 'invalid-address' });
    }
    for (const reason of ['', 'x'.repeat(161), 'ş'.repeat(81), 'two\nlines', 'a\tb']) {
      assert.deepEqual(await preparePropose(CONTRACT_ID, MEMBER, RECEIVER, XLM, reason, ENDPOINTS), { ok: false, reason: 'invalid-value' }, JSON.stringify(reason));
    }
    for (const id of [0, 1.5, 4_294_967_296]) {
      assert.deepEqual(await prepareApprove(CONTRACT_ID, MEMBER, id, ENDPOINTS), { ok: false, reason: 'invalid-value' });
      assert.deepEqual(await preparePayOut(CONTRACT_ID, MEMBER, id, ENDPOINTS), { ok: false, reason: 'invalid-value' });
    }
    assert.equal(network.requests.length, 0);
  });
  await withNetwork(async (network) => {
    // The longest reason the contract takes goes through.
    answerPrepare(network);
    assert.equal(callOf(await preparePropose(CONTRACT_ID, MEMBER, RECEIVER, XLM, 'x'.repeat(160), ENDPOINTS)).name, 'propose');
  });
});

test('the contract’s refusals come back with their number, before anything is signed', async () => {
  const prepares = {
    pay_in: () => preparePayIn(CONTRACT_ID, MEMBER, XLM, ENDPOINTS),
    propose: () => preparePropose(CONTRACT_ID, MEMBER, RECEIVER, XLM, 'x', ENDPOINTS),
    approve: () => prepareApprove(CONTRACT_ID, MEMBER, 4, ENDPOINTS),
    pay_out: () => preparePayOut(CONTRACT_ID, MEMBER, 4, ENDPOINTS),
  };
  const refusals = [
    ['pay_in', [911, 912]],
    ['propose', [911, 913, 914, 922]],
    ['approve', [915, 916, 917, 918, 919]],
    ['pay_out', [915, 916, 917, 920, 921]],
  ];
  for (const [name, codes] of refusals) {
    for (const code of codes) {
      await withNetwork(async (network) => {
        answerPrepare(network, { simulate: () => simulationError(`Error(Contract, #${code})`) });
        assert.deepEqual(await prepares[name](), { ok: false, reason: 'call-refused', code }, `${name} ${code}`);
        assert.ok(!network.requests.some((request) => request.json.method === 'sendTransaction'), 'nothing was sent');
      });
    }
  }
  // Every number above has a name in the call file, and no other number does.
  const met = new Set(refusals.flatMap(([, codes]) => codes));
  assert.deepEqual([...met].sort(), Object.values(TREASURY_REFUSALS).sort());
});

test('the refusal numbers are the contract’s own', () => {
  const inContract = refusalsInSource(readFileSync(new URL('../contracts/treasury/src/lib.rs', import.meta.url), 'utf8'));
  // 910 is refused when the contract is published, so no call from a page meets it.
  assert.equal(inContract.OpenDaysOutOfRange, 910);
  delete inContract.OpenDaysOutOfRange;
  const named = Object.fromEntries(Object.entries(TREASURY_REFUSALS).map(([name, code]) => [name[0].toUpperCase() + name.slice(1), code]));
  assert.deepEqual(named, inContract);
});

test('an approval in another member’s name is needs-another-signature, and the wallet is never asked', async () => {
  // The contract asks the approving member to sign: from another wallet, that is another wallet's signature.
  const otherMustSign = (name, args) => [addressSignatureEntry(OTHER_MEMBER, name, args)];
  await withNetwork(async (network) => {
    answerPrepare(network, { signatureEntries: otherMustSign });
    assert.deepEqual(await prepareApprove(CONTRACT_ID, MEMBER, 4, ENDPOINTS), { ok: false, reason: 'needs-another-signature' });
  });
  await withNetwork(async (network) => {
    answerPrepare(network, { signatureEntries: otherMustSign });
    const stages = [];
    const change = await approveProposal(CONTRACT_ID, MEMBER, 4, (stage) => stages.push(stage), ENDPOINTS);
    assert.deepEqual(change, { ok: false, reason: 'needs-another-signature', hash: null });
    assert.deepEqual(stages, ['preparing'], 'the wallet was never asked to sign');
    assert.deepEqual(network.requests.map((request) => request.json.method), ['getLedgerEntries', 'simulateTransaction']);
  });
});

test('a change on a treasury whose record needs restoring is contract-archived, before anything is signed', async () => {
  await withNetwork(async (network) => {
    const restore = { restorePreamble: { minResourceFee: '1000', transactionData: simulationSuccess(xdr.ScVal.scvVoid()).transactionData } };
    answerPrepare(network, { simulate: () => ({ ...simulationSuccess(xdr.ScVal.scvVoid()), ...restore }) });
    assert.deepEqual(await prepareApprove(CONTRACT_ID, MEMBER, 4, ENDPOINTS), { ok: false, reason: 'contract-archived' });
  });
});

test('each prepared change waits for the wallet, and without one nothing is sent', async () => {
  // These checks run in Node, where no Varial can be: the wallet step answers that, and nothing goes out.
  for (const [label, change] of [
    ['pay in', (onStage) => payIn(CONTRACT_ID, MEMBER, XLM, onStage, ENDPOINTS)],
    ['propose', (onStage) => proposePayment(CONTRACT_ID, MEMBER, RECEIVER, XLM, 'Chairs', onStage, ENDPOINTS)],
    ['approve', (onStage) => approveProposal(CONTRACT_ID, MEMBER, 4, onStage, ENDPOINTS)],
    ['pay out', (onStage) => payOut(CONTRACT_ID, MEMBER, 4, onStage, ENDPOINTS)],
  ]) {
    await withNetwork(async (network) => {
      answerPrepare(network);
      const stages = [];
      assert.deepEqual(await change((stage) => stages.push(stage)), { ok: false, reason: 'wallet-missing', hash: null }, label);
      assert.deepEqual(stages, ['preparing', 'signing'], label);
      assert.ok(!network.requests.some((request) => request.json.method === 'sendTransaction'), `${label}: nothing was sent`);
    });
  }
});

test('a change that is refused before the network is asked never reaches the wallet', async () => {
  await withNetwork(async (network) => {
    const stages = [];
    const change = await proposePayment(CONTRACT_ID, MEMBER, RECEIVER, BigInt(0), 'Chairs', (stage) => stages.push(stage), ENDPOINTS);
    assert.deepEqual(change, { ok: false, reason: 'invalid-amount', hash: null });
    assert.deepEqual(stages, ['preparing']);
    assert.equal(network.requests.length, 0);
  });
});
