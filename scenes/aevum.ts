import { createPublicClient, http, isAddress, parseAbi, parseEventLogs, type Address, type Hash, type Hex, type TransactionReceipt } from 'viem';

// Public Aevum evidence for the historical Wi-Fi session shown in the film.
export const SITE = 'https://pulse402-ten.vercel.app';
export const RPC = 'https://rpc-test.qday.info';
export const EXPLORER = 'https://explorer-test.qday.info';
export const CHAIN_ID = 44005;
export const CHAIN_HEX = '0xabe5';
export const TOKEN = '0x456569838f1d43009A91ebA4263147Afd7233483';
export const METER = '0x371f76305A319a52792c2089C72A9ee6bfE9597d';

export const WI_FI_SESSION = {
  id: '0xa67cde26e329bffd29913bb77aeb03521289dc86033d0dab3b3ed1b90e3880c7',
  payer: '0xfeeE587CB443CB467545C76171c99d28851058Da',
  gatewayId: '0xc18d53904f6686bb9092ec1e5535fd925c15429fbe1eacc4766c00771087ee4f',
  gateway: 'Abuja-Edge-Node-01',
  recipient: '0xA9D9a3Ea396bC316F059DaDD82E9EdEF425429D9',
  ratePerMinute: '100000',
  deposit: '500000',
  charged: '300000',
  refunded: '200000',
  secondsUsed: 180,
  approvalTx: '0x367708fd805c0ca32621210e5ce33b7147a00419118099d3d7f7d5397020b23e',
  openTx: '0x7f56857789224e591af3dc0c02a99923fbc8717f847f66911ea7a799cf0ac1cf',
  settleTx: '0xb0963ec7f3f7409b85886290be70736f08698b3c0148baa53c9290d5951842be',
} as const;


const tokenEvents = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
]);
const meterEvents = parseAbi([
  'event SessionOpened(bytes32 indexed sessionId, bytes32 indexed gatewayId, address indexed payer, uint256 depositAmount, uint256 ratePerMinute, uint256 openedAt, uint8 speed)',
  'event SessionSettled(bytes32 indexed sessionId, address indexed payer, address indexed recipient, uint256 secondsUsed, uint256 charged, uint256 refunded)',
  'event BurstPaid(bytes32 indexed challengeId, bytes32 indexed gatewayId, address indexed payer, address recipient, uint256 secondsUsed, uint256 charged, uint256 maxBudget)',
]);
const chain = createPublicClient({ transport: http(RPC, { timeout: 6500, retryCount: 1 }) });
const word = (value: bigint) => value.toString(16).padStart(64, '0');
export const APPROVAL_DATA: Hex = `0x095ea7b3${METER.slice(2).toLowerCase().padStart(64, '0')}${word(BigInt(WI_FI_SESSION.deposit))}`;
export const AGENT_BUDGET = '100000'; // 0.10 tUSD8; quote is 0.025.
export const AGENT_PRICE = '25000';
export const AGENT_SECONDS = 15;
export const txLink = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const sameHex = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export const isHash = (value: unknown): value is Hash => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);

