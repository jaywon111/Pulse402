import {
  agentAuthorization, costForSeconds, displayTusd, qday, TOKEN, TX_PATTERN, unitsOf,
} from './qday.mjs';

export const PAYMENT_HEADERS = ['x-402-price', 'x-402-token', 'x-402-recipient', 'x-402-session-cap', 'x-402-challenge', 'x-402-mode', 'x-402-chain-id'];

export function makeApi(base = '', fetcher = globalThis.fetch) {
  return async function request(path, options = {}) {
    const { body, headers, signal, method = body === undefined ? 'GET' : 'POST', allow402 = false } = options;
    const response = await fetcher(`${base.replace(/\/$/, '')}${path}`, {
      method, signal, cache: 'no-store', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    if (!data || (!response.ok && !(allow402 && response.status === 402))) {
      throw Object.assign(new Error(data?.error ?? `Gateway returned HTTP ${response.status}.`), { status: response.status, code: data?.code });
    }
    return { status: response.status, headers: response.headers, data };
  };
}

export const bearer = (credential) => ({ Authorization: `Bearer ${credential}` });
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

export function checkSharedTerms(quote, status) {
  if (!quote || !status?.gateway || !['live', 'dry-run'].includes(status.mode) || (status.mode === 'live' && !status.gateway.verified) || quote.mode !== status.mode || quote.chainId !== qday.id ||
      !same(quote.token, TOKEN) || !same(quote.recipient, status.gateway.recipient) || !same(quote.gatewayId, status.gateway.id) ||
      !(quote.meter === null && status.meter === null || same(quote.meter, status.meter)) || quote.ratePerMinute !== status.gateway.ratePerMinute ||
      !TX_PATTERN.test(quote.id) || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= Date.now()) {
    throw new Error('The quote does not match the verified gateway. Refresh before approving a payment.');
  }
}

function proofHeader(value) {
  return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function retryPending(work, { signal, attempts = 10 } = {}) {
  for (let i = 0; ; i += 1) {
    try { return await work(); }
    catch (error) {
      if (i + 1 >= attempts || error.status !== 425) throw error;
      if (signal?.aborted) throw signal.reason;
      await new Promise((resolve) => setTimeout(resolve, 1800));
    }
    if (signal?.aborted) throw signal.reason;
  }
}

export async function submitBurstProof({ api, proof, onEvent = () => {}, signal }) {
  onEvent({ phase: 'retry', title: 'Retrying with payment proof', detail: 'GET /api/edge-compute · x-402-proof attached' });
  const { data } = await retryPending(() => api('/api/edge-compute', { headers: { 'x-402-proof': proofHeader(proof) }, signal }), { signal });
  if (!data.ok || !data.compute?.digest || !data.payment) throw new Error('The gateway did not return a compute receipt.');
  onEvent({ phase: 'done', title: 'Compute output received', detail: 'HTTP 200 OK', status: 200 });
  return data;
}

export async function runAgent({ api, status, wallet, maxBudget, config, onEvent = () => {}, onProof = () => {}, signal }) {
  const budget = BigInt(maxBudget);
  if (!budget) throw new Error('Enter a positive agent budget.');
  onEvent({ phase: 'request', title: 'Calling the edge gateway', detail: 'GET /api/edge-compute · no payment yet' });
  const response = await api('/api/edge-compute', { allow402: true, signal });
  if (response.status !== 402) throw new Error('Expected HTTP 402 from the unpaid request.');
  const headers = Object.fromEntries(PAYMENT_HEADERS.map((name) => [name, response.headers.get(name)]));
  onEvent({ phase: 'challenge', title: 'Payment Required', detail: 'HTTP 402 · payment terms received', status: 402, headers });
  const { quote } = response.data;
  checkSharedTerms(quote, status);
  const price = unitsOf(quote.price);
  const cap = unitsOf(quote.sessionCap);
  if (String(cap) !== status.gateway.maxCapPerSession || quote.secondsUsed !== status.policy.agentSeconds || price <= 0n ||
      price !== costForSeconds(quote.secondsUsed, quote.ratePerMinute) || String(price) !== status.policy.agentPrice ||
      !same(headers['x-402-recipient'], quote.recipient) || !same(headers['x-402-token'], TOKEN) || !same(headers['x-402-challenge'], quote.id) ||
      headers['x-402-price'] !== displayTusd(price) || headers['x-402-session-cap'] !== displayTusd(cap) ||
      headers['x-402-chain-id'] !== String(qday.id) || headers['x-402-mode'] !== quote.mode) {
    throw new Error('The HTTP 402 headers and signed quote do not agree. No payment was sent.');
  }
  if (budget < price || budget > cap) throw new Error(`The quote costs ${displayTusd(price)} tUSD8. Your cap must cover it and stay below or at ${displayTusd(cap)} tUSD8.`);
  if (signal?.aborted) throw signal.reason;
  onEvent({ phase: 'authorize', title: 'Authorizing within cap', detail: `${displayTusd(price)} tUSD8 quoted · ${displayTusd(budget)} tUSD8 max` });
  const signature = await wallet.signMessage(agentAuthorization(quote, wallet.address, budget));
  const proof = { quoteId: quote.id, payer: wallet.address, maxBudget: String(budget), signature };
  if (signal?.aborted) throw signal.reason;
  if (quote.mode === 'live') {
    const txHash = await wallet.payBurst(quote, budget, config, ({ stage, hash }) => {
      if (stage === 'submitted') onProof({ ...proof, txHash: hash });
      onEvent({ phase: 'payment', title: stage === 'submitted' ? 'Payment submitted on Aevum' : 'Preparing onchain payment', detail: hash ?? stage, hash, stage });
    }, signal);
    proof.txHash = txHash;
  } else {
    onEvent({ phase: 'payment', title: 'Dry-run authorization signed', detail: 'The signature is real. No tokens moved.' });
  }
  onProof(proof);
  if (signal?.aborted) throw signal.reason;
  const result = await submitBurstProof({ api, proof, onEvent, signal });
  if (result.mode !== quote.mode || result.payment.charged !== quote.price || result.payment.txHash !== (proof.txHash ?? null)) {
    throw new Error('The compute receipt does not match the authorized payment.');
  }
  onProof(null);
  return result;
}
