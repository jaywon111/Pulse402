import { mkdir, writeFile } from 'node:fs/promises';
import { CHAIN_ID, SITE, txLink, verifyHistoricalProof, preflightSite, WI_FI_SESSION } from './aevum.ts';

const out = process.argv[2];
if (!out) throw new Error('Usage: node scenes/preflight.ts <artifact-directory>');
await mkdir(out, { recursive: true });

// No transactions or HTTP 402 quotes are created in preflight.
await verifyHistoricalProof();
await writeFile(`${out}/historical-proof.json`, `${JSON.stringify({
  chainId: CHAIN_ID, ...WI_FI_SESSION,
  approvalExplorerUrl: txLink(WI_FI_SESSION.approvalTx),
  openExplorerUrl: txLink(WI_FI_SESSION.openTx),
  settlementExplorerUrl: txLink(WI_FI_SESSION.settleTx),
}, null, 2)}\n`);
console.log('Verified the archived approval, deposit and settlement against the Aevum RPC.');
await preflightSite();
console.log(`Deployment preflight passed: ${SITE}, chain ${CHAIN_ID}, live guest payments available.`);
