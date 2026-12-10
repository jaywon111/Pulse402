import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import "dotenv/config";
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  encodeFunctionData,
  formatUnits,
  getAddress,
  http,
  parseEventLogs,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_GATEWAY, qday, TOKEN } from "../shared/qday.mjs";
import { compilePulseMeter } from "./compile.mjs";

const configFiles = [
  new URL("../server/contract-config.json", import.meta.url),
  new URL("../web/src/contract-config.json", import.meta.url),
];

function deployerAccount() {
  const key = (process.env.DEPLOYER_PRIVATE_KEY ?? "").trim().replace(/^0x/i, "");
  if (!/^[\da-f]{64}$/i.test(key)) {
    throw new Error("Set DEPLOYER_PRIVATE_KEY to a 32-byte hex private key (with or without 0x).");
  }
  try {
    return privateKeyToAccount(`0x${key}`);
  } catch {
    throw new Error("DEPLOYER_PRIVATE_KEY is not a valid secp256k1 private key.");
  }
}

async function requireChain(client) {
  const chainId = await client.getChainId();
  if (chainId !== qday.id) {
    throw new Error(`Wrong RPC chain ID: expected ${qday.id} (${qday.name}), received ${chainId}.`);
  }
  return chainId;
}

async function sendChecked(publicClient, walletClient, label, transaction) {
  const { account } = walletClient;
  await requireChain(publicClient);
  const balance = await publicClient.getBalance({ address: account.address, blockTag: "pending" });
  if (balance === 0n) throw new Error(`Deployer ${account.address} has no native gas funds (${label}).`);

  const request = await walletClient.prepareTransactionRequest({ ...transaction, account, chain: qday });
  const price = request.maxFeePerGas ?? request.gasPrice;
  if (request.gas == null || price == null) throw new Error(`Could not estimate gas and fees for ${label}.`);
  const required = request.gas * price;
  if (balance < required) {
    const { decimals, symbol } = qday.nativeCurrency;
    throw new Error(
      `Insufficient gas funds for ${label}: ${formatUnits(balance, decimals)} ${symbol} available, ` +
        `up to ${formatUnits(required, decimals)} ${symbol} required.`,
    );
  }

  const hash = await walletClient.sendTransaction(request);
  console.log(`${label}: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  return receipt;
}

async function writeConfig(config) {
  const text = `${JSON.stringify(config, null, 2)}\n`;
  const staging = configFiles.map((file) => ({ file, temp: new URL(`.contract-config-${randomUUID()}.tmp`, file) }));
  try {
    for (const { file, temp } of staging) {
      await mkdir(new URL(".", file), { recursive: true });
      await writeFile(temp, text, { flag: "wx" });
    }
    for (const { file, temp } of staging) await rename(temp, file);
  } finally {
    await Promise.all(staging.map(({ temp }) => rm(temp, { force: true })));
  }
}

async function main() {
  const account = deployerAccount();
  const token = getAddress(TOKEN);
  const { name, ratePerMinute, maxCapPerSession, verifiedBadge } = DEFAULT_GATEWAY;
  const maxAmount = (1n << 128n) - 1n;
  if (
    typeof name !== "string" || typeof verifiedBadge !== "string" ||
    typeof ratePerMinute !== "bigint" || ratePerMinute <= 0n || ratePerMinute > maxAmount ||
    typeof maxCapPerSession !== "bigint" || maxCapPerSession <= 0n || maxCapPerSession > maxAmount
  ) {
    throw new Error("DEFAULT_GATEWAY must have a string name and badge and nonzero uint128 rate and cap.");
  }
  const transport = http();
  const publicClient = createPublicClient({ chain: qday, transport });
  const walletClient = createWalletClient({ account, chain: qday, transport });
  const chainId = await requireChain(publicClient);
  const tokenCode = await publicClient.getCode({ address: token });
  if (!tokenCode || tokenCode === "0x") throw new Error(`No token contract at ${token} on chain ${chainId}.`);

  const { abi, bytecode } = await compilePulseMeter({ writeArtifact: false });
  const deployment = await sendChecked(publicClient, walletClient, "Deploy PulseMeter", {
    data: encodeDeployData({ abi, bytecode, args: [token, account.address] }),
  });
  if (!deployment.contractAddress) throw new Error("Deployment receipt does not contain a contract address.");
  const address = getAddress(deployment.contractAddress);
  console.log(`PulseMeter: ${address}`);

  const registration = await sendChecked(publicClient, walletClient, "Register gateway", {
    to: address,
    data: encodeFunctionData({ abi, functionName: "registerGateway", args: [name, ratePerMinute] }),
  });
  const registered = parseEventLogs({
    abi,
    eventName: "GatewayRegistered",
    logs: registration.logs.filter((log) => getAddress(log.address) === address),
    strict: true,
  });
  if (registered.length !== 1 || getAddress(registered[0].args.owner) !== account.address) {
    throw new Error("Deployment did not find the deployer's GatewayRegistered event.");
  }
  const { gatewayId } = registered[0].args;
  console.log(`Gateway: ${gatewayId}`);

  await sendChecked(publicClient, walletClient, "Verify gateway", {
    to: address,
    data: encodeFunctionData({ abi, functionName: "verifyGateway", args: [gatewayId, maxCapPerSession, verifiedBadge] }),
  });
  const [gateway, contractToken, operator] = await Promise.all([
    publicClient.readContract({ address, abi, functionName: "gateways", args: [gatewayId] }),
    publicClient.readContract({ address, abi, functionName: "token" }),
    publicClient.readContract({ address, abi, functionName: "operator" }),
  ]);
  const [owner, actualName, actualRate, actualCap, actualBadge, verified] = gateway;
  if (
    !verified || getAddress(owner) !== account.address || actualName !== name || actualRate !== ratePerMinute ||
    actualCap !== maxCapPerSession || actualBadge !== verifiedBadge ||
    getAddress(contractToken) !== token || getAddress(operator) !== account.address
  ) {
    throw new Error("The deployed contract or verified gateway does not match the expected configuration.");
  }

  await writeConfig({ chainId, address, abi, gatewayId, deploymentBlock: deployment.blockNumber.toString() });
  console.log("Wrote server/contract-config.json and web/src/contract-config.json");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.shortMessage ?? error.message);
    process.exitCode = 1;
  }
}
