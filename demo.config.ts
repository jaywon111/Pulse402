import { defineDemo } from 'video-demo/define';
import { SITE, WI_FI_SESSION } from './scenes/aevum.ts';
import { installTitles } from './scenes/titles.ts';
import { installWallet } from './scenes/wallet.ts';

export default defineDemo({
  name: 'Pulse402',
  site: SITE,
  stage: { width: 1920, height: 1080 },
  clock: { timezone: 'UTC', locale: 'en-US' },
  themes: ['dark'],
  entries: {
    app: {
      path: '/',
      signedIn: false,
      ready: async (page) => {
        await page.getByRole('banner').getByRole('button', { name: 'Connect wallet', exact: true }).waitFor({ state: 'visible' });
        await page.getByText('Live on Aevum', { exact: true }).waitFor({ state: 'visible' });
        await page.getByText(WI_FI_SESSION.gateway, { exact: true }).first().waitFor({ state: 'visible' });
        await page.locator('#pulse402-film .mark').evaluate((mark: HTMLImageElement) => mark.decode());
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      },
    },
  },
  // The installed engine calls this hook before its first goto, even in site mode.
  // Nothing intercepts or fulfills requests: only the wallet and editorial titles are injected.
  mock: async (page) => {
    await installWallet(page);
    await installTitles(page);
  },
  tour: ['walkthrough'],
});
