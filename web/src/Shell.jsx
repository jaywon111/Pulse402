import { ArrowDown, ArrowUpRight, Bot, CircleAlert, FlaskConical, Radio, Square, Wallet, Wifi } from 'lucide-react';
import { DEFAULT_GATEWAY, EXPLORER, FAUCET, qday } from '../../shared/qday.mjs';
import { external } from './Receipts.jsx';
import { EdgeTrace } from './Trace.jsx';
import { playSfx } from './lib/sfx.js';

function Brand({ small = false }) {
  const size = small ? 26 : 36;
  return <a className={`brand${small ? ' brand-small' : ''}`} href="#top">
    <img width={size} height={size} src="/pulse.svg" alt="" />
    <span>Pulse<span className="brand-number">402</span></span>
  </a>;
}

export function ShellHeader({ wallet, pending, blocked, onWallet, live }) {
  const walletLabel = wallet ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : 'Connect wallet';
  return <header className="topbar">
    <div className="wrap topbar-inner">
      <a className="skip-link" href="#gateway">Skip to gateway</a>
      <Brand />
      <div className="topbar-actions">
        <a className={`network-chip${live ? ' network-live' : ''}`} href={EXPLORER} {...external} aria-label="QDay Aevum Testnet explorer" title={live ? 'Connected to QDay Aevum Testnet' : 'Target network: QDay Aevum Testnet'}>
          <span className="status-dot" aria-hidden="true" /><span className="network-full">{qday.name}</span><span className="network-short">Aevum</span><ArrowUpRight size={15} aria-hidden="true" />
        </a>
        <button className="button button-secondary wallet-button" type="button" disabled={pending || blocked} onClick={() => { playSfx("click"); onWallet(); }} title={wallet ? `Disconnect ${wallet.address}` : undefined} aria-label={wallet ? `Disconnect wallet ${wallet.address}` : undefined}>
          <Wallet size={16} aria-hidden="true" /><span className={wallet ? 'mono' : undefined}>{pending ? 'Connecting…' : walletLabel}</span>
        </button>
      </div>
    </div>
  </header>;
}

export function Intro() {
  return <section className="intro" data-enter aria-labelledby="hero-title">
    <div className="wrap intro-inner">
      <div className="intro-copy">
        <h1 id="hero-title">Pay-as-you-go<br className="hero-break" /> Wi-Fi &amp; compute</h1>
        <p>Buy a timed Wi-Fi pass for yourself or let an agent pay for one compute request. Set the most you’ll spend before you start.</p>
        <a className="text-link hero-link" href="#gateway">Try the gateway <ArrowDown size={16} aria-hidden="true" /></a>
      </div>
      <EdgeTrace />
    </div>
  </section>;
}

export function HowItWorks({ gateway }) {
  return <section className="wrap how-it-works" aria-labelledby="how-title">
    <div className="how-inner">
      <h2 id="how-title">How Pulse402 works</h2>
      <p>Pay in <strong>tUSD8</strong> only for the seconds you use or for one compute burst. Your spending cap limits the charge on {qday.name} (<span className="mono">{qday.id}</span>). Live payments go only to a verified gateway, such as <span className="gateway-mention">{gateway || DEFAULT_GATEWAY.name}</span>.</p>
    </div>
  </section>;
}

export function ModeTabs({ mode, setMode, status, offline, sessionActive }) {
  const modes = [
    { id: 'human', label: 'Human mode', subtitle: 'Wi-Fi & workspace', icon: Wifi },
    { id: 'agent', label: 'Agent mode', subtitle: 'HTTP 402 compute', icon: Bot },
  ];
  const connection = offline ? 'offline' : status?.mode;
  const Icon = connection === 'live' ? Radio : connection === 'dry-run' ? FlaskConical : CircleAlert;
  const label = { live: 'Live on Aevum', 'dry-run': 'Dry run', unavailable: 'Live unavailable', offline: 'Gateway offline' }[connection] ?? 'Checking gateway';
  return <div className="workspace-nav">
    <div className="mode-tabs" role="tablist" aria-label="Gateway modes" onKeyDown={(event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'human' : event.key === 'End' ? 'agent' : mode === 'human' ? 'agent' : 'human';
      setMode(next);
      document.getElementById(`tab-${next}`)?.focus();
    }}>
      {modes.map(({ id, label: name, subtitle, icon: TabIcon }) => <button key={id} id={`tab-${id}`} type="button" role="tab" aria-selected={mode === id} aria-controls={`mode-${id}`} tabIndex={mode === id ? 0 : -1} onClick={() => { playSfx("swosh"); setMode(id); }}>
        <TabIcon size={19} aria-hidden="true" /><span><strong>{name}</strong><small>{id === 'human' && sessionActive ? 'Session active' : subtitle}</small></span>
      </button>)}
    </div>
    <span className={`pill mode-badge mode-${connection ?? 'loading'}`} role="status"><Icon size={15} aria-hidden="true" />{label}</span>
  </div>;
}

export function BackgroundActivity({ mode, busy, canKill, onShow, onKill }) {
  const human = mode === 'human';
  return <div className="background-activity">
    <p role="status"><span className="status-dot" aria-hidden="true" />{human ? busy ? 'Workspace stop in progress.' : 'Your workspace session is still metering.' : 'Agent burst in progress.'}</p>
    <div><button className="text-link" type="button" onClick={onShow}>{human ? 'Show session' : 'Show burst'}</button>
      <button className="button button-danger" type="button" onClick={onKill} disabled={!canKill}><Square size={14} aria-hidden="true" />{human ? 'Stop workspace' : 'Stop agent'}</button></div>
  </div>;
}

export function ShellFooter() {
  return <footer className="footer"><div className="wrap footer-inner">
    <div className="footer-brand"><Brand small /><span className="footer-note">QDay Aevum Builder Challenge</span></div>
    <nav aria-label="Aevum resources"><span className="chain-number">Chain {qday.id}</span><a className="text-link muted-link" href={FAUCET} {...external}>Testnet faucet<ArrowUpRight size={15} aria-hidden="true" /></a><a className="text-link muted-link" href={EXPLORER} {...external}>Aevum Explorer<ArrowUpRight size={15} aria-hidden="true" /></a></nav>
  </div></footer>;
}
