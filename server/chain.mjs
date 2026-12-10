import {
  createPublicClient, createWalletClient, decodeEventLog, getAddress, http, isAddress,
  keccak256, parseAbi, stringToHex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  costForSeconds, DECIMALS, DEFAULT_GATEWAY, keyOf, MAX_UNITS, qday, SPEEDS, TOKEN, TOKEN_ABI, TX_PATTERN,
} from '../shared/qday.mjs';
import { FEATURED_SESSION } from '../shared/featured-session.mjs';
import { burnerWallet } from '../shared/wallet.mjs';

// The wire ABI is fixed independently of the current deployment. Recovery of previously
// issued quotes/sessions must work even when the local deployment config is missing.
const abi = parseAbi([
  'function token() view returns (address)',
  'function operator() view returns (address)',
  'function gateways(bytes32) view returns (address owner, string name, uint256 ratePerMinute, uint256 maxCapPerSession, string verifiedBadge, bool verified)',
  'function sessions(bytes32) view returns (bytes32 gatewayId, address payer, address recipient, uint256 depositAmount, uint256 ratePerMinute, uint256 openedAt, uint8 speed, uint8 status, uint256 secondsUsed, uint256 charged, uint256 refunded)',
  'function settleSession(bytes32 sessionId, uint256 secondsUsed) returns (uint256 charged, uint256 refunded)',
  'function emergencyRefund(bytes32 sessionId) returns (uint256 refunded)',
  'event SessionOpened(bytes32 indexed sessionId, bytes32 indexed gatewayId, address indexed payer, uint256 depositAmount, uint256 ratePerMinute, uint256 openedAt, uint8 speed)',
  'event SessionSettled(bytes32 indexed sessionId, address indexed payer, address indexed recipient, uint256 secondsUsed, uint256 charged, uint256 refunded)',
  'event SessionRefunded(bytes32 indexed sessionId, address indexed payer, uint256 refunded)',
  'event BurstPaid(bytes32 indexed challengeId, bytes32 indexed gatewayId, address indexed payer, address recipient, uint256 secondsUsed, uint256 charged, uint256 maxBudget)',
]);

const DRY_GATEWAY = keccak256(stringToHex('pulse402:dry-run:gateway:v1'));
const DRY_RECIPIENT = '0x0000000000000000000000000000000000000402';
const OPERATOR_GAS_RESERVE = 200_000n; // Startup screen; writes still estimate their actual gas.
const ZERO_WORD = /^0x0+$/i;

class ChainError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ChainError';
    this.status = status;
    this.code = code;
  }
}

const issue = (status, code, message) => new ChainError(status, code, message);
const pending = () => issue(425, 'TX_PENDING', 'The Aevum transaction is not confirmed yet. Retry with the same hash.');
const reverted = () => issue(409, 'TX_REVERTED', 'The Aevum transaction reverted.');
const mismatch = (message) => issue(422, 'PROOF_MISMATCH', message);
const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
const validWord = (value) => typeof value === 'string' && TX_PATTERN.test(value) && !ZERO_WORD.test(value);
const validAddress = (value) => typeof value === 'string' && isAddress(value, { strict: false }) && !ZERO_WORD.test(value);
const address = (value) => getAddress(value.toLowerCase());

function unsigned(value, label, maximum = MAX_UNITS) {
  if (
    typeof value !== 'bigint' &&
    !(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)) &&
    !(Number.isSafeInteger(value) && value >= 0)
  ) throw issue(400, 'INVALID_TERMS', `${label} must be an unsigned integer.`);
  const integer = BigInt(value);
  if (integer < 0n || integer > maximum) throw issue(400, 'INVALID_TERMS', `${label} is out of range.`);
  return integer;
}

function safeSeconds(value) {
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw mismatch('The meter returned an out-of-range duration.');
  return seconds;
}

function errorIs(error, names) {
  for (let current = error, depth = 0; current && depth < 12; current = current.cause, depth++) {
    if (names.includes(current.name)) return true;
  }
  return false;
}

async function onchain(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChainError) throw error;
    if (errorIs(error, ['TransactionReceiptNotFoundError', 'BlockNotFoundError'])) throw pending();
    throw issue(503, 'CHAIN_RPC', 'The Aevum RPC could not complete this operation. Retry shortly.');
  }
}

