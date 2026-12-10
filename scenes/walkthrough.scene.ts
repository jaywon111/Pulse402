import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { scene } from 'video-demo/scene';
import { requireProof, txLink, WI_FI_SESSION } from './aevum.ts';
import { badge, showApproval, slate } from './titles.ts';
import { observeBurst } from './trace.ts';

scene('walkthrough', {
  title: 'Pulse402 — Pay per second. Never overpay.',
  blurb: 'An archived Wi-Fi settlement and one new, sponsored HTTP 402 compute burst on QDay Aevum Testnet.',
}, async ({ page, actor }) => {
  // The engine rolls 420 ms before and 520 ms after the scene callback.
  // These hard picture marks absorb normal network/gesture variation without speeding up confirmations.
  const origin = performance.now() - 420;
  const clock = () => Math.round(performance.now() - origin);
  const holdTo = async (mark: number) => { await actor.beat(Math.max(0, mark - clock())); };
  const beats: { name: string; ms: number }[] = [{ name: 'Cold open', ms: 0 }];
  const cut = (name: string) => beats.push({ name, ms: clock() });
  const wide = async () => {
    await actor.unfocus({ ms: 760 });
    // Unfocus is deferred by the Actor; an explicit 1x frame pays the pull-back before the cut.
    await actor.focus({ x: 960, y: 540 }, { scale: 1, point: false, ms: 760 });
  };
  const push = (subject: Locator, scale = 1.35) => actor.focus(subject, { scale, ms: 760 });
  const click = (target: Locator) => actor.click(target, { before: 80, after: 160 });
  const align = async (subject: Locator, y: number, tolerance = 94) => {
    await subject.waitFor({ state: 'visible', timeout: 6000 });
    // Offset geometry is independent of the current camera transform.
    const dy = await subject.evaluate((node, anchor) => {
      const el = node as HTMLElement;
      let top = el.offsetHeight / 2;
      for (let cur: HTMLElement | null = el; cur; cur = cur.offsetParent as HTMLElement | null) top += cur.offsetTop;
      return Math.round(top - window.scrollY - anchor);
    }, y);
    if (Math.abs(dy) > tolerance) await actor.scroll({ x: 128, y: 500 }, dy, 570);
  };

  const nav = page.getByRole('banner');
  const connect = nav.getByRole('button', { name: 'Connect wallet', exact: true });
  const connected = nav.getByRole('button', { name: `Disconnect wallet ${WI_FI_SESSION.payer}`, exact: true });
  const agentMode = page.getByRole('tab', { name: /Agent mode/ });
  const humanMode = page.getByRole('tab', { name: /Human mode/ });
  const human = page.locator('#mode-human');
  const agent = page.locator('#mode-agent');
  const cap = human.locator('#human-budget');
  const rate = human.locator('#human-rate');
  const receipt = human.locator('#session-readout');
  const settlement = receipt.locator(`a[href="${txLink(WI_FI_SESSION.settleTx)}"]`);

  // 01 / 0.0–1.2 — mark only. The slate was installed before navigation/recording.
  await holdTo(1200);

  // 02 / 1.2–4.0 — a single premise; cut on the motion out of the headline.
  cut('One-line premise');
  await slate(page, 'premise');
  await holdTo(3820);
  await page.locator('#pulse402-film').evaluate((host) => host.shadowRoot!.querySelector('.premise')!.classList.add('exit'));
  await actor.beat(180);

  // 03 / 4.0–10.0 — verified host and in-frame wallet connect.
  cut('Gateway + wallet');
  await badge(page, 3, 'Live gateway', WI_FI_SESSION.gateway, 'Verified host · 0.10 tUSD8/min', true);
  await slate(page, 'stage');
  requireProof(await rate.inputValue() === '0.10', 'The UI gateway rate changed before filming.');
  await push(rate, 1.3);
  await actor.beat(350);
  await push(connect, 1.34);
  await click(connect);
  await connected.waitFor({ state: 'visible', timeout: 4500 });
  await badge(page, 3, 'Wallet connected', 'Connected in-frame', 'Demo address · QDay Aevum 44005', true);
  await actor.beat(1200);
  await wide();
  await holdTo(10_000);

  // 04 / 10.0–18.0 — edit the real cap; replay only the matching archived approval.
  // The app's featured-session action is a guest action, so disconnect without moving funds.
  cut('Cap + archived Wi-Fi session');
  await badge(page, 4, 'Human mode', 'Set a hard spending cap', '0.50 tUSD8 is the most this pass can use.');
  await push(cap, 1.3);
  await click(cap);
  await cap.evaluate((input: HTMLInputElement) => input.select());
  await actor.type('0.50', 94);
  requireProof(await cap.inputValue() === '0.50', 'The 0.50 tUSD8 cap was not entered.');
  await showApproval(page, true);
  const approval = page.getByRole('button', { name: 'Approve 0.50 tUSD8', exact: true });
  // The approval lives in a fixed editorial layer. Pull the app back behind it.
  await actor.focus(approval, { scale: 1, point: false, ms: 760 });
  await click(approval);
  await page.getByRole('link', { name: /Approval confirmed on Aevum/ }).waitFor({ state: 'visible', timeout: 3000 });
  await actor.beat(1200);
  await showApproval(page, false);
  await click(connected);
  await connect.waitFor({ state: 'visible', timeout: 3500 });
  const seeRealBtn = human.getByRole('button', { name: 'See a real session', exact: true });
  await align(seeRealBtn, 540);
  // Move the filmed cursor, then let the locator wait for the repositioned button to receive the click.
  await actor.to(seeRealBtn);
  await seeRealBtn.click({ timeout: 4000 });
  await receipt.getByText('Past workspace session', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  for (const fact of ['03:00', '0.50 tUSD8', '0.30 tUSD8', '0.20 tUSD8']) {
    await receipt.getByText(fact, { exact: false }).first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
    const ok = await receipt.getByText(fact, { exact: false }).first().isVisible().catch(() => false);
    if (!ok) {
      const text = (await receipt.innerText().catch(() => '')).trim();
      const meta = `featured=${await receipt.getAttribute('data-featured')} locked=${await receipt.getAttribute('data-locked')}`;
      throw new Error(`The archived receipt is missing ${fact} (${meta}). Readout text: ${text}`);
    }
  }
  requireProof(await settlement.isVisible().catch(() => false) &&
    await receipt.locator(`a[href="${txLink(WI_FI_SESSION.openTx)}"]`).isVisible().catch(() => false),
  'The archived deposit and settlement must both link to Aevum Explorer.');
  await badge(page, 4, 'Archived settlement', '03:00 of Wi-Fi, metered', '0.30 charged · 0.20 returned · tUSD8', true);
  await push(receipt, 1.42);
  await actor.beat(1200);
  await holdTo(18_000);

  // 05 / 18.0–25.0 — contrast turn. The live quote remains visible in the real inspector.
  cut('Agent turn + live HTTP 402');
  await badge(page, 5, '01 · Request', 'One compute request', 'The guest wallet pays. No browser wallet needed.');
  await wide();
  await align(agentMode, 430, 140);
  await click(agentMode);
  const run = agent.getByRole('button', { name: 'Run AI Agent Burst', exact: true });
  requireProof(await agent.getByRole('button', { name: /connect wallet to pay yourself/i }).isVisible().catch(() => false) &&
    await agent.locator('#agent-budget').inputValue() === '0.10', 'Start the film in guest mode with a 0.10 tUSD8 agent cap.');
  await push(run, 1.38);
  const burst = observeBurst(page);
  await click(run); // exactly one intentional burst; the film never re-clicks after payment
  const quote = await burst.quote;
  const raw = agent.getByLabel('Raw HTTP 402 response headers');
  await badge(page, 5, '01 · 402 quote', '402 Payment Required', `${quote.headers['x-402-price']} tUSD8 quoted · 0.10 tUSD8 cap`, true);
  await align(raw, 415);
  await push(raw, 1.32);
  await actor.beat(900);
  await holdTo(25_000);

  // 06 / 25.0–35.5 — real sponsorship and proof retry; no receipt overlay before confirmation.
  cut('Pay on Aevum + retry');
  await badge(page, 6, '02 · Authorize & pay', 'Check the host and the cap', 'Only the quoted amount can be paid to this gateway.');
  const confirmed = await burst.result;
  const compute = agent.getByLabel('Compute response');
  await compute.waitFor({ state: 'visible', timeout: 4500 });
  requireProof((await compute.innerText()).includes(confirmed.digest), 'The confirmed compute response is not shown in the UI.');
  await badge(page, 6, '03 · Retry with proof', '200 OK · output returned', '0.025 tUSD8 paid on QDay Aevum', true);
  await align(compute, 360);
  await push(compute, 1.32);
  await actor.beat(1200);
  await holdTo(34_600);

  // 07 / 34.6–42.0 — show the fresh payment, then name and frame the separate Wi-Fi settlement.
  cut('Explorer proofs');
  const liveReceipt = agent.getByRole('region', { name: 'Compute receipt' });
  const liveTx = liveReceipt.locator(`a[href="${confirmed.explorerUrl}"]`);
  await badge(page, 7, 'Aevum Explorer', 'Confirmed agent payment', `${confirmed.txHash.slice(0, 12)}…${confirmed.txHash.slice(-8)}`, true);
  await align(liveReceipt, 390);
  await push(liveTx, 1.38);
  await actor.beat(850);
  await align(humanMode, 280, 110);
  await click(humanMode);
  await align(receipt, 385, 110);
  await badge(page, 7, 'Aevum Explorer', 'Archived Wi-Fi settlement', 'Open the receipt to verify the charge and refund.', true);
  await push(settlement, 1.44);
  await actor.beat(1050);
  requireProof(page.context().pages().length === 1, 'The walkthrough must stay in one browser page.');
  await wide();
  await holdTo(42_000);

  // 08 / 42.0–45.0 — resolved end card; never steal its reading time for a slow RPC.
  cut('Deliberate close');
  await slate(page, 'close');
  const project = process.env.DEMO_PROJECT;
  requireProof(project, 'Capture must be launched through video-demo/scripts/demo.');
  await writeFile(join(project, 'demo-out', 'walkthrough-proof.json'), `${JSON.stringify({
    beats, liveBurst: confirmed, historicalSession: { ...WI_FI_SESSION, explorerUrl: txLink(WI_FI_SESSION.settleTx) },
    checked: ['archived approval', '03:00 metered', '0.30 charged', '0.20 refunded', 'HTTP 402 → Aevum BurstPaid → HTTP 200'],
  }, null, 2)}\n`);
  await actor.beat(2480);
});
