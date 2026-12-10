import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAddress, isAddress, verifyMessage } from 'viem';
import {
  agentAuthorization, AGENT_SECONDS, costForSeconds, DECIMALS, displayTusd, EXPLORER, FAUCET,
  humanAuthorization, qday, secondsAtCap, SPEEDS, TOKEN, TOKEN_SYMBOL, TX_PATTERN, txLink, unitsOf,
} from '../shared/qday.mjs';
import { FEATURED_SESSION } from '../shared/featured-session.mjs';
import { createChain } from './chain.mjs';
import { createStore } from './store.mjs';

const SPONSOR_MAX_PRICE = 100_000n; // A test wallet never pays over 0.10 tUSD8 per burst.
const SPONSOR_DAILY_DEFAULT = 30;
const UTC_DAY_MS = 86_400_000;
const SESSION_TTL = 2 * 60 * 60 * 1000;
const HUMAN_QUOTE_TTL = 15 * 60 * 1000;
const BURST_TTL = 5 * 60 * 1000;
const LIVE_PROOF_GRACE = 24 * 60 * 60 * 1000;
const BURST_HEADERS = ['x-402-price', 'x-402-token', 'x-402-recipient', 'x-402-session-cap', 'x-402-challenge', 'x-402-mode', 'x-402-chain-id'];
const SIG_PATTERN = /^0x[0-9a-f]{130}$/i;
const CLOSED = new Set(['settled', 'refunded']);
const root = fileURLToPath(new URL('../', import.meta.url));
const randomId = () => `0x${randomBytes(32).toString('hex')}`;

function problem(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}
function addressOf(value) {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) throw problem(400, 'PAYER', 'Enter a valid wallet address.');
  return getAddress(value.toLowerCase());
}
function amountOf(value) {
  try { return unitsOf(value); }
  catch (error) { throw problem(400, 'AMOUNT', error.message); }
}
function hashOf(value) {
  if (typeof value !== 'string' || !TX_PATTERN.test(value)) throw problem(400, 'TX_HASH', 'Provide a valid Aevum transaction hash.');
  return value.toLowerCase();
}
function secretEqual(received, expected) {
  if (typeof received !== 'string' || received.length !== expected.length) return false;
  const candidate = Buffer.from(received);
  const correct = Buffer.from(expected);
  return candidate.length === correct.length && timingSafeEqual(candidate, correct);
}
async function checkSignature(address, message, signature) {
  if (typeof signature !== 'string' || !SIG_PATTERN.test(signature)) throw problem(401, 'SIGNATURE', 'A valid wallet signature is required.');
  const good = await verifyMessage({ address, message, signature }).catch(() => false);
  if (!good) throw problem(401, 'SIGNATURE', 'This signature does not authorize the quoted payment.');
}