// Quotes and records are server-owned persisted data. Their original meter pins,
// not the current deployment config, authorize recovery after a config change.
function quoteTerms(quote, payer) {
  if (quote?.mode !== 'live' || !validAddress(quote.meter) || !validWord(quote.gatewayId) || !validAddress(quote.recipient) || !validAddress(payer)) {
    throw mismatch('The quote is missing a live meter, gateway, payee or payer.');
  }
  if ((quote.chainId !== undefined && quote.chainId !== qday.id) || (quote.token !== undefined && !same(quote.token, TOKEN))) {
    throw mismatch('The quote does not pin the canonical Aevum token and network.');
  }
  if (!Number.isSafeInteger(quote.createdAt) || !Number.isSafeInteger(quote.expiresAt) || quote.createdAt < 0 || quote.expiresAt <= quote.createdAt) {
    throw mismatch('The quote has an invalid payment window.');
  }
  const rate = unsigned(quote.ratePerMinute, 'Quoted rate');
  if (!rate) throw mismatch('The quoted gateway rate is zero.');
  return { meter: address(quote.meter), gatewayId: quote.gatewayId.toLowerCase(), recipient: quote.recipient, payer, rate };
}

function recordTerms(record) {
  if (!validWord(record?.id) || !validAddress(record.meter) || !validWord(record.gatewayId) || !validAddress(record.payer) || !validAddress(record.recipient)) {
    throw issue(400, 'INVALID_SESSION', 'The live session is missing its meter or immutable terms.');
  }
  if (record.mode !== undefined && record.mode !== 'live') throw issue(409, 'NOT_LIVE_SESSION', 'This record is not an onchain session.');
  const deposit = unsigned(record.depositAmount, 'Recorded deposit');
  const rate = unsigned(record.ratePerMinute, 'Recorded rate');
  if (!deposit || !rate) throw issue(400, 'INVALID_SESSION', 'The live session has an invalid deposit or rate.');
  return { id: record.id.toLowerCase(), meter: address(record.meter), gatewayId: record.gatewayId, payer: record.payer, recipient: record.recipient, deposit, rate };
}

function assertSession(session, terms) {
  if (
    !same(session.gatewayId, terms.gatewayId) || !same(session.payer, terms.payer) || !same(session.recipient, terms.recipient) ||
    session.deposit !== terms.deposit || session.rate !== terms.rate
  ) throw mismatch('The onchain session does not match its pinned payer, gateway, payee, deposit and rate.');
}

function matchedEvents(receipt, meter, eventName) {
  return receipt.logs.flatMap((log) => {
    if (!same(log.address, meter)) return [];
    try {
      const event = decodeEventLog({ abi, eventName, topics: log.topics, data: log.data, strict: true });
      return event.eventName === eventName ? [event.args] : [];
    } catch {
      return [];
    }
  });
}

function oneEvent(receipt, meter, name) {
  const events = matchedEvents(receipt, meter, name);
  if (events.length !== 1) throw mismatch(`Expected one ${name} event from the pinned meter.`);
  return events[0];
}

function checkPaymentWindow(quote, timestamp) {
  // EVM timestamps are only precise to a second. Allow the quote's creation second.
  if (timestamp < BigInt(Math.floor(quote.createdAt / 1000)) || timestamp * 1000n >= BigInt(quote.expiresAt)) {
    throw issue(410, 'QUOTE_EXPIRED', 'The payment was mined outside the quote window.');
  }
}

