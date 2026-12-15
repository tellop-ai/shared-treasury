/**
 * What the tests of this app's two call files share: a stand-in network that
 * answers a contract's reads and prepares, and the values a contract answers
 * with. Built on the kit's `tests/fixtures/stellar/fake-network.mjs`. Nothing
 * here reaches the network.
 */

import assert from 'node:assert/strict';

import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import {
  CONTRACT_ID,
  ENDPOINTS,
  WALLET,
  captureConsole,
  installFakeNetwork,
  invocationOf,
  ledgerEntriesForAccount,
  readBack,
  signAs,
  simulationSuccess,
  sourceAccountSignatureEntry,
} from '../stellar/fake-network.mjs';

/** Runs `check` against the stand-in network, then holds that nothing was logged and no other address was asked. */
export async function withNetwork(check) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  try {
    await check(network);
  } finally {
    quiet.restore();
    network.restore();
  }
  assert.deepEqual(quiet.seen, [], 'nothing was written to the console');
  assert.deepEqual(network.unexpected, [], 'every request went to an address the stand-in answers');
}

/** Values as text, so two lists of them compare by what they hold. */
export const xdrOf = (values) => values.map((value) => value.toXDR('base64'));

export const scU32 = (value) => xdr.ScVal.scvU32(value);
export const scU128 = (value) => nativeToScVal(BigInt(value), { type: 'u128' });
export const scText = (value) => xdr.ScVal.scvString(value);
export const scList = (values) => xdr.ScVal.scvVec(values);

/** A record a contract answers: one named field for each key, in the order of their names, as the network writes it. */
export function scRecord(fields) {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name] })),
  );
}

/** Answers each read-only simulation by the call it carries, and records what was asked. */
export function answerReads(network, answers) {
  const asked = [];
  network.rpc('simulateTransaction', (params) => {
    const simulated = readBack(params.transaction);
    const call = invocationOf(simulated);
    asked.push({ source: simulated.source, signatures: simulated.signatures.length, ...call });
    const answer = answers[call.name];
    assert.ok(answer !== undefined, `no answer written for ${call.name}`);
    return typeof answer === 'function' ? answer(call) : simulationSuccess(answer);
  });
  return asked;
}

/**
 * Answers the wallet's lookup and a simulation, recording what was simulated.
 * By default the simulation says that the sending wallet signs the call, and
 * nobody else; `signatureEntries` and `simulate` replace that.
 */
export function answerPrepare(network, { wallet = WALLET, signatureEntries, simulate } = {}) {
  const simulated = [];
  network.rpc('getLedgerEntries', () => ledgerEntriesForAccount(wallet));
  network.rpc('simulateTransaction', (params) => {
    const transaction = readBack(params.transaction);
    simulated.push(transaction);
    if (simulate !== undefined) return simulate();
    const { name, args } = invocationOf(transaction);
    const entries = signatureEntries === undefined ? [sourceAccountSignatureEntry(CONTRACT_ID, name, args)] : signatureEntries(name, args);
    return simulationSuccess(xdr.ScVal.scvVoid(), { authEntries: entries });
  });
  return simulated;
}

/** An entry asking `address` itself to sign `name`, as the network gives one when another wallet must sign. */
export function addressSignatureEntry(address, name, args) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: new xdr.Int64(7),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: sourceAccountSignatureEntry(CONTRACT_ID, name, args).rootInvocation(),
  });
}

/** A change prepared against the stand-in by `prepare`, then signed by `signer` for the test network. */
export async function signedChange(prepare, signer = WALLET) {
  const setup = installFakeNetwork();
  try {
    answerPrepare(setup, { wallet: signer });
    const prepared = await prepare(ENDPOINTS);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    return { signedXdr: signAs(signer, prepared.xdr), hash: readBack(prepared.xdr).hash().toString('hex') };
  } finally {
    setup.restore();
  }
}

/** Every `Name = number` of the `Error` list in a contract's source, as `{ Name: number }`. */
export function refusalsInSource(source) {
  const list = /pub enum Error \{([\s\S]*?)\n\}/.exec(source);
  assert.ok(list !== null, 'the contract has its list of refusals');
  return Object.fromEntries([...list[1].matchAll(/^\s*([A-Za-z]+) = (\d+),$/gm)].map(([, name, number]) => [name, Number(number)]));
}