export function createApp({ chain, store = createStore(), now = Date.now, webOrigin, staticDir, sponsorDailyLimit = SPONSOR_DAILY_DEFAULT } = {}) {
  if (!chain) throw new Error('createApp requires the QDay chain adapter.');
  if (!Number.isSafeInteger(sponsorDailyLimit) || sponsorDailyLimit < 1 || sponsorDailyLimit > 100) {
    throw new Error('DEMO_DAILY_BURSTS must be an integer from 1 to 100.');
  }
  const app = express();
  const { data, save } = store;
  const locks = new Map();
  const ticks = new Map();
  const retries = new Map();
  const buckets = new Map();
  const gateway = {
    ...chain.gateway,
    ratePerMinute: String(chain.gateway.ratePerMinute),
    maxCapPerSession: String(chain.gateway.maxCapPerSession),
  };
  const cap = BigInt(gateway.maxCapPerSession);
  const rate = BigInt(gateway.ratePerMinute);
  const price = costForSeconds(AGENT_SECONDS, rate);
  const canSponsor = chain.mode === 'live' && gateway.verified && Boolean(chain.sponsor) && price > 0n && price <= SPONSOR_MAX_PRICE && price <= cap;
  const status = () => ({
    mode: chain.mode, reason: chain.reason, gateway, meter: chain.meter,
    sponsorship: { available: canSponsor },
    policy: { sessionTimeoutSeconds: SESSION_TTL / 1000, speeds: SPEEDS, agentSeconds: AGENT_SECONDS, agentPrice: String(price) },
    network: { name: qday.name, chainId: qday.id, rpcUrl: qday.rpcUrls.default.http[0], explorer: EXPLORER, faucet: FAUCET },
    token: { address: TOKEN, symbol: TOKEN_SYMBOL, decimals: DECIMALS },
  });

  app.disable('x-powered-by');
  app.use('/api', (_request, response, next) => {
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  if (webOrigin) app.use('/api', cors({
    origin: webOrigin.split(',').map((item) => item.trim()),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-402-Proof', 'X-Edge-Pass'],
    exposedHeaders: BURST_HEADERS,
  }));
  app.use('/api', express.json({ limit: '8kb' }));

  function rateLimit(request) {
    const minute = Math.floor(now() / 60000);
    const key = request.ip;
    let bucket = buckets.get(key);
    if (!bucket || bucket.minute !== minute) {
      if (buckets.size >= 2048 && !bucket) throw problem(429, 'RATE_LIMIT', 'The gateway is busy. Try again in a minute.');
      bucket = { minute, count: 0 };
      buckets.set(key, bucket);
    }
    if (++bucket.count > 90) throw problem(429, 'RATE_LIMIT', 'Too many payment requests. Try again in a minute.');
  }
  function accepting() {
    if (chain.mode === 'unavailable') throw problem(503, 'CHAIN_UNAVAILABLE', chain.reason);
    if ((chain.mode === 'live' && !gateway.verified) || rate <= 0n || cap <= 0n) throw problem(503, 'GATEWAY_UNVERIFIED', 'There is no verified gateway accepting payments.');
  }
  function quoteBase(lifetime) {
    const createdAt = now();
    return {
      id: randomId(), createdAt, expiresAt: createdAt + lifetime, mode: chain.mode,
      chainId: qday.id, token: TOKEN, meter: chain.meter, gatewayId: gateway.id,
      recipient: gateway.recipient, ratePerMinute: gateway.ratePerMinute,
    };
  }
  function quoteExpired(quote) {
    return now() > quote.expiresAt + (quote.mode === 'live' ? LIVE_PROOF_GRACE : 0);
  }
  function exclusive(key, work) {
    if (locks.has(key)) throw problem(409, 'IN_PROGRESS', 'This request is already being processed. Try again shortly.');
    const run = Promise.resolve().then(work);
    locks.set(key, run);
    return run.finally(() => locks.delete(key));
  }
  function credential(purpose, record) {
    return createHmac('sha256', data.secret).update(`${purpose}:${record.id}:${record.quoteId}`).digest('hex');
  }
  function passFor(record) {
    const value = credential('edge-pass', record).slice(0, 24).toUpperCase();
    return `PLS-${value.slice(0, 8)}-${value.slice(8, 16)}-${value.slice(16)}`;
  }
  function findSession(id) {
    return typeof id === 'string' && TX_PATTERN.test(id) ? data.sessions[id.toLowerCase()] : null;
  }
  function sessionOf(request) {
    const record = findSession(request.params.id);
    const token = (request.get('authorization') ?? '').match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!record || !secretEqual(token, credential('session', record))) {
      throw problem(401, 'SESSION_ACCESS', 'A valid session credential is required.');
    }
    return record;
  }
  function secondsSoFar(record, at) {
    if (record.status !== 'active') return record.secondsUsed;
    const wallSeconds = Math.floor(Math.max(0, Math.min(at - record.startedAt, SESSION_TTL)) / 1000);
    const metered = BigInt(wallSeconds * record.speed);
    const capTime = secondsAtCap(record.depositAmount, record.ratePerMinute);
    return Number(metered < capTime ? metered : capTime);
  }
  function view(record) {
    const secondsUsed = secondsSoFar(record, now());
    const used = BigInt(record.charged ?? costForSeconds(secondsUsed, record.ratePerMinute, record.depositAmount));
    return {
      id: record.id, payer: record.payer, recipient: record.recipient, gatewayId: record.gatewayId, meter: record.meter,
      gatewayName: record.gatewayName, mode: record.mode, speed: record.speed, status: record.status,
      startedAt: record.startedAt, stoppedAt: record.stoppedAt ?? null, serverTime: now(),
      expiresAt: record.startedAt + SESSION_TTL, secondsUsed, ratePerMinute: record.ratePerMinute,
      depositAmount: record.depositAmount, used: String(used), remaining: String(BigInt(record.depositAmount) - used),
      openTxHash: record.openTxHash ?? null, txHash: record.txHash ?? record.settlement?.hash ?? null,
      explorerUrl: txLink(record.txHash ?? record.settlement?.hash),
      charged: record.charged ?? null, refunded: record.refunded ?? null,
      accessKey: record.status === 'active' ? passFor(record) : null,
      stopReason: record.stopReason ?? null, settlementError: record.settlementError ?? null,
    };
  }

  function stop(record, kind, reason, used = secondsSoFar(record, now())) {
    if (record.status !== 'active') return;
    record.stoppedAt = now();
    record.stopReason = reason;
    record.secondsUsed = kind === 'refund' ? 0 : used;
    ticks.delete(record.id);
    if (record.mode === 'dry-run') {
      const charged = costForSeconds(record.secondsUsed, record.ratePerMinute, record.depositAmount);
      record.status = kind === 'refund' ? 'refunded' : 'settled';
      record.charged = String(charged);
      record.refunded = String(BigInt(record.depositAmount) - charged);
    } else {
      record.status = kind === 'refund' ? 'refunding' : 'settling';
      record.settlement = { kind, hash: null };
    }
    save();
  }
  function checkMeter(record) {
    if (record.status !== 'active') return;
    const at = now();
    const last = ticks.get(record.id) ?? record.startedAt;
    if (at + 2000 < last) return stop(record, 'refund', 'clock-anomaly');
    ticks.set(record.id, Math.max(last, at));
    const used = secondsSoFar(record, at);
    if (BigInt(used) >= secondsAtCap(record.depositAmount, record.ratePerMinute)) return stop(record, 'settle', 'budget-cap', used);
    if (at >= record.startedAt + SESSION_TTL) return stop(record, 'settle', 'time-limit', used);
  }
  function finish(record, receipt) {
    Object.assign(record, {
      status: receipt.status, secondsUsed: receipt.secondsUsed, charged: receipt.charged,
      refunded: receipt.refunded, txHash: receipt.txHash ?? null, settlementError: null,
      stoppedAt: record.stoppedAt ?? now(),
    });
    delete record.settlement;
    retries.delete(record.id);
    ticks.delete(record.id);
    save();
  }
  function queueSettlement(record) {
    if (!record.settlement || now() < (retries.get(record.id) ?? 0)) return;
    const key = `settle:${record.id}`;
    if (locks.has(key)) return;
    return exclusive(key, async () => {
      try {
        const state = await chain.readSession(record.id, record);
        if (state.status === 2 || state.status === 3) {
          // A wallet can also close its own escrow directly onchain.
          let receipt = null;
          if (record.settlement.hash) {
            receipt = await chain.confirmSettlement(record.settlement.hash, record).catch(() => null);
          }
          finish(record, receipt ?? { ...state, status: state.status === 2 ? 'settled' : 'refunded' });
          return;
        }
        if (state.status !== 1) throw new Error('This session is not open on the configured contract.');
        if (!record.settlement.hash) {
          record.settlement.hash = await chain.sendSettlement(record, record.settlement.kind, record.secondsUsed);
          save();
        }
        const receipt = await chain.confirmSettlement(record.settlement.hash, record);
        finish(record, receipt);
      } catch (error) {
        if (error.code === 'TX_REVERTED') record.settlement.hash = null;
        const pending = error.status === 425;
        record.settlementError = pending ? null : 'The onchain close is not confirmed yet. The server will retry; your wallet can also request a refund.';
        retries.set(record.id, now() + (pending ? 2500 : 10000));
        save();
      }
    });
  }

  app.get(['/api/status', '/api/health'], (_request, response) => response.json(status()));

  let featuredCheck;
  let featuredCache;
  app.get('/api/sessions/featured', async (request, response) => {
    rateLimit(request);
    if (!featuredCache || now() >= featuredCache.until) {
      featuredCheck ??= (async () => {
        let source = 'saved';
        try {
          await chain.verifyFeaturedSession();
          source = 'live';
        } catch (error) {
          // Fall back only when the RPC could not answer. A conflicting result must not look verified.
          if (!['CHAIN_RPC', 'TX_PENDING'].includes(error.code)) throw error;
        }
        featuredCache = { source, until: now() + (source === 'live' ? 60_000 : 10_000) };
        return featuredCache;
      })().finally(() => { featuredCheck = null; });
      await featuredCheck;
    }
    response.json({ session: FEATURED_SESSION, source: featuredCache.source });
  });

  app.post('/api/sessions/quote', (request, response) => {
    rateLimit(request);
    accepting();
    const payer = addressOf(request.body?.payer);
    const deposit = amountOf(request.body?.maxBudget);
    const expectedRate = amountOf(request.body?.ratePerMinute);
    const speed = request.body?.speed;
    if (!deposit || deposit > cap) throw problem(400, 'BUDGET_CAP', `The deposit must be above zero and at most ${displayTusd(cap)} tUSD8.`);
    if (rate !== expectedRate) throw problem(409, 'RATE_CHANGED', `The verified gateway charges ${displayTusd(rate)} tUSD8/min. Review the rate and try again.`);
    if (!SPEEDS.includes(speed)) throw problem(400, 'SPEED', 'Choose 1×, 10×, or 60× before starting.');
    const quote = { ...quoteBase(HUMAN_QUOTE_TTL), payer, depositAmount: String(deposit), speed };
    data.sessionQuotes[quote.id] = { quote };
    save();
    response.status(201).json({ quote });
  });

  app.post('/api/sessions', async (request, response) => {
    rateLimit(request);
    const quoteId = hashOf(request.body?.quoteId);
    const item = data.sessionQuotes[quoteId];
    if (!item) throw problem(404, 'QUOTE_UNKNOWN', 'Request a new session quote.');
    await exclusive(`open:${quoteId}`, async () => {
      const { quote } = item;
      const txHash = quote.mode === 'live' ? hashOf(request.body?.txHash) : null;
      if (quote.mode === 'dry-run' && request.body?.txHash) throw problem(400, 'DRY_RUN_TX', 'Dry-run quotes do not accept onchain transactions.');
      await checkSignature(quote.payer, humanAuthorization(quote), request.body?.signature);
      if (item.sessionId) {
        const record = data.sessions[item.sessionId];
        if (record.openTxHash !== txHash) throw problem(409, 'QUOTE_USED', 'This quote has already opened another session.');
        checkMeter(record);
        return response.json({ session: view(record), credential: credential('session', record) });
      }
      if (quoteExpired(quote)) throw problem(410, 'QUOTE_EXPIRED', 'The session quote expired. Request a new one, or recover any deposit directly from your wallet.');
      const proof = quote.mode === 'live' ? await chain.verifyOpen(quote, txHash) : { sessionId: randomId() };
      const id = proof.sessionId.toLowerCase();
      if (data.sessions[id]) throw problem(409, 'SESSION_EXISTS', 'This escrow is already linked to a session.');
      const record = {
        id, quoteId, status: 'active', payer: quote.payer, recipient: quote.recipient, gatewayId: quote.gatewayId,
        meter: quote.meter, gatewayName: gateway.name, mode: quote.mode, speed: quote.speed, startedAt: now(),
        secondsUsed: 0, depositAmount: quote.depositAmount, ratePerMinute: quote.ratePerMinute,
        openTxHash: txHash, openBlock: proof.blockNumber === undefined ? null : String(proof.blockNumber),
      };
      data.sessions[id] = record;
      item.sessionId = id;
      save();
      response.status(201).json({ session: view(record), credential: credential('session', record) });
    });
  });

  app.get('/api/sessions/:id', async (request, response) => {
    const record = sessionOf(request);
    checkMeter(record);
    if (record.status === 'active' && record.mode === 'live' && now() >= (record.checkedOnchainAt ?? 0) + 7500) {
      record.checkedOnchainAt = now();
      const state = await chain.readSession(record.id, record).catch(() => null);
      // Never race a pending close; it owns receipt reconciliation.
      if (record.status === 'active' && (state?.status === 2 || state?.status === 3)) {
        finish(record, { ...state, status: state.status === 2 ? 'settled' : 'refunded' });
      }
    }
    response.json({ session: view(record) });
  });

  app.post('/api/sessions/:id/:action', (request, response) => {
    const record = sessionOf(request);
    const action = request.params.action;
    if (!['settle', 'kill'].includes(action)) throw problem(404, 'ACTION', 'Unknown session action.');
    if (action === 'kill') stop(record, 'refund', 'kill-switch');
    else {
      checkMeter(record);
      stop(record, 'settle', 'ended');
    }
    void queueSettlement(record)?.catch((error) => console.error('Pulse402 settlement:', error.message));
    response.status(CLOSED.has(record.status) ? 200 : 202).json({ session: view(record) });
  });

  app.get('/api/edge-access', async (request, response) => {
    const record = findSession(request.query.session);
    if (record) checkMeter(record);
    const forbidden = () => problem(403, 'EDGE_PASS', 'An active edge access pass is required.');
    if (!record || record.status !== 'active' || !secretEqual(request.get('x-edge-pass'), passFor(record))) throw forbidden();
    if (record.mode === 'live') {
      const state = await chain.readSession(record.id, record);
      checkMeter(record);
      if (state.status !== 1) {
        if (record.status === 'active' && (state.status === 2 || state.status === 3)) finish(record, { ...state, status: state.status === 2 ? 'settled' : 'refunded' });
        throw forbidden();
      }
      if (record.status !== 'active') throw forbidden();
    }
    response.json({ access: 'granted', gateway: record.gatewayName, sessionId: record.id, mode: record.mode, simulatedWifi: true });
  });

  app.post('/api/edge-compute/sponsor', async (request, response) => {
    rateLimit(request);
    const id = hashOf(request.body?.quoteId);
    const budget = amountOf(request.body?.maxBudget);
    const entry = data.challenges[id];
    if (!entry || quoteExpired(entry.quote)) throw problem(410, 'CHALLENGE_EXPIRED', 'This price quote expired. Run a new burst to get a fresh quote.');
    const { quote } = entry;
    const prior = entry.sponsorship;
    if (prior) {
      if (prior.maxBudget !== String(budget)) throw problem(409, 'SPONSOR_BUDGET', 'Use the original spending cap to check this burst.');
      if (prior.proof) return response.json({ proof: prior.proof });
      if (locks.has(`burst:${id}`)) throw problem(425, 'SPONSOR_PENDING', 'The guest wallet is still working on this payment. Check the same burst shortly.');
      if (prior.state === 'failed') throw problem(503, 'SPONSOR_FAILED', 'The guest wallet could not send this payment. Try again or pay with your own wallet.');
      throw problem(409, 'SPONSOR_UNCERTAIN', 'The gateway cannot tell if this payment was sent. It will not repeat that charge.');
    }
    if (request.body?.checkOnly === true) throw problem(409, 'SPONSOR_NOT_SENT', 'No guest payment is on file for this quote. You can run a new burst.');
    if (entry.used || quote.mode !== 'live' || chain.mode !== 'live' || !canSponsor) {
      throw problem(503, 'SPONSOR_UNAVAILABLE', 'Guest payments are not available. You can still connect a wallet to pay yourself when the gateway is live.');
    }
    if (now() >= quote.expiresAt) throw problem(410, 'CHALLENGE_EXPIRED', 'This price quote expired. Run a new burst to get a fresh quote.');
    const quotedPrice = BigInt(quote.price);
    if (quotedPrice <= 0n || quotedPrice > SPONSOR_MAX_PRICE) throw problem(503, 'SPONSOR_UNAVAILABLE', 'The guest wallet cannot cover this price. Connect a wallet to pay yourself.');
    if (budget < quotedPrice || budget > BigInt(quote.sessionCap)) {
      throw problem(400, 'BUDGET_CAP', 'The spending cap must cover the quoted price and stay within the gateway’s limit.');
    }
    if (locks.has('sponsor-wallet')) throw problem(429, 'SPONSOR_BUSY', 'The guest wallet is paying for another burst. Try again in a moment.');

    await exclusive(`burst:${id}`, () => exclusive('sponsor-wallet', async () => {
      // Reserve an attempt before any write, including a possible token approval. A restart
      // cannot reset the daily limit or send another transaction for an ambiguous attempt.
      const day = Math.floor(now() / UTC_DAY_MS);
      if (!data.sponsorUsage || day > data.sponsorUsage.day) data.sponsorUsage = { day, attempts: 0 };
      if (data.sponsorUsage.attempts >= sponsorDailyLimit) {
        throw problem(429, 'SPONSOR_LIMIT', 'Today’s guest payments are used up. Connect a wallet to pay yourself, or try again tomorrow (UTC).');
      }
      const attempt = entry.sponsorship = { maxBudget: String(budget), state: 'sending' };
      data.sponsorUsage.attempts += 1;
      save();
      const abort = new AbortController();
      response.once('close', () => { if (!response.writableEnded) abort.abort(); });
      let submitting = false;
      const payer = chain.sponsor.address;
      try {
        const signature = await chain.sponsor.signMessage(agentAuthorization(quote, payer, budget));
        const txHash = await chain.sponsor.pay(quote, budget, ({ stage }) => { if (stage === 'submitting') submitting = true; }, abort.signal);
        attempt.proof = { quoteId: id, payer, maxBudget: String(budget), signature, txHash: hashOf(txHash) };
        save();
      } catch (error) {
        attempt.state = submitting ? 'uncertain' : 'failed';
        save();
        if (error.code === 'SPONSOR_UNFUNDED') throw error;
        if (submitting) throw problem(503, 'SPONSOR_UNCERTAIN', 'The gateway cannot tell if this payment was sent. It will not repeat that charge.');
        throw problem(503, 'SPONSOR_FAILED', 'The guest wallet could not send this payment. Try again or pay with your own wallet.');
      }
      response.json({ proof: attempt.proof });
    }));
  });

  app.head('/api/edge-compute', (_request, response) => response.set('Allow', 'GET').status(405).end());
  app.get('/api/edge-compute', async (request, response) => {
    rateLimit(request);
    const proofHeader = request.get('x-402-proof');
    if (!proofHeader) {
      accepting();
      if (price <= 0n || price > cap) throw problem(503, 'EDGE_RATE', 'This gateway cannot price the edge burst within its session cap.');
      const quote = { ...quoteBase(BURST_TTL), price: String(price), sessionCap: String(cap), secondsUsed: AGENT_SECONDS };
      data.challenges[quote.id] = { quote, used: false };
      save();
      return response.status(402).set({
        'x-402-price': displayTusd(quote.price), 'x-402-token': TOKEN, 'x-402-recipient': quote.recipient,
        'x-402-session-cap': displayTusd(quote.sessionCap), 'x-402-challenge': quote.id,
        'x-402-mode': quote.mode, 'x-402-chain-id': String(qday.id),
      }).json({ error: 'Payment Required', resource: 'GET /api/edge-compute', quote });
    }
    let proof;
    try {
      if (!/^[\w-]{1,1800}$/.test(proofHeader)) throw new Error('encoding');
      proof = JSON.parse(Buffer.from(proofHeader, 'base64url').toString('utf8'));
      if (!proof || typeof proof !== 'object' || Array.isArray(proof)) throw new Error('shape');
    } catch {
      throw problem(400, 'PROOF_FORMAT', 'Encode the payment proof as base64url JSON.');
    }
    const challengeId = hashOf(proof.quoteId);
    const entry = data.challenges[challengeId];
    if (!entry || quoteExpired(entry.quote)) throw problem(410, 'CHALLENGE_EXPIRED', 'The HTTP 402 challenge is unknown or expired. Request a fresh quote.');
    await exclusive(`burst:${challengeId}`, async () => {
      const sponsored = entry.sponsorship?.proof;
      const sameProof = sponsored && ['payer', 'maxBudget', 'signature', 'txHash'].every((field) => proof[field] === sponsored[field]);
      // Only the exact sponsored proof may retrieve an existing result after a lost response.
      // Self-paid proofs keep the original one-time consumption rule.
      if (entry.used) {
        if (sameProof && entry.sponsorship.result) return response.json(entry.sponsorship.result);
        throw problem(409, 'PROOF_REPLAY', 'This challenge has already delivered its compute output.');
      }
      if (entry.sponsorship && !sameProof) throw problem(409, 'SPONSORED_QUOTE', 'This quote is reserved for its guest payment. Request a new quote to pay yourself.');
      const { quote } = entry;
      const payer = addressOf(proof.payer);
      const budget = amountOf(proof.maxBudget);
      if (budget < BigInt(quote.price) || budget > BigInt(quote.sessionCap)) {
        throw problem(400, 'BUDGET_CAP', 'The signed budget must cover the price and stay within the gateway cap.');
      }
      await checkSignature(payer, agentAuthorization(quote, payer, budget), proof.signature);
      const txHash = quote.mode === 'live' ? hashOf(proof.txHash) : null;
      if (quote.mode === 'live') await chain.verifyBurst(quote, payer, budget, txHash);
      else if (proof.txHash) throw problem(400, 'DRY_RUN_TX', 'Dry-run quotes do not accept onchain transactions.');
      const checksum = createHash('sha256').update(`pulse402-edge-burst\n${challengeId}\n${payer.toLowerCase()}`).digest('hex');
      const result = {
        ok: true, mode: quote.mode, gatewayId: quote.gatewayId,
        compute: { task: 'edge-checksum', algorithm: 'SHA-256', digest: checksum, units: 1 },
        payment: { payer, recipient: quote.recipient, charged: quote.price, maxBudget: String(budget), secondsUsed: quote.secondsUsed, token: TOKEN, txHash, explorerUrl: txLink(txHash) },
      };
      entry.used = true;
      if (sameProof) entry.sponsorship.result = result;
      save();
      response.json(result);
    });
  });

  app.use('/api', (_request, response) => response.status(404).json({ code: 'NOT_FOUND', error: 'API route not found.' }));
  if (staticDir) app.use(express.static(staticDir));
  app.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    const code = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (code === 500) console.error('Pulse402:', error.message);
    const message = code === 500 ? 'The gateway could not complete this request.' : error.type === 'entity.parse.failed' ? 'Use valid JSON.' : error.message;
    return response.status(code).json({ code: typeof error.code === 'string' ? error.code : 'REQUEST_FAILED', error: message });
  });

  let maintenanceAt = 0;
  function sweep() {
    const work = [];
    for (const record of Object.values(data.sessions)) {
      checkMeter(record);
      const task = queueSettlement(record);
      if (task) work.push(task);
    }
    const at = now();
    if (at - maintenanceAt >= 60_000) {
      maintenanceAt = at;
      let dirty = false;
      for (const list of [data.sessionQuotes, data.challenges]) {
        for (const [id, entry] of Object.entries(list)) {
          if (quoteExpired(entry.quote)) { delete list[id]; dirty = true; }
        }
      }
      for (const [id, row] of buckets) if (row.minute !== Math.floor(at / 60000)) buckets.delete(id);
      if (dirty) save();
    }
    return Promise.all(work);
  }
  return { app, sweep };
}

async function main() {
  const config = JSON.parse(readFileSync(new URL('./contract-config.json', import.meta.url), 'utf8'));
  const chain = await createChain({ config });
  const store = createStore(resolve(root, process.env.PULSE_STORE_FILE || 'server/data/pulse402.json'));
  const staticDir = resolve(root, 'web/dist');
  const { app, sweep } = createApp({
    chain, store, webOrigin: process.env.WEB_ORIGIN,
    staticDir: existsSync(staticDir) ? staticDir : null,
    sponsorDailyLimit: Number(process.env.DEMO_DAILY_BURSTS || SPONSOR_DAILY_DEFAULT),
  });
  const port = Number(process.env.PORT || 4020);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
  const listen = app.listen(port, '0.0.0.0', () => {
    console.info(`Pulse402 listening on http://localhost:${port} (${chain.mode})`);
    console.info(chain.reason);
  });
  const timer = setInterval(() => sweep().catch((error) => console.error('Pulse402 meter:', error.message)), 1000);
  timer.unref();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    clearInterval(timer);
    listen.close();
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main().catch((error) => { console.error(`Pulse402 startup: ${error.message}`); process.exitCode = 1; });
}
