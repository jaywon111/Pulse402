import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { createApp } from '../server/index.mjs';
import { createChain } from '../server/chain.mjs';
import { createStore } from '../server/store.mjs';
import { makeApi, runAgent, submitBurstProof, submitSponsoredPayment } from '../shared/api.mjs';
import { FEATURED_SESSION } from '../shared/featured-session.mjs';
import { DEFAULT_GATEWAY, txLink } from '../shared/qday.mjs';

// Public local fixtures, never used to send a transaction.
const demoKey = `0x${'79'.repeat(32)}`;
const deployerKey = `0x${'b9'.repeat(32)}`;
const payer = privateKeyToAccount(demoKey);
const hash = `0x${'41'.repeat(32)}`;

function liveChain() {
  const payments = new Map();
  let confirmations = 0;
  return {
    mode: 'live', reason: 'Test chain adapter', meter: FEATURED_SESSION.meter,
    gateway: { ...DEFAULT_GATEWAY, verified: true, id: FEATURED_SESSION.gatewayId, recipient: FEATURED_SESSION.recipient },
    sponsor: {
      address: payer.address,
      signMessage: (message) => payer.signMessage({ message }),
      async pay(quote, budget, progress) {
        assert.equal(quote.mode, 'live');
        assert.equal(quote.recipient, FEATURED_SESSION.recipient);
        assert.equal(quote.chainId, 44005);
        assert.ok(!payments.has(quote.id), 'the gateway must not pay for the same quote twice');
        payments.set(quote.id, budget);
        progress({ stage: 'submitting' });
        return hash;
      },
    },
    async verifyBurst(quote, address, budget, txHash) {
      assert.equal(address, payer.address);
      assert.equal(txHash, hash);
      assert.equal(budget, payments.get(quote.id));
      confirmations++;
    },
    payments,
    get confirmations() { return confirmations; },
  };
}

async function listen(t, chain, options = {}) {
  const { app } = createApp({ chain, ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); });
  const responses = [];
  const api = makeApi(`http://127.0.0.1:${server.address().port}`, async (url, init) => {
    const response = await fetch(url, init);
    responses.push([init.method, new URL(url).pathname, response.status, await response.clone().text()]);
    return response;
  });
  return { api, responses };
}

const unpaid = async (api) => (await api('/api/edge-compute', { allow402: true })).data.quote;
const sponsorBody = (quote, maxBudget = '100000') => ({ quoteId: quote.id, maxBudget });

test('a browser guest gets HTTP 402, pays through the demo account and receives confirmed HTTP 200', async (t) => {
  const chain = liveChain();
  const { api, responses } = await listen(t, chain);
  const { data: status } = await api('/api/status');
  assert.deepEqual(status.sponsorship, { available: true });
  const events = [];
  const proofs = [];
  const result = await runAgent({ api, status, sponsored: true, maxBudget: 100_000n, onEvent: (event) => events.push(event), onProof: (proof) => proofs.push(proof) });
  assert.deepEqual(responses.slice(1).map((row) => row.slice(0, 3)), [
    ['GET', '/api/edge-compute', 402], ['POST', '/api/edge-compute/sponsor', 200], ['GET', '/api/edge-compute', 200],
  ]);
  assert.equal(events.find(({ phase }) => phase === 'challenge').headers['x-402-price'], '0.025');
  assert.equal(events.find(({ hash: tx }) => tx).hash, hash);
  assert.equal(events.at(-1).status, 200);
  assert.equal(result.mode, 'live');
  assert.equal(result.payment.payer, payer.address);
  assert.equal(result.payment.charged, '25000');
  assert.equal(result.payment.explorerUrl, txLink(hash));
  assert.match(result.compute.digest, /^[a-f0-9]{64}$/);
  assert.equal(proofs.at(-1), null);

  // Recover both lost responses, without running another transaction or verifying a different proof.
  const proof = await submitSponsoredPayment({ api, request: proofs[0], checkOnly: true });
  assert.deepEqual(proof, proofs[1]);
  const recovered = await submitBurstProof({ api, proof });
  assert.deepEqual({ ...recovered, sponsored: true }, result);
  await assert.rejects(submitBurstProof({ api, proof: { ...proof, txHash: `0x${'42'.repeat(32)}` } }), { status: 409, code: 'PROOF_REPLAY' });
  assert.equal(chain.payments.size, 1);
  assert.equal(chain.confirmations, 1);
  for (const [, , , body] of responses) {
    assert.doesNotMatch(body, /DEMO_PRIVATE_KEY|DEPLOYER_PRIVATE_KEY/);
    assert.ok(!body.includes(demoKey) && !body.includes(deployerKey));
  }
});

test('check-only, invalid caps, and a persisted daily limit never send a new payment', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pulse402-guest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'store.json');
  const chain = liveChain();
  const first = await listen(t, chain, { store: createStore(path), sponsorDailyLimit: 1 });
  const quote = await unpaid(first.api);
  await assert.rejects(submitSponsoredPayment({ api: first.api, request: sponsorBody(quote), checkOnly: true }), { status: 409, code: 'SPONSOR_NOT_SENT' });
  for (const wrongCap of ['24999', '5000001']) {
    await assert.rejects(submitSponsoredPayment({ api: first.api, request: sponsorBody(quote, wrongCap) }), { status: 400, code: 'BUDGET_CAP' });
  }
  assert.equal(chain.payments.size, 0);
  const proof = await submitSponsoredPayment({ api: first.api, request: sponsorBody(quote) });
  const next = await listen(t, chain, { store: createStore(path), sponsorDailyLimit: 1 });
  const newQuote = await unpaid(next.api);
  assert.deepEqual(await submitSponsoredPayment({ api: next.api, request: sponsorBody(quote), checkOnly: true }), proof);
  await assert.rejects(submitSponsoredPayment({ api: next.api, request: sponsorBody(newQuote) }), { status: 429, code: 'SPONSOR_LIMIT' });
  assert.equal(chain.payments.size, 1);
});

test('a dry-run quote or excessive price cannot spend the server wallet', async (t) => {
  const dry = await createChain({ env: { PAYMENT_MODE: 'dry-run', DEMO_PRIVATE_KEY: demoKey, DEPLOYER_PRIVATE_KEY: deployerKey } });
  const { api } = await listen(t, dry);
  await assert.rejects(submitSponsoredPayment({ api, request: sponsorBody(await unpaid(api)) }), { status: 503, code: 'SPONSOR_UNAVAILABLE' });
  const chain = liveChain();
  chain.gateway.ratePerMinute = 500_000n;
  const expensive = await listen(t, chain);
  assert.equal((await expensive.api('/api/status')).data.sponsorship.available, false);
  await assert.rejects(submitSponsoredPayment({ api: expensive.api, request: sponsorBody(await unpaid(expensive.api), '200000') }), { status: 503, code: 'SPONSOR_UNAVAILABLE' });
  assert.equal(chain.payments.size, 0);
});
