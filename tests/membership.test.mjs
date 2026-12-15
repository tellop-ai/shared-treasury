/**
 * The app's calls to its membership contract (`lib/stellar/membership.ts`),
 * against the stand-in RPC service of `tests/fixtures/stellar/fake-network.mjs`.
 *
 * Held here: the summary is one read-only read of `summary`, and its shape is
 * checked, each limit exactly on it and one past it; whether a wallet is a
 * member is one read of `is_member`; a give is `give(to)` with one address,
 * prepared for the owner's wallet; the contract's refusals 900 and 106 come
 * back with their number; a give from a wallet that is not the owner is
 * `needs-another-signature` before anything is signed; and a sent give keeps
 * its reference only where it is, or may be, on the network.
 *
 * Nothing reaches the network, and nothing is written to the console.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { xdr } from '@stellar/stellar-sdk';

import { sendSignedChange } from '../lib/shared-treasury/signed-call.ts';
import { READ_ONLY_SOURCE } from '../lib/stellar/fundraiser.ts';
import { MEMBERSHIP_REFUSALS, giveMembership, prepareGive, readIsMember, readMembership } from '../lib/stellar/membership.ts';
import {
  CONTRACT_ID,
  ENDPOINTS,
  FRIEND,
  WALLET,
  diagnosticContractError,
  invocationOf,
  readBack,
  scAddress,
  scBool,
  scI128,
  sendAnswer,
  simulationError,
  testAccount,
  transactionAnswer,
} from './fixtures/stellar/fake-network.mjs';
import {
  addressSignatureEntry,
  answerPrepare,
  answerReads,
  refusalsInSource,
  scRecord,
  scText,
  scU32,
  signedChange,
  withNetwork,
  xdrOf,
} from './fixtures/shared-treasury/contract-answers.mjs';

const OWNER = WALLET.publicKey();
const MEMBER = FRIEND.publicKey();
const OTHER = testAccount(4).publicKey();

/** The contract's `summary` answer, as the network gives it; `overrides` replaces one field. */
function summaryAnswer(overrides = {}) {
  return scRecord({ owner: scAddress(OWNER), members: scU32(3), most_members: scU32(50), ...overrides });
}

/* ------------------------------------------------------------------------ */
/* Reading                                                                  */
/* ------------------------------------------------------------------------ */

test('the summary is one read-only read of the owner, the memberships given and the most there can be', async () => {
  await withNetwork(async (network) => {
    const asked = answerReads(network, { summary: summaryAnswer() });
    assert.deepEqual(await readMembership(CONTRACT_ID, ENDPOINTS), { ok: true, owner: OWNER, members: 3, mostMembers: 50 });
    assert.equal(asked.length, 1);
    const [call] = asked;
    assert.equal(call.name, 'summary');
    assert.equal(call.contract, CONTRACT_ID);
    assert.equal(call.source, READ_ONLY_SOURCE, 'a read is never sent from a person’s wallet');
    assert.equal(call.signatures, 0);
    assert.deepEqual(call.args, [], 'summary takes no values');
    assert.equal(network.requests.length, 1);
  });
});

test('the summary’s shape is checked, each limit exactly on it and one past it', async () => {
  const accepted = [
    [{ members: scU32(0) }, 'members', 0],
    [{ members: scU32(49) }, 'members', 49],
    [{ members: scU32(50) }, 'members', 50],
    // An owner that is a contract is a shape the contract allows; no wallet ever equals it.
    [{ owner: scAddress(CONTRACT_ID) }, 'owner', CONTRACT_ID],
  ];
  for (const [override, field, value] of accepted) {
    await withNetwork(async (network) => {
      answerReads(network, { summary: summaryAnswer(override) });
      const summary = await readMembership(CONTRACT_ID, ENDPOINTS);
      assert.equal(summary.ok, true, JSON.stringify(Object.keys(override)));
      assert.equal(summary[field], value);
    });
  }
  const refused = [
    // One membership more than there can be.
    summaryAnswer({ members: scU32(51) }),
    summaryAnswer({ members: xdr.ScVal.scvI32(-1) }),
    // An `i128` comes back as a `bigint`, not a number: not the contract this app expects.
    summaryAnswer({ members: scI128(3) }),
    summaryAnswer({ most_members: scText('fifty') }),
    summaryAnswer({ owner: scText('the owner') }),
    summaryAnswer({ owner: xdr.ScVal.scvVoid() }),
    scRecord({ owner: scAddress(OWNER), members: scU32(3) }),
    scU32(3),
    xdr.ScVal.scvVoid(),
  ];
  for (const answer of refused) {
    await withNetwork(async (network) => {
      answerReads(network, { summary: answer });
      assert.deepEqual(await readMembership(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'unexpected-answer' });
    });
  }
});

