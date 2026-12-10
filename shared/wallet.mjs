import { createPublicClient, createWalletClient, custom, getAddress, http, isAddress, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { costForSeconds, DECIMALS, keyOf, qday, SPEEDS, TOKEN, TOKEN_ABI, TX_PATTERN, unitsOf } from './qday.mjs';

// Only the known PulseMeter calls are encoded, never arbitrary calldata from a quote.
const meterAbi = parseAbi([
  'function token() view returns (address)',
  'function gateways(bytes32) view returns (address owner, string name, uint256 ratePerMinute, uint256 maxCapPerSession, string verifiedBadge, bool verified)',
  'function sessions(bytes32) view returns (bytes32 gatewayId, address payer, address recipient, uint256 depositAmount, uint256 ratePerMinute, uint256 openedAt, uint8 speed, uint8 status, uint256 secondsUsed, uint256 charged, uint256 refunded)',
  'function openMeteredSession(bytes32 gatewayId, uint256 depositAmount, uint256 expectedRate, uint8 speed) returns (bytes32 sessionId)',
  'function payForBurstBefore(bytes32 gatewayId, bytes32 challengeId, uint256 secondsUsed, uint256 maxBudget, uint256 expectedRate, uint256 deadline) returns (uint256 charged)',
  'function emergencyRefund(bytes32 sessionId) returns (uint256 refunded)',
]);

const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
const nonzero = (value) => !/^0x0+$/i.test(value);
const validAddress = (value) => typeof value === 'string' && isAddress(value, { strict: false }) && nonzero(value);
const validId = (value) => typeof value === 'string' && TX_PATTERN.test(value) && nonzero(value);
const checksummed = (value) => getAddress(value.toLowerCase());
const units = (value) => unitsOf(typeof value === 'bigint' || Number.isSafeInteger(value) ? String(value) : value);

function assertFresh(quote) {
  if (!Number.isSafeInteger(quote.expiresAt) || Date.now() >= quote.expiresAt) {
    throw new Error('This payment quote expired. Refresh before sending a transaction.');
  }
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? Object.assign(new Error('Payment cancelled.'), { name: 'AbortError' });
}

function progress(callback, stage, hash) {
  if (typeof callback !== 'function') return;
  try {
    // UI callbacks must not stop recovery once a hash exists. Transactions still return it.
    callback(hash === undefined ? { stage } : { stage, hash });
  } catch { /* progress listeners are informational */ }
}

function meterFrom(config, functionName) {
  if (config?.chainId !== qday.id || !validAddress(config.address) || !Array.isArray(config.abi) ||
    !config.abi.some((item) => item?.type === 'function' && item.name === functionName)) {
    throw new Error('There is no valid PulseMeter deployment configured for QDay Aevum Testnet.');
  }
  return checksummed(config.address);
}

function paymentTerms(quote, config, functionName, payer) {
  if (quote?.mode !== 'live') throw new Error('A live Aevum quote is required. Dry-run quotes never send transactions.');
  const meter = meterFrom(config, functionName);
  if (!same(quote.meter, meter) || !validId(config.gatewayId) || !same(quote.gatewayId, config.gatewayId) ||
    !validAddress(quote.recipient) || (quote.chainId !== undefined && quote.chainId !== qday.id) ||
    (quote.token !== undefined && !same(quote.token, TOKEN)) || (quote.payer !== undefined && !same(quote.payer, payer))) {
    throw new Error('The quote does not match the configured Aevum deployment, gateway, token or wallet.');
  }
  assertFresh(quote);
  const rate = units(quote.ratePerMinute);
  if (!rate) throw new Error('The quoted gateway rate is invalid.');
  return { meter, rate, gatewayId: quote.gatewayId.toLowerCase() };
}

function missingChain(error) {
  for (let current = error, depth = 0; current && depth < 12; current = current.cause, depth++) {
    if (current.code === 4902 || current.data?.originalError?.code === 4902) return true;
  }
  return false;
}

function walletMethods({ account, rpc, wallet, ensureQday, injected = false }) {
  const address = account;
  const readMeter = (meter, functionName, args) => rpc.readContract({ address: meter, abi: meterAbi, functionName, args });
  const write = (contractAddress, abi, functionName, args) => wallet.writeContract({
    address: contractAddress, abi, functionName, args, chain: qday,
  });

  async function assertWallet() {
    const [chainId, accounts] = await Promise.all([
      rpc.getChainId(), injected ? wallet.getAddresses() : undefined,
    ]);
    if (chainId !== qday.id) throw new Error('The wallet is not on QDay Aevum Testnet. No further transaction was sent.');
    if (injected && !same(accounts[0], address)) throw new Error('The selected wallet account changed. Reconnect before continuing.');
  }

  async function requireToken(meter) {
    if (!same(await readMeter(meter, 'token'), TOKEN)) throw new Error('This meter does not use the canonical Aevum tUSD8 token.');
  }

  async function requireGateway(quote, terms, amount, quotedCap) {
    const [owner, , rate, cap, , verified] = await readMeter(terms.meter, 'gateways', [terms.gatewayId]);
    if (!verified || !same(owner, quote.recipient) || rate !== terms.rate || amount > cap ||
      (quotedCap !== undefined && quotedCap !== cap)) {
      throw new Error('The quote does not match the onchain verified gateway, payee, rate or cap.');
    }
  }

  async function sendPayment({ quote, terms, amount, cap, functionName, args, onProgress, signal }) {
    checkAbort(signal);
    await ensureQday();
    await assertWallet();
    const [tokenDecimals] = await Promise.all([
      rpc.readContract({ address: TOKEN, abi: TOKEN_ABI, functionName: 'decimals' }),
      requireToken(terms.meter), requireGateway(quote, terms, amount, cap),
    ]);
    if (tokenDecimals !== DECIMALS) throw new Error(`The canonical tUSD8 token did not report ${DECIMALS} decimals.`);
    const allowance = () => rpc.readContract({ address: TOKEN, abi: TOKEN_ABI, functionName: 'allowance', args: [address, terms.meter] });
    checkAbort(signal);
    assertFresh(quote);
    progress(onProgress, 'allowance');
    if (await allowance() < amount) {
      await assertWallet();
      assertFresh(quote);
      checkAbort(signal);
      progress(onProgress, 'approving');
      checkAbort(signal);
      const approval = await write(TOKEN, TOKEN_ABI, 'approve', [terms.meter, amount]);
      progress(onProgress, 'approval-submitted', approval);
      checkAbort(signal);
      const receipt = await rpc.waitForTransactionReceipt({ hash: approval, confirmations: 1, timeout: 90_000 });
      if (receipt.status !== 'success') throw new Error('The tUSD8 approval reverted. No payment was sent.');
      checkAbort(signal);
      if (await allowance() < amount) throw new Error('The confirmed approval did not grant the required allowance. No payment was sent.');
      progress(onProgress, 'approval-confirmed', receipt.transactionHash);
      // Registry cap is mutable; check again if approval took time to land.
      await requireGateway(quote, terms, amount, cap);
    }
    await assertWallet();
    assertFresh(quote);
    checkAbort(signal);
    progress(onProgress, 'submitting');
    checkAbort(signal);
    const hash = await write(terms.meter, meterAbi, functionName, args);
    progress(onProgress, 'submitted', hash);
    return hash;
  }

  return Object.freeze({
    address,
    signMessage: (message) => wallet.signMessage({ message }),
    ensureQday,
    async openSession(quote, config, onProgress, signal) {
      const functionName = 'openMeteredSession';
      const terms = paymentTerms(quote, config, functionName, address);
      const deposit = units(quote.depositAmount);
      if (!same(quote.payer, address) || !deposit || !SPEEDS.includes(quote.speed)) {
        throw new Error('Invalid session payer, deposit or metering speed.');
      }
      return sendPayment({ quote, terms, amount: deposit, functionName, args: [terms.gatewayId, deposit, terms.rate, quote.speed], onProgress, signal });
    },
    async payBurst(quote, maxBudget, config, onProgress, signal) {
      const functionName = 'payForBurstBefore';
      const terms = paymentTerms(quote, config, functionName, address);
      const [price, budget, cap] = [units(quote.price), units(maxBudget), units(quote.sessionCap)];
      if (!validId(quote.id) || !Number.isSafeInteger(quote.secondsUsed) || quote.secondsUsed <= 0 ||
        !price || price > budget || budget > cap || price !== costForSeconds(quote.secondsUsed, terms.rate)) {
        throw new Error('The burst quote has an invalid challenge, duration, price or budget.');
      }
      const deadline = BigInt(Math.floor((quote.expiresAt - 1) / 1000));
      return sendPayment({
        quote, terms, amount: price, cap, functionName,
        args: [terms.gatewayId, quote.id.toLowerCase(), BigInt(quote.secondsUsed), budget, terms.rate, deadline], onProgress, signal,
      });
    },
    async refundSession(sessionId, config, onProgress) {
      const functionName = 'emergencyRefund';
      if (!validId(sessionId)) throw new Error('Provide a valid onchain session ID.');
      const meter = meterFrom(config, functionName);
      await ensureQday();
      const [session] = await Promise.all([readMeter(meter, 'sessions', [sessionId]), requireToken(meter)]);
      if (session[7] !== 1 || !same(session[1], address)) throw new Error('This wallet does not own an open session with that ID on the pinned meter.');
      await assertWallet();
      progress(onProgress, 'submitting');
      const hash = await write(meter, meterAbi, functionName, [sessionId]);
      progress(onProgress, 'submitted', hash);
      return hash;
    },
  });
}

export function burnerWallet(key, { rpcUrl } = {}) {
  const normalized = keyOf(key);
  if (key != null && String(key).trim() && !normalized) throw new Error('The burner key must be a valid 32-byte private key.');
  let account;
  try { account = privateKeyToAccount(normalized ?? generatePrivateKey()); }
  catch { throw new Error('Could not initialize a valid burner key.'); }
  const transport = http(rpcUrl, { timeout: 10_000, retryCount: 1 });
  const rpc = createPublicClient({ chain: qday, transport, cacheTime: 0 });
  const wallet = createWalletClient({ chain: qday, account, transport });
  return walletMethods({
    account: account.address, rpc, wallet,
    async ensureQday() {
      if (await rpc.getChainId() !== qday.id) throw new Error('The public RPC is not on QDay Aevum Testnet.');
      return qday.id;
    },
  });
}

export async function injectedWallet(provider) {
  if (!provider || typeof provider.request !== 'function') throw new Error('No injected wallet was found.');
  const transport = custom(provider, { retryCount: 0 });
  const connector = createWalletClient({ transport });
  const [selected] = await connector.requestAddresses();
  if (!validAddress(selected)) throw new Error('The injected wallet did not connect an account.');
  const account = checksummed(selected);
  const wallet = createWalletClient({ transport, chain: qday, account });
  const rpc = createPublicClient({ transport, chain: qday, cacheTime: 0 });
  return walletMethods({
    account, rpc, wallet, injected: true,
    async ensureQday() {
      if (await rpc.getChainId() === qday.id) return qday.id;
      try {
        await wallet.switchChain({ id: qday.id });
      } catch (error) {
        if (!missingChain(error)) throw error;
        await wallet.addChain({ chain: qday });
        if (await rpc.getChainId() !== qday.id) await wallet.switchChain({ id: qday.id });
      }
      if (await rpc.getChainId() !== qday.id) throw new Error('Switch the injected wallet to QDay Aevum Testnet.');
      return qday.id;
    },
  });
}
