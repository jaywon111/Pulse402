import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import solc from "solc";

const contractName = "PulseMeter";
const sourceName = "contracts/PulseMeter.sol";
const artifactsDir = new URL("../artifacts/", import.meta.url);
const artifactUrl = new URL(`${contractName}.json`, artifactsDir);

export async function compilePulseMeter({ writeArtifact = true } = {}) {
  const content = await readFile(new URL(`../${sourceName}`, import.meta.url), "utf8");
  const input = {
    language: "Solidity",
    sources: { [sourceName]: { content } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      // Avoid introducing newer opcodes such as PUSH0 from the compiler's default target.
      evmVersion: "paris",
      outputSelection: { [sourceName]: { [contractName]: ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = [];
  for (const diagnostic of output.errors ?? []) {
    const message = (diagnostic.formattedMessage ?? diagnostic.message).trimEnd();
    if (diagnostic.severity === "error") errors.push(message);
    else console.warn(message);
  }
  if (errors.length) throw new Error(errors.join("\n"));

  const contract = output.contracts?.[sourceName]?.[contractName];
  if (!Array.isArray(contract?.abi) || !/^[0-9a-f]+$/i.test(contract?.evm?.bytecode?.object ?? "")) {
    throw new Error(`solc did not emit ABI and bytecode for ${sourceName}:${contractName}`);
  }
  const artifact = {
    contractName,
    sourceName,
    compilerVersion: solc.version(),
    abi: contract.abi,
    bytecode: `0x${contract.evm.bytecode.object}`,
  };
  if (writeArtifact) {
    await mkdir(artifactsDir, { recursive: true });
    await writeFile(artifactUrl, `${JSON.stringify(artifact, null, 2)}\n`);
  }
  return artifact;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await compilePulseMeter();
    console.log(`Compiled ${contractName} with solc ${solc.version()} → ${fileURLToPath(artifactUrl)}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
