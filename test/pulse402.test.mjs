import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/index.mjs';
import { createChain } from '../server/chain.mjs';
import { createStore } from '../server/store.mjs';
import { bearer, makeApi, runAgent, submitBurstProof } from '../shared/api.mjs';
import { agentAuthorization, costForSeconds, displayTusd, humanAuthorization, parseTusd, qday, secondsAtCap, TOKEN } from '../shared/qday.mjs';
import { burnerWallet } from '../shared/wallet.mjs';

const demo = burnerWallet(`0x${'11'.repeat(32)}`); // Public test fixture; do not fund.
const other = burnerWallet(`0x${'22'.repeat(32)}`);
const blankConfig = { chainId: qday.id, address: null, abi: [], gatewayId: null };

async function listen(t, options = {}) {
  const chain = options.chain ?? await createChain({ env: { PAYMENT_MODE: 'dry-run' }, config: blankConfig });
  let time = options.now ?? Date.now();
  const { app, sweep } = createApp({ chain, now: () => time, store: options.store });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); });
  const api = makeApi(`http://127.0.0.1:${server.address().port}`);
  return { api, sweep, advance: (ms) => { time += ms; } };
}

async function open(api, { maxBudget = '2000000', speed = 60, wallet = demo } = {}) {
  const { data: { quote } } = await api('/api/sessions/quote', { body: { payer: wallet.address, maxBudget, ratePerMinute: '100000', speed } });
  const signature = await wallet.signMessage(humanAuthorization(quote));
  const body = { quoteId: quote.id, signature };
  const { data } = await api('/api/sessions', { body });
  return { ...data, body, quote, headers: bearer(data.credential), path: `/api/sessions/${data.session.id}` };
}

function signProof(quote, maxBudget = '100000', wallet = demo) {
  return wallet.signMessage(agentAuthorization(quote, wallet.address, maxBudget)).then((signature) => ({ quoteId: quote.id, payer: wallet.address, maxBudget, signature }));
}

test('unit arithmetic matches the six-decimal, per-second escrow charge', () => {
  assert.equal(parseTusd('2.00'), 2_000_000n);
  assert.equal(costForSeconds(1, 100000), 1666n);
  assert.equal(costForSeconds(13, 100000), 21666n);
  assert.equal(costForSeconds(121, 100000, 200000), 200000n);
  assert.equal(displayTusd(21666n), '0.021666');
  assert.equal(secondsAtCap(200000, 100000), 120n);
  assert.throws(() => parseTusd('0.0000001'));
  assert.throws(() => parseTusd('1e2'));
});

test('unpaid endpoint sends real HTTP 402 terms; an autonomous signed retry returns 200', async (t) => {
  const { api } = await listen(t);
  const { data: status } = await api('/api/status');
  assert.equal(status.mode, 'dry-run');
  assert.equal(status.gateway.verified, false);
  assert.equal(status.network.chainId, 44005);
  const request = await api('/api/edge-compute', { allow402: true });
  assert.equal(request.status, 402);
  assert.equal(request.headers.get('x-402-price'), '0.025');
  assert.equal(request.headers.get('x-402-token'), TOKEN);
  assert.equal(request.headers.get('x-402-recipient'), status.gateway.recipient);
  assert.equal(request.headers.get('x-402-session-cap'), '5.00');
  assert.equal(request.headers.get('cache-control'), 'no-store');
  assert.equal(request.data.error, 'Payment Required');
  const phases = [];
  const output = await runAgent({ api, status, wallet: demo, maxBudget: 100_000n, config: blankConfig, onEvent: ({ phase }) => phases.push(phase) });
  assert.deepEqual(phases, ['request', 'challenge', 'authorize', 'payment', 'retry', 'done']);
  assert.equal(output.mode, 'dry-run');
  assert.match(output.compute.digest, /^[a-f0-9]{64}$/);
  assert.equal(output.payment.charged, '25000');
  assert.equal(output.payment.secondsUsed, 15);
  assert.equal(output.payment.txHash, null);
  assert.equal(output.payment.explorerUrl, null);
});

