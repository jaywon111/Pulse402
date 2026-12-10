import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { makeApi, runAgent } from '../shared/api.mjs';
import { burnerWallet } from '../shared/wallet.mjs';
import { keyOf, parseTusd } from '../shared/qday.mjs';

const api = makeApi(process.env.PULSE_API_URL || `http://127.0.0.1:${process.env.PORT || '4020'}`);
try {
  const { data: status } = await api('/api/status');
  if (status.mode === 'unavailable') throw new Error(status.reason);
  const key = keyOf(process.env.DEMO_PRIVATE_KEY);
  if (!key && status.mode === 'live') throw new Error('Set DEMO_PRIVATE_KEY to a funded disposable Aevum account.');
  const result = await runAgent({
    api, status, wallet: burnerWallet(key), config: JSON.parse(readFileSync(new URL('../server/contract-config.json', import.meta.url), 'utf8')),
    maxBudget: parseTusd(process.argv[2] ?? '0.10'),
    onEvent: (event) => {
      console.info(`${event.title}: ${event.detail}`);
      if (event.headers) console.info(event.headers);
    },
  });
  console.info(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`Pulse402 agent: ${error.shortMessage ?? error.message}`);
  process.exitCode = 1;
}
