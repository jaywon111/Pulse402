import type { Page } from '@playwright/test';
import { APPROVAL_DATA, SITE, TOKEN, WI_FI_SESSION, txLink } from './aevum.ts';

const easing = 'cubic-bezier(0.16, 1, 0.3, 1)';
const style = `
  :host { position: fixed; inset: 0; z-index: 2147483646; pointer-events: none;
    color: #f1f5fc; font: 500 20px/1.35 system-ui, sans-serif; -webkit-font-smoothing: antialiased;
    --accent: #fb9765; --muted: #a7b5c9; --ease: ${easing}; --edge: rgba(181, 204, 237, .23); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .slate { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
    background: radial-gradient(ellipse at 50% 64%, #182234, #0a101a 59%, #070b13); overflow: hidden; }
  .slate::before { content: ''; position: absolute; inset: 0; pointer-events: none;
    background: linear-gradient(#a0b7d407 1px, transparent 1px), linear-gradient(90deg, #a0b7d407 1px, transparent 1px);
    background-size: 64px 64px; mask-image: radial-gradient(ellipse at center, #000, transparent 70%); }
  .slate > * { position: relative; }
  .mark { display: block; width: 124px; height: 124px; border-radius: 26px; }
  :host([data-frame='cold']) .mark { animation: arrive 300ms var(--ease) both, breathe 1450ms 300ms ease-in-out infinite alternate; }
  .premise { text-align: center; }
  h1 { margin: 24px 0 14px; font-size: clamp(54px, 5.5vw, 108px); line-height: 1.02; font-weight: 790; letter-spacing: -.055em; }
  p { margin: 0; }
  .premise p { font-size: clamp(23px, 1.75vw, 35px); color: #bdcce0; }
  .eyebrow, .serial { font: 700 13px/1.15 ui-monospace, 'SFMono-Regular', monospace;
    letter-spacing: .115em; text-transform: uppercase; }
  .eyebrow { display: inline-flex; align-items: center; gap: 12px; color: #ffd3bf; border: 1px solid #6d4c43;
    padding: 10px 16px; border-radius: 999px; background: #201b21; }
  .eyebrow::before { content: ''; width: 7px; height: 7px; border-radius: 100%; background: var(--accent);
    animation: beacon 1300ms ease-out infinite; }
  .testnet { color: #a2ebcd; }
  .wordmark { display: flex; gap: 20px; align-items: center; font-size: 74px; font-weight: 790; letter-spacing: -.05em; }
  .wordmark img { width: 66px; height: 66px; }
  .wordmark b { color: var(--accent); }
  .url { margin-top: 20px; font: 600 27px/1.3 ui-monospace, monospace; color: #f1f5fc;
    text-decoration-color: #fb9765; text-underline-offset: 8px; pointer-events: auto; }
  .close p { color: var(--muted); margin-top: 24px; font-size: 20px; }
  .exit .lockup { animation: exit 180ms ease-in both !important; }
  .line { height: 1px; width: 250px; margin-top: 38px; background: #3d4f67; position: relative; }
  .line::after { content: ''; position: absolute; inset: 0; background: var(--accent); transform-origin: left;
    animation: sweep 2850ms linear both; }
  aside { position: absolute; right: 46px; bottom: 46px; display: grid; gap: 12px; justify-items: end;
    max-width: min(375px, calc(100vw - 72px)); }
  .caption, .replay { border: 1px solid var(--edge); background: #0d1725; padding: 15px 19px;
    width: max-content; max-width: 100%; border-radius: 12px; box-shadow: 0 12px 40px #0409106b; }
  .caption strong, .replay strong { font-weight: 720; font-size: 19px; display: block; margin: 6px 0 2px; }
  .caption p, .replay p, .replay a { font-size: 15px; color: var(--muted); }
  .replay { pointer-events: auto; }
  .replay button { display: block; margin-top: 10px; border: 1px solid #faad87; border-radius: 7px;
    padding: 7px 11px; background: var(--accent); color: #211810; font: 700 14px/1.4 system-ui; cursor: pointer; }
  .replay button:hover { background: #ffc29e; }
  .replay a { display: inline-block; margin-top: 7px; text-underline-offset: 3px; }
  .serial { display: inline-flex; align-items: center; gap: 10px; color: #ffc3a5; }
  .serial::before { content: ''; height: 6px; width: 6px; border-radius: 100%; background: currentColor;
    animation: beacon 1300ms ease-out infinite; }
  [data-tone='verified'] .serial { color: #a2ebcd; }
  .marks { height: 2px; display: grid; grid-template-columns: repeat(8, 1fr); gap: 5px; margin-top: 13px; }
  .marks i { border-radius: 50px; background: #3b4a5f; }
  .marks i[data-lit] { background: #fb9765; }
  .lockup, .replay { animation: arrive 280ms var(--ease) both; }
  @keyframes arrive { from { opacity: 0; transform: translateY(12px) scale(.975); } to { opacity: 1; transform: none; } }
  @keyframes exit { to { opacity: 0; transform: translateY(-9px); } }
  @keyframes breathe { from { box-shadow: 0 0 29px #fb976528; transform: scale(1); } to { box-shadow: 0 0 85px #fb97654d; transform: scale(1.045); } }
  @keyframes beacon { 0% { box-shadow: 0 0 0 0 #a2ebcd50; } 75%, 100% { box-shadow: 0 0 0 8px #a2ebcd00; } }
  @keyframes sweep { from { transform: scaleX(0); } to { transform: scaleX(1); } }
`;