test('payment proof is scoped to cap, payer, quote, and single consumption', async (t) => {
  const { api } = await listen(t);
  const { data: { quote } } = await api('/api/edge-compute', { allow402: true });
  const tooSmall = await signProof(quote, '24999');
  await assert.rejects(submitBurstProof({ api, proof: tooSmall }), { status: 400, code: 'BUDGET_CAP' });
  const excessive = await signProof(quote, '5000001');
  await assert.rejects(submitBurstProof({ api, proof: excessive }), { status: 400, code: 'BUDGET_CAP' });
  const proof = await signProof(quote);
  await assert.rejects(submitBurstProof({ api, proof: { ...proof, maxBudget: '100001' } }), { status: 401, code: 'SIGNATURE' });
  await assert.rejects(submitBurstProof({ api, proof: { ...proof, payer: other.address } }), { status: 401, code: 'SIGNATURE' });
  await assert.rejects(submitBurstProof({ api, proof: { ...proof, txHash: `0x${'ff'.repeat(32)}` } }), { status: 400, code: 'DRY_RUN_TX' });
  const outcomes = await Promise.allSettled([submitBurstProof({ api, proof }), submitBurstProof({ api, proof })]);
  assert.equal(outcomes.filter((one) => one.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find((one) => one.status === 'rejected').reason.status, 409);
  await assert.rejects(submitBurstProof({ api, proof }), { status: 409, code: 'PROOF_REPLAY' });
});

test('delayed dry-run proof expires without compute or a transaction', async (t) => {
  const { api, advance } = await listen(t);
  const { data: { quote } } = await api('/api/edge-compute', { allow402: true });
  const proof = await signProof(quote);
  advance(5 * 60 * 1000 + 1);
  await assert.rejects(submitBurstProof({ api, proof }), { status: 410, code: 'CHALLENGE_EXPIRED' });
});

test('workspace escrow signs its cap, issues a gated pass, and settles exact usage once', async (t) => {
  const { api, advance } = await listen(t);
  const terms = { payer: demo.address, maxBudget: '2000000', ratePerMinute: '100000', speed: 60 };
  await assert.rejects(api('/api/sessions/quote', { body: { ...terms, maxBudget: '5000001' } }), { status: 400, code: 'BUDGET_CAP' });
  await assert.rejects(api('/api/sessions/quote', { body: { ...terms, ratePerMinute: '90000' } }), { status: 409, code: 'RATE_CHANGED' });
  await assert.rejects(api('/api/sessions/quote', { body: { ...terms, speed: 6 } }), { status: 400, code: 'SPEED' });
  const { session, credential, path, headers, body, quote } = await open(api);
  assert.equal(session.status, 'active');
  assert.ok(session.accessKey.startsWith('PLS-'));
  await assert.rejects(api(path), { status: 401 });
  const wrongSignature = await other.signMessage(humanAuthorization(quote));
  await assert.rejects(api('/api/sessions', { body: { ...body, signature: wrongSignature } }), { status: 401, code: 'SIGNATURE' });
  const again = await api('/api/sessions', { body });
  assert.equal(again.data.credential, credential);
  const access = `/api/edge-access?session=${session.id}`;
  await assert.rejects(api(access), { status: 403 });
  assert.equal((await api(access, { headers: { 'X-Edge-Pass': session.accessKey } })).data.access, 'granted');
  advance(2200);
  assert.equal((await api(path, { headers })).data.session.used, '200000');
  const settlement = (await api(`${path}/settle`, { method: 'POST', headers })).data.session;
  assert.equal(settlement.secondsUsed, 120);
  assert.equal(settlement.charged, '200000');
  assert.equal(settlement.refunded, '1800000');
  assert.equal(settlement.accessKey, null);
  assert.equal(settlement.txHash, null);
  assert.equal(settlement.stopReason, 'ended');
  await assert.rejects(api(access, { headers: { 'X-Edge-Pass': session.accessKey } }), { status: 403 });
  assert.equal((await api(`${path}/kill`, { method: 'POST', headers })).data.session.status, 'settled');
});

test('cap, kill switch, timeout and clock anomaly all stop the meter', async (t) => {
  const { api, sweep, advance } = await listen(t);
  const capped = await open(api, { maxBudget: '100001' });
  advance(4000);
  await sweep();
  const cappedView = (await api(capped.path, { headers: capped.headers })).data.session;
  assert.equal(cappedView.charged, '100001');
  assert.equal(cappedView.refunded, '0');
  assert.equal(cappedView.secondsUsed, 61);
  assert.equal(cappedView.stopReason, 'budget-cap');
  const killed = await open(api);
  advance(1000);
  const refund = (await api(`${killed.path}/kill`, { headers: killed.headers, method: 'POST' })).data.session;
  assert.equal(refund.charged, '0');
  assert.equal(refund.refunded, '2000000');
  assert.equal(refund.accessKey, null);
  const anomaly = await open(api);
  advance(5000);
  await sweep();
  advance(-3500);
  await sweep();
  assert.equal((await api(anomaly.path, { headers: anomaly.headers })).data.session.stopReason, 'clock-anomaly');

  // Use a lower tariff so the hard wall-clock limit is reached before the deposit cap.
  const chain = await createChain({ env: { PAYMENT_MODE: 'dry-run' }, config: blankConfig });
  const slow = await listen(t, { chain: { ...chain, gateway: { ...chain.gateway, ratePerMinute: 1000n } } });
  const { data: { quote } } = await slow.api('/api/sessions/quote', { body: { payer: demo.address, maxBudget: '2000000', ratePerMinute: '1000', speed: 1 } });
  const signature = await demo.signMessage(humanAuthorization(quote));
  const { data: active } = await slow.api('/api/sessions', { body: { quoteId: quote.id, signature } });
  slow.advance(3 * 60 * 60 * 1000);
  await slow.sweep();
  const ended = (await slow.api(`/api/sessions/${active.session.id}`, { headers: bearer(active.credential) })).data.session;
  assert.equal(ended.stopReason, 'time-limit');
  assert.equal(ended.charged, '120000');
});

test('explicit live mode fails closed; auto mode can use dry run without a key', async (t) => {
  const chain = await createChain({ env: { PAYMENT_MODE: 'live' }, config: blankConfig });
  assert.equal(chain.mode, 'unavailable');
  const { api } = await listen(t, { chain });
  await assert.rejects(api('/api/edge-compute', { allow402: true }), { status: 503, code: 'CHAIN_UNAVAILABLE' });
  assert.equal((await createChain({ env: {}, config: blankConfig })).mode, 'dry-run');
});

test('live challenge cannot deliver compute until its onchain proof is verified', async (t) => {
  const dry = await createChain({ env: { PAYMENT_MODE: 'dry-run' }, config: blankConfig });
  const txHash = `0x${'bb'.repeat(32)}`;
  let checked = 0;
  const { api } = await listen(t, { chain: {
    ...dry, mode: 'live', reason: 'Live fixture', meter: `0x${'ac'.repeat(20)}`,
    gateway: { ...dry.gateway, verified: true, recipient: other.address },
    async verifyBurst(quote, payer, budget, hash) {
      checked++;
      assert.equal(quote.mode, 'live');
      assert.equal(payer, demo.address);
      assert.equal(budget, 100000n);
      if (hash !== txHash) throw Object.assign(new Error('Receipt did not match.'), { status: 422, code: 'PROOF_MISMATCH' });
    },
  } });
  const { data: { quote } } = await api('/api/edge-compute', { allow402: true });
  const signed = await signProof(quote);
  await assert.rejects(submitBurstProof({ api, proof: signed }), { status: 400, code: 'TX_HASH' });
  assert.equal(checked, 0);
  await assert.rejects(submitBurstProof({ api, proof: { ...signed, txHash: `0x${'ee'.repeat(32)}` } }), { status: 422, code: 'PROOF_MISMATCH' });
  const output = await submitBurstProof({ api, proof: { ...signed, txHash } });
  assert.equal(output.mode, 'live');
  assert.equal(checked, 2);
  assert.equal(output.payment.txHash, txHash);
  assert.equal(output.payment.explorerUrl, `https://explorer-test.qday.info/tx/${txHash}`);
});

test('session credentials and the active meter survive a local server restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pulse402-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'store.json');
  const at = Date.now();
  const previous = await listen(t, { now: at, store: createStore(path) });
  const session = await open(previous.api);
  const next = await listen(t, { now: at + 1900, store: createStore(path) });
  const { data } = await next.api(session.path, { headers: session.headers });
  assert.equal(data.session.status, 'active');
  assert.equal(data.session.accessKey, session.session.accessKey);
  assert.equal(data.session.used, '100000');
});