test('a contract that no longer answers is named as such, and so is a network that cannot be reached', async () => {
  await withNetwork(async (network) => {
    network.rpc('simulateTransaction', () => simulationError('Error(Storage, MissingValue)'));
    assert.deepEqual(await readMembership(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'contract-not-found' });
    assert.deepEqual(await readIsMember(CONTRACT_ID, MEMBER, ENDPOINTS), { ok: false, reason: 'contract-not-found' });
  });
  await withNetwork(async (network) => {
    network.rpc('simulateTransaction', () => Promise.reject(new TypeError('fetch failed')));
    assert.deepEqual(await readMembership(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'unreachable' });
  });
  await withNetwork(async (network) => {
    assert.deepEqual(await readMembership(OWNER, ENDPOINTS), { ok: false, reason: 'not-a-contract-address' });
    assert.equal(network.requests.length, 0);
  });
});

test('whether a wallet is a member is one read of is_member, checked for its shape', async () => {
  for (const member of [true, false]) {
    await withNetwork(async (network) => {
      const asked = answerReads(network, { is_member: scBool(member) });
      assert.deepEqual(await readIsMember(CONTRACT_ID, MEMBER, ENDPOINTS), { ok: true, member });
      assert.equal(asked.length, 1);
      assert.equal(asked[0].source, READ_ONLY_SOURCE);
      assert.deepEqual(xdrOf(asked[0].args), xdrOf([scAddress(MEMBER)]));
    });
  }
  for (const answer of [scU32(1), scText('yes'), xdr.ScVal.scvVoid()]) {
    await withNetwork(async (network) => {
      answerReads(network, { is_member: answer });
      assert.deepEqual(await readIsMember(CONTRACT_ID, MEMBER, ENDPOINTS), { ok: false, reason: 'unexpected-answer' });
    });
  }
  await withNetwork(async (network) => {
    for (const wallet of [CONTRACT_ID, MEMBER.toLowerCase(), '', `${MEMBER.slice(0, -1)}A`]) {
      assert.deepEqual(await readIsMember(CONTRACT_ID, wallet, ENDPOINTS), { ok: false, reason: 'invalid-address' });
    }
    assert.equal(network.requests.length, 0, 'a wallet that is not one is refused before the network is asked');
  });
});

/* ------------------------------------------------------------------------ */
/* Giving a membership                                                      */
/* ------------------------------------------------------------------------ */

test('a give is give(to), prepared for the owner’s wallet to sign', async () => {
  await withNetwork(async (network) => {
    const simulated = answerPrepare(network);
    const prepared = await prepareGive(CONTRACT_ID, OWNER, MEMBER, ENDPOINTS);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.equal(simulated[0].source, OWNER);
    const change = readBack(prepared.xdr);
    assert.equal(change.source, OWNER, 'the owner signs and pays the small fee');
    assert.equal(change.signatures.length, 0, 'nothing is signed here');
    const call = invocationOf(change);
    assert.equal(call.contract, CONTRACT_ID);
    assert.equal(call.name, 'give');
    assert.deepEqual(xdrOf(call.args), xdrOf([scAddress(MEMBER)]));
  });
});

test('the owner may give their own wallet a membership, and an address that is no wallet is refused first', async () => {
  await withNetwork(async (network) => {
    answerPrepare(network);
    const prepared = await prepareGive(CONTRACT_ID, OWNER, OWNER, ENDPOINTS);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.deepEqual(xdrOf(invocationOf(readBack(prepared.xdr)).args), xdrOf([scAddress(OWNER)]));
  });
  await withNetwork(async (network) => {
    for (const to of [CONTRACT_ID, '', 'ada', `${MEMBER.slice(0, -1)}A`]) {
      assert.deepEqual(await prepareGive(CONTRACT_ID, OWNER, to, ENDPOINTS), { ok: false, reason: 'invalid-address' });
    }
    assert.equal(network.requests.length, 0);
  });
});

test('the contract’s refusals of a give come back with their number, before anything is signed', async () => {
  assert.deepEqual(MEMBERSHIP_REFUSALS, { alreadyMember: 900, noMembershipLeft: 106 });
  for (const code of Object.values(MEMBERSHIP_REFUSALS)) {
    await withNetwork(async (network) => {
      answerPrepare(network, { simulate: () => simulationError(`Error(Contract, #${code})`) });
      assert.deepEqual(await prepareGive(CONTRACT_ID, OWNER, MEMBER, ENDPOINTS), { ok: false, reason: 'call-refused', code });
      assert.ok(!network.requests.some((request) => request.json.method === 'sendTransaction'), 'nothing was sent');
    });
  }
});