export async function createChain({ env = process.env, config } = {}) {
  const selector = String(env.PAYMENT_MODE || 'auto').trim().toLowerCase();
  const configuredMeter = config?.chainId === qday.id && validAddress(config.address) ? address(config.address) : null;
  let deploymentBlock = null;
  if (config?.deploymentBlock != null) {
    try { deploymentBlock = unsigned(config.deploymentBlock, 'Deployment block', (1n << 256n) - 1n); } catch { /* bad config */ }
  }
  const key = keyOf(env.OPERATOR_PRIVATE_KEY || env.DEPLOYER_PRIVATE_KEY);
  let operator;
  try { if (key) operator = privateKeyToAccount(key); } catch { /* invalid secp256k1 scalar */ }

  // Keep the actual RPC available even if no *new* live quotes can be issued.
  const transport = http(env.QDAY_RPC_URL || undefined, { timeout: 6000, retryCount: 0 });
  const rpc = createPublicClient({ chain: qday, transport, cacheTime: 0 });
  const signer = operator && createWalletClient({ chain: qday, account: operator, transport });
  const read = (meter, functionName, args, blockNumber) => rpc.readContract({ address: meter, abi, functionName, args, blockNumber });
  const decimals = () => rpc.readContract({ address: TOKEN, abi: TOKEN_ABI, functionName: 'decimals' });

  async function requireAevum() {
    if (await rpc.getChainId() !== qday.id) throw issue(503, 'WRONG_NETWORK', `The configured RPC is not QDay Aevum Testnet (${qday.id}).`);
  }

  async function requireToken(meter) {
    if (!same(await read(meter, 'token'), TOKEN)) throw issue(503, 'WRONG_TOKEN', 'The meter does not use the canonical Aevum tUSD8 token.');
  }

  async function getGateway(meter, id, blockNumber) {
    const [recipient, name, ratePerMinute, maxCapPerSession, verifiedBadge, verified] = await read(meter, 'gateways', [id], blockNumber);
    if (!verified || !validAddress(recipient) || ratePerMinute <= 0n || maxCapPerSession <= 0n) {
      throw issue(503, 'GATEWAY_UNVERIFIED', 'The pinned meter does not have that verified gateway.');
    }
    return { id, name, recipient: address(recipient), ratePerMinute, maxCapPerSession, verifiedBadge, verified: true };
  }

  async function getSession(meter, id) {
    const [gatewayId, payer, recipient, deposit, rate, openedAt, speed, status, secondsUsed, charged, refunded] = await read(meter, 'sessions', [id]);
    if (![0, 1, 2, 3].includes(status)) throw mismatch('The meter returned an invalid session status.');
    return { gatewayId, payer, recipient, deposit, rate, openedAt, speed, status, secondsUsed, charged, refunded };
  }

  async function paymentReceipt(txHash, meter, payer) {
    if (typeof txHash !== 'string' || !TX_PATTERN.test(txHash)) throw issue(400, 'TX_HASH', 'Provide a valid Aevum transaction hash.');
    const receipt = await rpc.getTransactionReceipt({ hash: txHash.toLowerCase() });
    if (receipt.blockNumber == null || !receipt.blockHash) throw pending();
    const block = await rpc.getBlock({ blockNumber: receipt.blockNumber, includeTransactions: false });
    if (!same(block.hash, receipt.blockHash)) throw pending();
    if (!same(receipt.transactionHash, txHash) || !same(receipt.to, meter) || (payer && !same(receipt.from, payer))) {
      throw mismatch('The transaction was not sent to the pinned meter by the required payer.');
    }
    if (receipt.status === 'reverted') throw reverted();
    if (receipt.status !== 'success') throw pending();
    if (deploymentBlock !== null && same(meter, configuredMeter) && receipt.blockNumber < deploymentBlock) {
      throw mismatch('The transaction predates the pinned meter deployment.');
    }
    return { receipt, timestamp: block.timestamp };
  }

  const dryGateway = Object.freeze({
    ...DEFAULT_GATEWAY,
    id: DRY_GATEWAY,
    recipient: validAddress(env.DRY_RUN_RECIPIENT) ? address(env.DRY_RUN_RECIPIENT) : DRY_RECIPIENT,
    verifiedBadge: 'Simulation · not verified onchain',
    verified: false,
  });
  let [mode, reason, gateway, meter] = ['unavailable', '', dryGateway, null];
  if (selector === 'dry-run') {
    [mode, reason] = ['dry-run', 'Dry run selected explicitly. New payments move no tokens; existing live escrows can still close onchain.'];
  } else if (selector !== 'auto' && selector !== 'live') {
    reason = 'PAYMENT_MODE must be auto, dry-run, or live.';
  } else {
    try {
      if (!configuredMeter || !validWord(config.gatewayId) || !Array.isArray(config.abi) || !config.abi.length || (config.deploymentBlock != null && deploymentBlock === null)) {
        throw issue(503, 'NO_DEPLOYMENT', 'No valid Aevum meter and gateway deployment is configured.');
      }
      if (!operator) throw issue(503, 'NO_OPERATOR', 'The gateway operator wallet is not configured.');
      await requireAevum();
      const [tokenDecimals, actualOperator, verifiedGateway, balance, gasPrice] = await Promise.all([
        decimals(), read(configuredMeter, 'operator'), getGateway(configuredMeter, config.gatewayId.toLowerCase()),
        rpc.getBalance({ address: operator.address, blockTag: 'pending' }), rpc.getGasPrice(), requireToken(configuredMeter),
      ]);
      if (tokenDecimals !== DECIMALS) throw issue(503, 'TOKEN_DECIMALS', `The canonical tUSD8 token did not report ${DECIMALS} decimals.`);
      if (!same(actualOperator, operator.address)) throw issue(503, 'WRONG_OPERATOR', 'The server key does not match the configured meter operator.');
      if (balance === 0n || balance < gasPrice * OPERATOR_GAS_RESERVE) throw issue(503, 'OPERATOR_UNFUNDED', 'The meter operator has insufficient native tQDAY for settlement.');
      if (verifiedGateway.ratePerMinute > MAX_UNITS || verifiedGateway.maxCapPerSession > MAX_UNITS) {
        throw issue(503, 'GATEWAY_LIMITS', 'The verified gateway exceeds the supported tUSD8 limits.');
      }
      [mode, reason, gateway, meter] = ['live', 'Live on QDay Aevum Testnet. The verified gateway, canonical token, and funded operator passed startup checks.', Object.freeze(verifiedGateway), configuredMeter];
    } catch (error) {
      const detail = error instanceof ChainError ? error.message : 'The Aevum RPC or deployment could not be reached or read.';
      if (selector === 'auto') [mode, reason] = ['dry-run', `Auto mode is simulating new payments: ${detail}`];
      else reason = `Live payments are unavailable: ${detail}`;
    }
  }

  // Queue only through submission, not through receipt confirmation. The locally accepted
  // nonce floor protects against RPC nodes whose pending count briefly trails a broadcast.
  let queue = Promise.resolve();
  let nextNonce = 0;
  function enqueue(work) {
    const task = queue.then(work);
    queue = task.catch(() => {});
    return task;
  }

  let sponsor = null;
  const demoKey = keyOf(env.DEMO_PRIVATE_KEY);
  if (mode === 'live' && demoKey) {
    try {
      const wallet = burnerWallet(demoKey, { rpcUrl: env.QDAY_RPC_URL });
      // Keep the public spending wallet separate from privileged and payee accounts.
      if (!same(wallet.address, operator.address) && !same(wallet.address, gateway.recipient)) {
        sponsor = {
          address: wallet.address,
          signMessage: wallet.signMessage,
          async pay(quote, budget, onProgress, signal) {
            await onchain(async () => {
              await requireAevum();
              const [tokens, gas] = await Promise.all([
                rpc.readContract({ address: TOKEN, abi: TOKEN_ABI, functionName: 'balanceOf', args: [wallet.address] }),
                rpc.getBalance({ address: wallet.address, blockTag: 'pending' }),
              ]);
              if (tokens < BigInt(quote.price) || gas === 0n) {
                throw issue(503, 'SPONSOR_UNFUNDED', 'The guest wallet needs more test tokens or network fees. You can still connect your own wallet.');
              }
            });
            return wallet.payBurst(quote, budget, config, onProgress, signal);
          },
        };
      }
    } catch { /* A malformed key must not affect wallet-paid bursts. */ }
  }

  return {
    mode, reason, gateway, meter, sponsor,
    verifyFeaturedSession() {
      return onchain(async () => {
        const snapshot = FEATURED_SESSION;
        const target = address(snapshot.meter);
        await requireAevum();
        const [open, close, session, registry, actualOperator] = await Promise.all([
          paymentReceipt(snapshot.openTx, target, snapshot.payer), paymentReceipt(snapshot.settleTx, target),
          getSession(target, snapshot.sessionId), getGateway(target, snapshot.gatewayId), read(target, 'operator'), requireToken(target),
        ]);
        const opened = oneEvent(open.receipt, target, 'SessionOpened');
        const settled = oneEvent(close.receipt, target, 'SessionSettled');
        const deposit = BigInt(snapshot.depositAmount);
        const rate = BigInt(snapshot.ratePerMinute);
        assertSession(session, { ...snapshot, deposit, rate });
        if (registry.name !== snapshot.gatewayName || !same(registry.recipient, snapshot.recipient) ||
          ![actualOperator, snapshot.payer].some((sender) => same(close.receipt.from, sender)) ||
          close.receipt.blockNumber < open.receipt.blockNumber || session.status !== 2 ||
          !same(opened.sessionId, snapshot.sessionId) || !same(opened.payer, snapshot.payer) || !same(opened.gatewayId, snapshot.gatewayId) ||
          opened.depositAmount !== deposit || opened.ratePerMinute !== rate || opened.openedAt !== open.timestamp ||
          opened.openedAt !== session.openedAt || opened.speed !== session.speed ||
          !same(settled.sessionId, snapshot.sessionId) || !same(settled.payer, snapshot.payer) || !same(settled.recipient, snapshot.recipient) ||
          settled.secondsUsed !== BigInt(snapshot.secondsUsed) || settled.charged !== BigInt(snapshot.charged) || settled.refunded !== BigInt(snapshot.refunded) ||
          settled.secondsUsed !== session.secondsUsed || settled.charged !== session.charged || settled.refunded !== session.refunded ||
          settled.charged !== costForSeconds(settled.secondsUsed, rate, deposit) || settled.charged + settled.refunded !== deposit) {
          throw mismatch('The Aevum receipts do not match this saved session.');
        }
      });
    },
    verifyOpen(quote, txHash) {
      return onchain(async () => {
        const terms = { ...quoteTerms(quote, quote?.payer), deposit: unsigned(quote?.depositAmount, 'Quoted deposit') };
        if (!terms.deposit || !SPEEDS.includes(quote.speed)) throw mismatch('The quote has an invalid deposit or speed.');
        await requireAevum();
        const { receipt, timestamp } = await paymentReceipt(txHash, terms.meter, terms.payer);
        checkPaymentWindow(quote, timestamp);
        const event = oneEvent(receipt, terms.meter, 'SessionOpened');
        if (!validWord(event.sessionId) || !same(event.gatewayId, terms.gatewayId) || !same(event.payer, terms.payer) ||
          event.depositAmount !== terms.deposit || event.ratePerMinute !== terms.rate || event.speed !== quote.speed || event.openedAt !== timestamp) {
          throw mismatch('The SessionOpened event does not match the quote.');
        }
        const [session, registry] = await Promise.all([
          getSession(terms.meter, event.sessionId), getGateway(terms.meter, terms.gatewayId, receipt.blockNumber), requireToken(terms.meter),
        ]);
        if (session.status !== 1) throw issue(409, 'SESSION_NOT_OPEN', 'The onchain session is no longer open.');
        assertSession(session, terms);
        if (session.speed !== event.speed || session.openedAt !== event.openedAt || !same(registry.recipient, terms.recipient) ||
          registry.ratePerMinute !== terms.rate || terms.deposit > registry.maxCapPerSession) {
          throw mismatch('The open session does not match the verified gateway or quoted terms.');
        }
        return { sessionId: event.sessionId.toLowerCase(), openedAt: safeSeconds(timestamp), blockNumber: String(receipt.blockNumber) };
      });
    },
    verifyBurst(quote, payer, maxBudget, txHash) {
      return onchain(async () => {
        const terms = quoteTerms(quote, payer);
        const budget = unsigned(maxBudget, 'Authorized budget');
        const cap = unsigned(quote.sessionCap, 'Quoted session cap');
        const price = unsigned(quote.price, 'Quoted price');
        if (!validWord(quote.id) || (quote.payer !== undefined && !same(quote.payer, payer)) ||
          !Number.isSafeInteger(quote.secondsUsed) || quote.secondsUsed <= 0 || !price ||
          price !== costForSeconds(quote.secondsUsed, terms.rate) || price > budget || budget > cap) {
          throw mismatch('The burst challenge, duration, charge or budget does not match the quote.');
        }
        await requireAevum();
        const { receipt, timestamp } = await paymentReceipt(txHash, terms.meter, terms.payer);
        checkPaymentWindow(quote, timestamp);
        const event = oneEvent(receipt, terms.meter, 'BurstPaid');
        if (!same(event.challengeId, quote.id) || !same(event.gatewayId, terms.gatewayId) || !same(event.payer, terms.payer) ||
          !same(event.recipient, terms.recipient) || event.secondsUsed !== BigInt(quote.secondsUsed) || event.charged !== price || event.maxBudget !== budget) {
          throw mismatch('The BurstPaid event does not match the authorized quote.');
        }
        const [registry] = await Promise.all([getGateway(terms.meter, terms.gatewayId, receipt.blockNumber), requireToken(terms.meter)]);
        if (!same(registry.recipient, terms.recipient) || registry.ratePerMinute !== terms.rate || registry.maxCapPerSession !== cap) {
          throw mismatch('The burst quote does not match the verified gateway at the payment block.');
        }
        return { openedAt: safeSeconds(timestamp), blockNumber: String(receipt.blockNumber) };
      });
    },
    readSession(sessionId, pin) {
      return onchain(async () => {
        const record = typeof sessionId === 'object' ? sessionId : typeof pin === 'object' ? pin : null;
        const terms = record ? recordTerms(record) : null;
        const id = typeof sessionId === 'object' ? terms?.id : sessionId;
        if (!validWord(id) || (terms && !same(terms.id, id))) throw issue(400, 'INVALID_SESSION', 'Provide the pinned session ID.');
        const target = terms?.meter ?? (pin !== undefined ? pin : configuredMeter);
        if (!validAddress(target)) throw issue(503, 'NO_DEPLOYMENT', 'No Aevum meter is pinned to this session.');
        await requireAevum();
        const [session] = await Promise.all([getSession(address(target), id), requireToken(address(target))]);
        if (terms && session.status !== 0) assertSession(session, terms);
        return { status: session.status, secondsUsed: safeSeconds(session.secondsUsed), charged: String(session.charged), refunded: String(session.refunded) };
      });
    },
    sendSettlement(record, kind, seconds) {
      return enqueue(() => onchain(async () => {
        const terms = recordTerms(record);
        if (kind !== 'settle' && kind !== 'refund') throw issue(400, 'INVALID_SETTLEMENT', 'Choose settlement or a full refund.');
        const duration = kind === 'settle' ? unsigned(seconds, 'Settlement duration', BigInt(Number.MAX_SAFE_INTEGER)) : 0n;
        if (!signer) throw issue(503, 'NO_OPERATOR', 'The Aevum operator key is unavailable. The payer can request an onchain refund.');
        await requireAevum();
        const [session, actualOperator] = await Promise.all([
          getSession(terms.meter, terms.id), read(terms.meter, 'operator'), requireToken(terms.meter),
        ]);
        if (session.status === 0) throw issue(404, 'SESSION_NOT_FOUND', 'The pinned meter has no such session.');
        assertSession(session, terms);
        if (session.status !== 1) throw issue(409, 'SESSION_NOT_OPEN', 'The onchain session is no longer open.');
        if (!same(actualOperator, operator.address)) throw issue(503, 'WRONG_OPERATOR', 'The server key cannot close this meter’s session. The payer can request an onchain refund.');
        const nonce = Math.max(nextNonce, await rpc.getTransactionCount({ address: operator.address, blockTag: 'pending' }));
        try {
          const hash = await signer.writeContract({
            address: terms.meter, abi, chain: qday, nonce,
            functionName: kind === 'settle' ? 'settleSession' : 'emergencyRefund',
            args: kind === 'settle' ? [terms.id, duration] : [terms.id],
          });
          nextNonce = nonce + 1;
          return hash;
        } catch (error) {
          if (errorIs(error, ['ExecutionRevertedError', 'ContractFunctionRevertedError'])) throw reverted();
          if (errorIs(error, ['InsufficientFundsError'])) throw issue(503, 'OPERATOR_UNFUNDED', 'The operator needs native tQDAY for settlement.');
          throw error;
        }
      }));
    },
    confirmSettlement(hash, record) {
      return onchain(async () => {
        const terms = recordTerms(record);
        await requireAevum();
        const { receipt } = await paymentReceipt(hash, terms.meter);
        const settled = matchedEvents(receipt, terms.meter, 'SessionSettled');
        const refunds = matchedEvents(receipt, terms.meter, 'SessionRefunded');
        if (settled.length + refunds.length !== 1) throw mismatch('Expected exactly one close event from the pinned meter.');
        const event = settled[0] ?? refunds[0];
        const isSettlement = settled.length === 1;
        const secondsUsed = isSettlement ? safeSeconds(event.secondsUsed) : 0;
        const charged = isSettlement ? costForSeconds(secondsUsed, terms.rate, terms.deposit) : 0n;
        const refunded = terms.deposit - charged;
        if (!same(event.sessionId, terms.id) || !same(event.payer, terms.payer) || event.refunded !== refunded ||
          (isSettlement && (!same(event.recipient, terms.recipient) || event.charged !== charged))) {
          throw mismatch('The onchain close event does not match the pinned session and expected charge.');
        }
        const [session, actualOperator] = await Promise.all([
          getSession(terms.meter, terms.id), read(terms.meter, 'operator'), requireToken(terms.meter),
        ]);
        assertSession(session, terms);
        if ((!same(receipt.from, actualOperator) && !same(receipt.from, terms.payer)) || session.status !== (isSettlement ? 2 : 3) ||
          session.secondsUsed !== BigInt(secondsUsed) || session.charged !== charged || session.refunded !== refunded) {
          throw mismatch('The onchain close did not match the session state or an authorized sender.');
        }
        return { secondsUsed, charged: String(charged), refunded: String(refunded), txHash: hash.toLowerCase(), status: isSettlement ? 'settled' : 'refunded' };
      });
    },
  };
}
