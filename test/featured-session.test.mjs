import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, numberToHex } from 'viem';
import { createChain } from '../server/chain.mjs';
import { createApp } from '../server/index.mjs';
import { FEATURED_SESSION } from '../shared/featured-session.mjs';
import { TOKEN } from '../shared/qday.mjs';

const { abi } = JSON.parse(readFileSync(new URL('../server/contract-config.json', import.meta.url), 'utf8'));
const { chainId, meter, sessionId, payer, gatewayId, gatewayName, recipient, openTx, settleTx } = FEATURED_SESSION;
const target = meter.toLowerCase();
const operator = `0x${'ab'.repeat(20)}`;

// Block metadata and speed are synthetic; the public terms and tx hashes stay pinned.
const opened = {
  sessionId, gatewayId, payer, depositAmount: BigInt(FEATURED_SESSION.depositAmount),
  ratePerMinute: BigInt(FEATURED_SESSION.ratePerMinute), openedAt: 1_750_000_000n, speed: 1,
};
const settled = {
  sessionId, payer, recipient, secondsUsed: BigInt(FEATURED_SESSION.secondsUsed),
  charged: BigInt(FEATURED_SESSION.charged), refunded: BigInt(FEATURED_SESSION.refunded),
};

function block(number, hashByte, timestamp) {
  return { number: numberToHex(number), hash: `0x${hashByte.repeat(32)}`, timestamp: numberToHex(timestamp), transactions: [] };
}

function receipt(transactionHash, from, block, eventName, args) {
  const { inputs } = abi.find((item) => item.type === 'event' && item.name === eventName);
  const fields = inputs.filter(({ indexed }) => !indexed);
  const refs = { transactionHash, transactionIndex: '0x0', blockHash: block.hash, blockNumber: block.number };
  return {
    ...refs, from: from.toLowerCase(), to: target, status: '0x1',
    logs: [{
      ...refs, address: target, logIndex: '0x0', removed: false,
      topics: encodeEventTopics({ abi, eventName, args }),
      data: encodeAbiParameters(fields, fields.map(({ name }) => args[name])),
    }],
  };
}

function featuredRpc(conflict) {
  const openBlock = block(5_301_200, 'aa', opened.openedAt);
  const settleBlock = block(5_301_290, 'bb', opened.openedAt + settled.secondsUsed);
  const blocks = new Map([openBlock, settleBlock].map((item) => [item.number, item]));
  // A conflict changes only one correctly encoded log; all other reads still match the pin.
  const receipts = new Map([
    [openTx, receipt(openTx, payer, openBlock, 'SessionOpened', conflict === 'SessionOpened'
      ? { ...opened, ratePerMinute: opened.ratePerMinute + 1n } : opened)],
    [settleTx, receipt(settleTx, operator, settleBlock, 'SessionSettled', conflict === 'SessionSettled'
      ? { ...settled, charged: settled.charged + 1n, refunded: settled.refunded - 1n } : settled)],
  ]);
  const calls = new Map([
    ['sessions', [sessionId], [
      gatewayId, payer, recipient, opened.depositAmount, opened.ratePerMinute, opened.openedAt,
      opened.speed, 2, settled.secondsUsed, settled.charged, settled.refunded,
    ]],
    ['gateways', [gatewayId], [recipient, gatewayName, opened.ratePerMinute, 5_000_000n, 'Verified Host', true]],
    ['operator', [], operator],
    ['token', [], TOKEN],
  ].map(([functionName, args, result]) => [
    encodeFunctionData({ abi, functionName, args }), encodeFunctionResult({ abi, functionName, result }),
  ]));

  return (method, params) => {
    switch (method) {
      case 'eth_chainId': return numberToHex(chainId);
      case 'eth_getTransactionReceipt': return receipts.get(params[0]);
      case 'eth_getBlockByNumber':
        assert.equal(params[1], false);
        return blocks.get(params[0]);
      case 'eth_call':
        assert.equal(params[0].to.toLowerCase(), target);
        return calls.get(params[0].data);
      default: assert.fail(`Unexpected RPC method: ${method}`);
    }
  };
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function setup(t, { conflict, unavailable = false } = {}) {
  const readRpc = featuredRpc(conflict);
  const unexpected = [];
  const rpcUrl = await listen(t, createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { id, jsonrpc, method, params = [] } = JSON.parse(Buffer.concat(chunks));
      assert.equal(jsonrpc, '2.0');
      const result = readRpc(method, params);
      assert.notEqual(result, undefined, `Unexpected RPC params for ${method}: ${JSON.stringify(params)}`);
      response.setHeader('Content-Type', 'application/json');
      if (unavailable && method === 'eth_getTransactionReceipt') {
        response.statusCode = 503;
        response.end(JSON.stringify({ jsonrpc, id, error: { code: -32603, message: 'RPC unavailable' } }));
      } else {
        response.end(JSON.stringify({ jsonrpc, id, result }));
      }
    } catch (error) {
      unexpected.push(error.message);
      response.writeHead(500).end();
    }
  }));
  t.after(() => assert.deepEqual(unexpected, []));

  // No signer or deployment is needed to verify the pinned public session.
  const chain = await createChain({ env: { PAYMENT_MODE: 'dry-run', QDAY_RPC_URL: rpcUrl } });
  const { app } = createApp({ chain });
  const apiUrl = await listen(t, createServer(app));
  return { chain, getFeatured: () => fetch(`${apiUrl}/api/sessions/featured`) };
}

test('verifies both pinned receipt events and serves the exact featured session as live', async (t) => {
  const { chain, getFeatured } = await setup(t);
  await chain.verifyFeaturedSession();
  const response = await getFeatured();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { session: FEATURED_SESSION, source: 'live' });
});

test('returns the exact saved featured session when receipt RPC is unavailable', async (t) => {
  const { chain, getFeatured } = await setup(t, { unavailable: true });
  await assert.rejects(chain.verifyFeaturedSession(), { status: 503, code: 'CHAIN_RPC' });
  const response = await getFeatured();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { session: FEATURED_SESSION, source: 'saved' });
});

for (const conflict of ['SessionOpened', 'SessionSettled']) {
  test(`rejects a conflicting ${conflict} log without returning the saved session`, async (t) => {
    const { chain, getFeatured } = await setup(t, { conflict });
    await assert.rejects(chain.verifyFeaturedSession(), { status: 422, code: 'PROOF_MISMATCH' });
    const response = await getFeatured();
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.code, 'PROOF_MISMATCH');
    assert.equal(Object.hasOwn(body, 'session'), false);
    assert.equal(Object.hasOwn(body, 'source'), false);
  });
}