const titles = `
  <div class="slate" data-slate="cold"><img class="mark" src="/pulse.svg" alt="Pulse402"></div>
  <div class="slate premise" data-slate="premise" hidden>
    <div class="lockup"><span class="eyebrow">Pulse402 / Aevum Testnet</span>
      <h1>Pay per second. Never overpay.</h1>
      <p>Metered Wi-Fi &amp; HTTP 402 edge compute on QDay Aevum.</p></div>
  </div>
  <aside hidden>
    <div class="replay" hidden>
      <span class="serial">Wallet replay</span><strong>tUSD8 approval</strong>
      <p>Recorded on Testnet. No new transfer.</p>
      <button type="button">Approve 0.50 tUSD8</button>
      <a data-approval-result href="${txLink(WI_FI_SESSION.approvalTx)}" target="_blank" rel="noreferrer" hidden></a>
    </div>
    <div class="caption">
      <span class="serial" data-beat></span><strong data-head></strong><p data-copy></p>
      <div class="marks" aria-hidden="true">${'<i></i>'.repeat(8)}</div>
    </div>
  </aside>
  <div class="slate close" data-slate="close" hidden>
    <div class="wordmark lockup"><img src="/pulse.svg" alt=""><span>Pulse<b>402</b></span></div>
    <a class="url lockup" href="${SITE}">pulse402-ten.vercel.app</a>
    <p class="lockup">Built on <span class="testnet">QDay Aevum Testnet (44005)</span></p><div class="line" aria-hidden="true"></div>
  </div>
`;

export async function installTitles(page: Page) {
  await page.addInitScript(({ origin, css, markup, payer, token, data, expectedHash }) => {
    if (location.origin !== origin || window !== window.top) return;
    document.addEventListener('DOMContentLoaded', () => {
      const host = document.createElement('div');
      host.id = 'pulse402-film';
      host.dataset.frame = 'cold';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = markup;
      const sheet = document.createElement('style');
      sheet.textContent = css;
      root.prepend(sheet);
      const button = root.querySelector('button')!;
      const result = root.querySelector<HTMLAnchorElement>('[data-approval-result]')!;
      button.addEventListener('click', async () => {
        button.setAttribute('disabled', '');
        try {
          const { ethereum } = window as Window & { ethereum?: { request(args: { method: string; params: unknown[] }): Promise<unknown> } };
          const hash = await ethereum?.request({ method: 'eth_sendTransaction', params: [{ from: payer, to: token, data }] });
          if (hash !== expectedHash) throw new Error('Unexpected historical approval hash.');
          result.textContent = 'Approval confirmed on Aevum ↗';
          result.hidden = false;
          button.hidden = true;
        } catch {
          button.textContent = 'Approval replay unavailable';
        }
      });
      // Keep titles fixed while the studio transforms document.body for camera moves.
      const cursorRule = document.createElement('style');
      cursorRule.textContent = 'html:has(> #pulse402-film:not([data-frame="stage"])) > #demo-overlay { visibility: hidden; }';
      document.documentElement.append(cursorRule, host);
    }, { once: true });
  }, { origin: SITE, css: style, markup: titles, payer: WI_FI_SESSION.payer, token: TOKEN, data: APPROVAL_DATA, expectedHash: WI_FI_SESSION.approvalTx });
}

export async function slate(page: Page, name: 'premise' | 'stage' | 'close') {
  await page.locator('#pulse402-film').evaluate((host, frame) => {
    host.dataset.frame = frame;
    const root = host.shadowRoot!;
    for (const pane of root.querySelectorAll<HTMLElement>('[data-slate]')) pane.hidden = pane.dataset.slate !== frame;
    root.querySelector('aside')!.hidden = frame !== 'stage';
  }, name);
}

export async function badge(page: Page, beat: number, label: string, headline: string, copy: string, verified = false) {
  await page.locator('#pulse402-film').evaluate((host, state) => {
    const root = host.shadowRoot!;
    const caption = root.querySelector<HTMLElement>('.caption')!;
    caption.dataset.tone = state.verified ? 'verified' : 'neutral';
    root.querySelector('[data-beat]')!.textContent = `${String(state.beat).padStart(2, '0')} / ${state.label}`;
    root.querySelector('[data-head]')!.textContent = state.headline;
    root.querySelector('[data-copy]')!.textContent = state.copy;
    for (const [i, tick] of [...root.querySelectorAll('.marks i')].entries()) tick.toggleAttribute('data-lit', i < state.beat);
    caption.animate([{ opacity: .55, transform: 'translateY(9px) scale(.98)' }, { opacity: 1, transform: 'none' }],
      { duration: 270, easing: state.easing });
  }, { beat, label, headline, copy, verified, easing });
}

export async function showApproval(page: Page, show: boolean) {
  await page.locator('#pulse402-film').evaluate((host, visible) => {
    host.shadowRoot!.querySelector<HTMLElement>('.replay')!.hidden = !visible;
  }, show);
}
