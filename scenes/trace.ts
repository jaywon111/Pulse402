import type { Page, Request, Response } from '@playwright/test';
import {
  AGENT_BUDGET, AGENT_PRICE, AGENT_SECONDS, CHAIN_ID, isHash, METER,
  requireProof, sameHex, SITE, TOKEN, txLink, verifyBurstTx, WI_FI_SESSION,
} from './aevum.ts';

const EDGE = '/api/edge-compute';

function isResponse(response: Response, path: string, method: string, status: number) {
  const { origin, pathname } = new URL(response.url());
  return origin === SITE && pathname === path && response.request().method() === method && response.status() === status;
}

// Use actual response observers, not route.fulfill or replacements for the gateway.
// Start all three observers before the one click. The API, not this scene, handles
// pending-transaction retries; the scene never asks it to send another payment.
export function observeBurst(page: Page) {
  const options = { timeout: 22_000 };
  const quote = page.waitForResponse((res) => isResponse(res, EDGE, 'GET', 402), options).then(async (res) => {
    const { quote: q } = await res.json();
    const headers = res.headers();
    requireProof(isHash(q?.id) && sameHex(q.gatewayId, WI_FI_SESSION.gatewayId) && sameHex(q.meter, METER) &&
      sameHex(q.token, TOKEN) && q.chainId === CHAIN_ID && q.mode === 'live' && q.secondsUsed === AGENT_SECONDS &&
      q.price === AGENT_PRICE && BigInt(q.sessionCap) >= BigInt(AGENT_BUDGET) && sameHex(q.recipient, WI_FI_SESSION.recipient),
    'The browser did not receive a live quote for the expected Aevum deployment and cap.');
    requireProof(headers['x-402-price'] === '0.025' && sameHex(headers['x-402-token'], TOKEN) &&
      sameHex(headers['x-402-challenge'], q.id) && sameHex(headers['x-402-recipient'], WI_FI_SESSION.recipient) &&
      headers['x-402-mode'] === 'live' && headers['x-402-chain-id'] === String(CHAIN_ID) && headers['x-402-session-cap'],
    'Live HTTP 402 headers did not match the quoted price, challenge and payee.');
    return { id: q.id, headers: Object.fromEntries(Object.entries(headers).filter(([key]) => key.startsWith('x-402-'))) };
  });
  const payment = page.waitForResponse((res) => isResponse(res, `${EDGE}/sponsor`, 'POST', 200), options).then(async (res) => {
    const { proof } = await res.json();
    const { id } = await quote;
    requireProof(isHash(proof?.txHash) && sameHex(proof.quoteId, id) && proof.maxBudget === AGENT_BUDGET,
      'The guest payment proof did not match the new quote and signed cap.');
    return { hash: proof.txHash, payer: proof.payer }; // Never save or log the authorization signature.
  });
  const diagnostics: string[] = [];
  const record = (request: Request, outcome: string) => {
    const { origin, pathname } = new URL(request.url());
    if (origin === SITE && (pathname === EDGE || pathname === `${EDGE}/sponsor`)) {
      diagnostics.push(`${request.method()} ${pathname}: ${outcome}`);
    }
  };
  const onResponse = (res: Response) => {
    if (res.status() !== 200) record(res.request(), `HTTP ${res.status()}`);
  };
  const onRequestFailed = (request: Request) => {
    record(request, `request failed (${request.failure()?.errorText ?? 'unknown error'})`);
  };
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  const resultResponse = page.waitForResponse((res) => isResponse(res, EDGE, 'GET', 200), { timeout: 75_000 })
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === 'TimeoutError') {
        console.warn(`[live burst] Timed out waiting for GET ${EDGE} HTTP 200. ` +
          `Non-200 responses / failed requests: ${diagnostics.join('; ') || 'none'}`);
      }
      throw error;
    })
    .finally(() => {
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
    });
  const result = resultResponse.then(async (res) => {
    const { id, headers } = await quote;
    const { hash, payer } = await payment;
    const { mode, ok, payment: receipt, compute, gatewayId } = await res.json();
    requireProof(Boolean(await res.request().headerValue('x-402-proof')) && ok === true && mode === 'live' &&
      sameHex(gatewayId, WI_FI_SESSION.gatewayId) && sameHex(receipt?.payer, payer) && sameHex(receipt?.token, TOKEN) &&
      sameHex(receipt?.recipient, WI_FI_SESSION.recipient) && receipt?.charged === AGENT_PRICE && receipt?.maxBudget === AGENT_BUDGET &&
      receipt?.secondsUsed === AGENT_SECONDS && sameHex(receipt?.txHash, hash) && receipt?.explorerUrl === txLink(hash) &&
      compute?.task === 'edge-checksum' && /^[a-f0-9]{64}$/i.test(compute?.digest ?? ''),
    'The HTTP 200 result did not match the live payment or did not contain compute output.');
    await verifyBurstTx({ challenge: id, hash, payer });
    return { quoteId: id, headers, txHash: hash, explorerUrl: txLink(hash), digest: compute.digest as string };
  });
  // The direction may be waiting for a camera move when a network assertion fails.
  void quote.catch(() => undefined);
  void payment.catch(() => undefined);
  void result.catch(() => undefined);
  return { quote, result };
}
