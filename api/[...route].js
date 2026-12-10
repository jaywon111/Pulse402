import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createChain } from '../server/chain.mjs';
import { createStore } from '../server/store.mjs';
import { createApp } from '../server/index.mjs';

let appPromise;

function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const config = JSON.parse(readFileSync(resolve(process.cwd(), 'server/contract-config.json'), 'utf8'));
      const chain = await createChain({ config });
      const storeFile = process.env.PULSE_STORE_FILE
        ? resolve(process.cwd(), process.env.PULSE_STORE_FILE)
        : '/tmp/pulse402.json';
      const store = createStore(storeFile);
      const { app, sweep } = createApp({
        chain,
        store,
        webOrigin: process.env.WEB_ORIGIN,
        staticDir: null,
      });
      return { app, sweep };
    })();
  }
  return appPromise;
}

export default async function handler(req, res) {
  const { app, sweep } = await getApp();
  await sweep().catch(() => {});
  return app(req, res);
}
