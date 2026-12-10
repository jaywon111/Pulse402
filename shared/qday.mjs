import { defineChain, formatUnits, getAddress, parseAbi, parseUnits } from 'viem';

export const qday = defineChain({
  id: 44005,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'Test QDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc-test.qday.info'] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: 'https://explorer-test.qday.info' } },
  testnet: true,
});
export const EXPLORER = qday.blockExplorers.default.url;
export const FAUCET = 'https://faucet.qday.info';
export const TOKEN = getAddress('0x456569838f1d43009a91eba4263147afd7233483');
export const TOKEN_SYMBOL = 'tUSD8';
export const DECIMALS = 6;
export const TOKEN_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
]);
export const DEFAULT_GATEWAY = Object.freeze({
  name: 'Abuja-Edge-Node-01',
  verifiedBadge: 'Abuja-Edge-Node-01 · Verified Host',
  ratePerMinute: 100_000n,
  maxCapPerSession: 5_000_000n,
});
export const AGENT_SECONDS = 15;
export const SPEEDS = Object.freeze([1, 10, 60]);
export const MAX_UNITS = (1n << 96n) - 1n;
export const TX_PATTERN = /^0x[0-9a-f]{64}$/i;

export function keyOf(value) {
  const raw = String(value ?? '').trim().replace(/^0x/i, '');
  return /^[0-9a-f]{64}$/i.test(raw) && !/^0+$/.test(raw) ? `0x${raw}` : null;
}

export function unitsOf(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,28})$/.test(value)) throw new Error('Expected integer tUSD8 base units.');
  const amount = BigInt(value);
  if (amount > MAX_UNITS) throw new Error('Amount exceeds the supported tUSD8 range.');
  return amount;
}

export function parseTusd(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,20})(?:\.\d{1,6})?$/.test(value.trim())) {
    throw new Error('Enter a positive amount with up to six decimal places.');
  }
  const amount = parseUnits(value.trim(), DECIMALS);
  if (!amount || amount > MAX_UNITS) throw new Error('Enter a positive tUSD8 amount within range.');
  return amount;
}

export function displayTusd(units, minDecimals = 2) {
  const [whole, fractional = ''] = formatUnits(BigInt(units ?? 0), DECIMALS).split('.');
  const fraction = fractional.padEnd(minDecimals, '0');
  return fraction ? `${whole}.${fraction}` : whole;
}

export function costForSeconds(seconds, rate, cap) {
  const cost = BigInt(seconds) * BigInt(rate) / 60n;
  return cap !== undefined && cost > BigInt(cap) ? BigInt(cap) : cost;
}

export function secondsAtCap(deposit, rate) {
  return (BigInt(deposit) * 60n + BigInt(rate) - 1n) / BigInt(rate);
}

function terms(quote, payer) {
  return [
    `Network: ${qday.name} (${qday.id})`, `Mode: ${quote.mode}`,
    `Payer: ${payer.toLowerCase()}`, `Token: ${TOKEN.toLowerCase()}`,
    `Payee: ${quote.recipient.toLowerCase()}`, `Gateway ID: ${quote.gatewayId.toLowerCase()}`,
    `Meter: ${quote.meter?.toLowerCase() ?? 'none (dry run)'}`,
    `Rate: ${quote.ratePerMinute} base units/minute`, `Quote: ${quote.id}`,
    `Expires: ${new Date(quote.expiresAt).toISOString()}`,
  ];
}

export function humanAuthorization(quote) {
  return [
    'Pulse402 · Authorize a workspace session', ...terms(quote, quote.payer),
    `Maximum deposit: ${displayTusd(quote.depositAmount)} ${TOKEN_SYMBOL} (${quote.depositAmount} base units)`,
    `Metered seconds per wall-clock second: ${quote.speed}`, 'This signature alone does not transfer tokens.',
  ].join('\n');
}

export function agentAuthorization(quote, payer, maxBudget) {
  return [
    'Pulse402 · Authorize one HTTP 402 edge burst', ...terms(quote, payer),
    'Resource: GET /api/edge-compute', `Duration: ${quote.secondsUsed} seconds`,
    `Price: ${quote.price} base units`, `Gateway cap: ${quote.sessionCap} base units`,
    `Maximum budget: ${BigInt(maxBudget)} base units`, 'This signature alone does not transfer tokens.',
  ].join('\n');
}

export function txLink(hash) {
  return TX_PATTERN.test(hash ?? '') ? `${EXPLORER}/tx/${hash}` : null;
}