export function requireProof(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function confirmedReceipt(hash: Hash, to: Address) {
  const receipt = await chain.getTransactionReceipt({ hash });
  requireProof(receipt.status === 'success' && sameHex(receipt.transactionHash, hash) && sameHex(receipt.to, to),
    `Expected a successful Aevum receipt at ${txLink(hash)}.`);
  return receipt;
}

function hasTransfer(receipt: TransactionReceipt, from: Address, to: Address, value: string) {
  return parseEventLogs({ abi: tokenEvents, eventName: 'Transfer', logs: receipt.logs }).some((entry) =>
    sameHex(entry.address, TOKEN) && sameHex(entry.args.from, from) && sameHex(entry.args.to, to) && entry.args.value === BigInt(value));
}

export async function verifyHistoricalProof() {
  requireProof(await chain.getChainId() === CHAIN_ID, 'The RPC did not identify itself as QDay Aevum Testnet (44005).');
  const s = WI_FI_SESSION;
  const [approval, approvalTx, opened, settled] = await Promise.all([
    confirmedReceipt(s.approvalTx, TOKEN), chain.getTransaction({ hash: s.approvalTx }),
    confirmedReceipt(s.openTx, METER), confirmedReceipt(s.settleTx, METER),
  ]);
  const approvals = parseEventLogs({ abi: tokenEvents, eventName: 'Approval', logs: approval.logs });
  requireProof(sameHex(approvalTx.from, s.payer) && sameHex(approvalTx.input, APPROVAL_DATA) && approval.blockNumber <= opened.blockNumber &&
    approvals.some(({ address, args }) => sameHex(address, TOKEN) && sameHex(args.owner, s.payer) &&
      sameHex(args.spender, METER) && args.value === BigInt(s.deposit)), 'The archived tUSD8 approval did not match the requested wallet, token, meter and amount.');
  const openedEvents = parseEventLogs({ abi: meterEvents, eventName: 'SessionOpened', logs: opened.logs });
  requireProof(openedEvents.some(({ address, args }) => sameHex(address, METER) && sameHex(args.sessionId, s.id) &&
    sameHex(args.payer, s.payer) && sameHex(args.gatewayId, s.gatewayId) && args.depositAmount === BigInt(s.deposit) &&
    args.ratePerMinute === BigInt(s.ratePerMinute)) && hasTransfer(opened, s.payer, METER, s.deposit), 'The archived deposit did not match the opening event and token transfer.');
  const settledEvents = parseEventLogs({ abi: meterEvents, eventName: 'SessionSettled', logs: settled.logs });
  requireProof(settled.blockNumber >= opened.blockNumber && settledEvents.some(({ address, args }) => sameHex(address, METER) &&
    sameHex(args.sessionId, s.id) && sameHex(args.payer, s.payer) && sameHex(args.recipient, s.recipient) &&
    args.secondsUsed === BigInt(s.secondsUsed) && args.charged === BigInt(s.charged) && args.refunded === BigInt(s.refunded)) &&
    hasTransfer(settled, METER, s.recipient, s.charged) && hasTransfer(settled, METER, s.payer, s.refunded), 'The archived settlement did not match the metered time, charge and refund transfers.');
}

export async function verifyBurstTx({ challenge, hash, payer }: { challenge: Hash; hash: Hash; payer: Address }) {
  requireProof(isAddress(payer, { strict: false }) && !sameHex(payer, METER) && !sameHex(payer, WI_FI_SESSION.recipient), 'The paid burst payer must be a valid non-contract, non-recipient address.');
  const receipt = await confirmedReceipt(hash, METER);
  const events = parseEventLogs({ abi: meterEvents, eventName: 'BurstPaid', logs: receipt.logs });
  requireProof(events.some(({ address, args }) => sameHex(address, METER) && sameHex(args.challengeId, challenge) &&
    sameHex(args.gatewayId, WI_FI_SESSION.gatewayId) && sameHex(args.payer, payer) && sameHex(args.recipient, WI_FI_SESSION.recipient) &&
    args.secondsUsed === BigInt(AGENT_SECONDS) && args.charged === BigInt(AGENT_PRICE) && args.maxBudget === BigInt(AGENT_BUDGET)) &&
    hasTransfer(receipt, payer, WI_FI_SESSION.recipient, AGENT_PRICE), 'The live burst receipt did not match the 402 quote and the tUSD8 transfer.');
}

export async function preflightSite() {
  const get = async (path: string) => {
    const url = new URL(path, SITE);
    url.searchParams.set('studio', `walkthrough-${Date.now()}`);
    return fetch(url, {
      cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(16000),
    });
  };
  const statusResponse = await get('/api/status');
  requireProof(statusResponse.ok, `The deployed /api/status returned HTTP ${statusResponse.status}.`);
  const status = await statusResponse.json();
  requireProof(status.mode === 'live' && status.network?.chainId === CHAIN_ID && sameHex(status.meter, METER) && sameHex(status.token?.address, TOKEN) &&
    status.token?.decimals === 6 && status.gateway?.verified && sameHex(status.gateway.id, WI_FI_SESSION.gatewayId) &&
    sameHex(status.gateway.recipient, WI_FI_SESSION.recipient) && status.gateway.name === WI_FI_SESSION.gateway &&
    status.gateway.ratePerMinute === WI_FI_SESSION.ratePerMinute, 'The deployed site is not live on the pinned Aevum meter and approved gateway.');
  requireProof(status.sponsorship?.available === true,
    'The deployment does not advertise live guest payments. Deploy the guest-enabled Pulse402 revision and fund its server-only demo wallet before filming.');
  requireProof(status.policy?.agentPrice === AGENT_PRICE && status.policy?.agentSeconds === AGENT_SECONDS, 'The live burst price or duration changed; review the scene and spending cap before filming.');
  const featured = await get('/api/sessions/featured');
  requireProof(featured.ok, `The deployed historic session endpoint returned HTTP ${featured.status}. Deploy the guest-enabled Pulse402 revision before filming.`);
  const { session } = await featured.json();
  const s = WI_FI_SESSION;
  requireProof(session?.status === 'settled' && sameHex(session.sessionId, s.id) && sameHex(session.openTx, s.openTx) &&
    sameHex(session.settleTx, s.settleTx) && sameHex(session.payer, s.payer) && sameHex(session.gatewayId, s.gatewayId) &&
    session.depositAmount === s.deposit && session.charged === s.charged && session.refunded === s.refunded && session.secondsUsed === s.secondsUsed,
    'The featured session response does not match the film’s pinned Aevum receipt.');
}