test('the number for a wallet that is already a member is the contract’s own', () => {
  const source = readFileSync(new URL('../contracts/membership/src/lib.rs', import.meta.url), 'utf8');
  assert.deepEqual(refusalsInSource(source), { AlreadyMember: MEMBERSHIP_REFUSALS.alreadyMember });
});

test('a give from a wallet that is not the owner is needs-another-signature, and the wallet is never asked', async () => {
  // The contract asks the owner to sign every give: from a member's wallet, that is another wallet's signature.
  const ownerMustSign = (name, args) => [addressSignatureEntry(OWNER, name, args)];
  await withNetwork(async (network) => {
    answerPrepare(network, { wallet: FRIEND, signatureEntries: ownerMustSign });
    assert.deepEqual(await prepareGive(CONTRACT_ID, MEMBER, OTHER, ENDPOINTS), { ok: false, reason: 'needs-another-signature' });
  });
  await withNetwork(async (network) => {
    answerPrepare(network, { wallet: FRIEND, signatureEntries: ownerMustSign });
    const stages = [];
    const change = await giveMembership(CONTRACT_ID, MEMBER, OTHER, (stage) => stages.push(stage), ENDPOINTS);
    assert.deepEqual(change, { ok: false, reason: 'needs-another-signature', hash: null });
    assert.deepEqual(stages, ['preparing'], 'the wallet was never asked to sign');
    assert.deepEqual(network.requests.map((request) => request.json.method), ['getLedgerEntries', 'simulateTransaction']);
  });
});

test('a prepared give waits for the wallet, and without one nothing is sent', async () => {
  // These checks run in Node, where no Varial can be: the wallet step answers that, and nothing goes out.
  await withNetwork(async (network) => {
    answerPrepare(network);
    const stages = [];
    const change = await giveMembership(CONTRACT_ID, OWNER, MEMBER, (stage) => stages.push(stage), ENDPOINTS);
    assert.deepEqual(change, { ok: false, reason: 'wallet-missing', hash: null });
    assert.deepEqual(stages, ['preparing', 'signing']);
    assert.ok(!network.requests.some((request) => request.json.method === 'sendTransaction'), 'nothing was sent');
  });
});

test('a signed give is sent once and confirmed, and keeps its reference only where it is or may be on the network', async () => {
  const { signedXdr, hash } = await signedChange((endpoints) => prepareGive(CONTRACT_ID, OWNER, MEMBER, endpoints));
  await withNetwork(async (network) => {
    network.rpc('sendTransaction', (params) => {
      assert.equal(params.transaction, signedXdr);
      return sendAnswer('PENDING', hash);
    });
    const answers = ['NOT_FOUND', 'SUCCESS'];
    network.rpc('getTransaction', () => transactionAnswer(answers.shift(), hash));
    assert.deepEqual(await sendSignedChange(signedXdr, ENDPOINTS), { ok: true, hash });
  });
  await withNetwork(async (network) => {
    // Refused on the network with the contract's number: on the explorer too.
    network.rpc('sendTransaction', () => sendAnswer('PENDING', hash));
    network.rpc('getTransaction', () =>
      transactionAnswer('FAILED', hash, { diagnosticEventsXdr: [diagnosticContractError(900).toXDR('base64')] }),
    );
    assert.deepEqual(await sendSignedChange(signedXdr, ENDPOINTS), { ok: false, reason: 'call-refused', code: 900, hash });
  });
  await withNetwork(async (network) => {
    // Never confirmed within the wait: it may still go through, so it keeps its reference.
    network.rpc('sendTransaction', () => sendAnswer('PENDING', hash));
    network.rpc('getTransaction', () => transactionAnswer('NOT_FOUND', hash));
    assert.deepEqual(await sendSignedChange(signedXdr, ENDPOINTS), { ok: false, reason: 'still-pending', hash });
  });
  await withNetwork(async (network) => {
    // The network did not take it: nothing to see on the explorer.
    network.rpc('sendTransaction', () => sendAnswer('TRY_AGAIN_LATER', hash));
    assert.deepEqual(await sendSignedChange(signedXdr, ENDPOINTS), { ok: false, reason: 'busy', hash: null });
  });
  await withNetwork(async (network) => {
    assert.deepEqual(await sendSignedChange('', ENDPOINTS), { ok: false, reason: 'not-a-transaction', hash: null });
    assert.equal(network.requests.length, 0);
  });
});
