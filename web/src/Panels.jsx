import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, BadgeCheck, Bot, Check, ChevronRight, CircleAlert,
  Clock3, Copy, KeyRound, LoaderCircle, LockKeyhole, Play, Server, ShieldCheck, Square, Terminal, Wallet, Wifi, Zap,
} from 'lucide-react';
import { costForSeconds, displayTusd, EXPLORER, secondsAtCap } from '../../shared/qday.mjs';
import { closed, external, FeaturedSessionReceipt, meteredTime, money, Receipt, ReceiptLink, SessionReceipt, shortHex } from './Receipts.jsx';
import { MeterGraphic } from './Trace.jsx';

export function Notice({ children, tone = 'pending' }) {
  if (!children) return null;
  const Icon = tone === 'error' ? CircleAlert : tone === 'success' ? Check : LoaderCircle;
  return <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}><Icon size={17} aria-hidden="true" /><span>{children}</span></div>;
}

function Field({ id, label, value, onChange, suffix, disabled, error, help, maxLength = 29, readOnly = false }) {
  const descriptions = [suffix && `${id}-unit`, (error || help) && `${id}-note`].filter(Boolean).join(' ');
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <div className={`input-shell${error ? ' input-error' : ''}`}><input id={id} type="text" inputMode={suffix ? 'decimal' : 'text'} autoComplete="off" spellCheck={false} maxLength={maxLength} value={value}
      onChange={(event) => onChange?.(event.target.value)} disabled={disabled} readOnly={readOnly} aria-invalid={error ? true : undefined} aria-describedby={descriptions || undefined} />
      {suffix && <span id={`${id}-unit`} className="unit">{suffix}</span>}</div>
    {(error || help) && <span id={`${id}-note`} className={`help${error ? ' field-error' : ''}`} role={error ? 'alert' : undefined}>{error || help}</span>}
  </div>;
}

function CopyButton({ value, label, children }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button className="button button-secondary copy-button" type="button" aria-label={copied ? 'Copied' : label} onClick={async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setFailed(false); }
    catch { setFailed(true); }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { setCopied(false); setFailed(false); }, 1800);
  }} title={failed ? 'Clipboard unavailable. Select and copy the text.' : label}>
    {copied ? <Check size={16} aria-hidden="true" /> : failed ? <CircleAlert size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
    {children && <span>{copied ? 'Copied' : failed ? 'Copy unavailable' : children}</span>}
    <span className="sr-only" role="status">{copied ? 'Copied to clipboard.' : failed ? 'Clipboard unavailable. Select and copy the text.' : ''}</span>
  </button>;
}

function PanelHeading({ icon: Icon, title, subtitle, children, id }) {
  return <div className="panel-heading">
    <span className="panel-icon"><Icon size={20} aria-hidden="true" /></span>
    <div className="heading-text"><h2 id={id}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
    {children && <div className="heading-action">{children}</div>}
  </div>;
}

function StateBadge({ state }) {
  const labels = {
    ready: 'Ready', checking: 'Connecting', offline: 'Unavailable', active: 'Session active',
    pending: 'In progress', settling: 'Settling', refunding: 'Refunding',
    settled: 'Settled', refunded: 'Refunded', complete: 'Complete', error: 'Needs attention',
  };
  return <span className={`pill readout-badge session-${state}`} role="status"><span className="status-dot" aria-hidden="true" />{labels[state] ?? labels.ready}</span>;
}

function LiveMeter({ session, budgetUnits, localReceipt }) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (session?.status !== 'active') return undefined;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 200);
    return () => clearInterval(timer);
  }, [session?.status, session?.id]);
  const active = session?.status === 'active';
  const deposit = BigInt(session?.depositAmount ?? budgetUnits ?? 0);
  const estimated = active ? Math.max(0, Math.min(session.expiresAt - session.startedAt, session.serverTime - session.startedAt + Math.max(0, clock - localReceipt))) : 0;
  const cap = active ? secondsAtCap(session.depositAmount, session.ratePerMinute) : 0n;
  const estimatedSeconds = BigInt(Math.floor(estimated / 1000)) * BigInt(session?.speed ?? 1);
  const seconds = active ? Math.max(session.secondsUsed, Number(estimatedSeconds < cap ? estimatedSeconds : cap)) : session?.secondsUsed ?? 0;
  const cost = session?.charged != null ? BigInt(session.charged) : session ? costForSeconds(seconds, session.ratePerMinute, deposit) : 0n;
  const fraction = deposit ? Number((cost * 10000n) / deposit) / 10000 : 0;
  return <div className="meter">
    <div className="meter-header"><h3><Activity size={17} aria-hidden="true" /> Session meter</h3><span className={`meter-state${active ? ' meter-live' : ''}`}><span className="status-dot" aria-hidden="true" />{active ? 'Metering' : session ? 'Stopped' : 'Idle'}</span></div>
    <div className="meter-time" aria-label={`${seconds} metered seconds`}>{meteredTime(seconds)}</div>
    <div className="meter-time-label">{closed(session) ? 'Time billed' : 'Metered time'}{session?.speed > 1 && <span> · {session.speed}x speed</span>}</div>
    <MeterGraphic fraction={Math.min(1, Math.max(0, fraction))} />
    <dl className="meter-totals" aria-label="Session amounts in tUSD8">
      <div><dt>{closed(session) ? 'Charged' : 'Used so far'}</dt><dd className="money-used">{displayTusd(cost)}</dd></div>
      <div><dt>{closed(session) ? 'Refunded' : 'Remaining'}</dt><dd>{deposit ? displayTusd(deposit - cost) : '—'}</dd></div>
      <div><dt>Cap <small>tUSD8</small></dt><dd>{deposit ? displayTusd(deposit) : '—'}</dd></div>
    </dl>
  </div>;
}

function EdgePass({ session, onCheck, check, busy }) {
  const pass = session?.status === 'active' ? session.accessKey : null;
  return <div className={`edge-pass${pass ? ' pass-unlocked' : ''}`}>
    <span className="pass-icon">{pass ? <KeyRound size={19} aria-hidden="true" /> : <LockKeyhole size={19} aria-hidden="true" />}</span>
    <div className="pass-body"><h3>Edge access pass</h3>
      {pass ? <><p>Simulated Wi-Fi access lasts until this session stops.</p><code className="copy-value">{pass}</code></> : <p>{session ? 'Access ends when the meter stops.' : 'Start a session to get a simulated Wi-Fi pass.'}</p>}
      {pass && check === 'verified' && <span className="pass-checked" role="status">Gateway confirmed your pass works.</span>}
    </div>
    {pass ? <div className="pass-actions"><button type="button" className="text-link" onClick={onCheck} disabled={busy || check === 'checking'}>{check === 'checking' ? 'Testing…' : 'Test pass'}<ChevronRight size={15} aria-hidden="true" /></button><CopyButton value={pass} label="Copy edge access pass" /></div> : <span className="pass-state">Locked</span>}
  </div>;
}

function KillButton({ onClick, disabled, className = '' }) {
  return <button className={`button button-danger ${className}`} type="button" onClick={onClick} disabled={disabled}><Square size={15} aria-hidden="true" />Kill switch</button>;
}

function ReplacementDeposit({ busy, recover }) {
  const [hash, setHash] = useState('');
  return <details className="recovery-row replacement-help">
    <summary>Replaced your deposit transaction?</summary>
    <form onSubmit={(event) => { event.preventDefault(); recover(hash.trim()); }} noValidate>
      <Field id="replacement-hash" label="Replacement transaction hash" value={hash} onChange={setHash} maxLength={66} disabled={busy} help="Paste the full hash from Aevum Explorer. This checks the existing deposit; it won’t charge you again." />
      <button className="button button-secondary" type="submit" disabled={busy || !hash.trim()}>Verify replacement</button>
    </form>
  </details>;
}

export function HumanPanel({ hidden, session, localReceipt, budget, setBudget, speed, setSpeed, status, offline, wallet, walletKind, connecting, walletBusy, budgetUnits,
  activate, connectWallet, featuredSource, seeRealSession, stop, recover, directRefund, savedSessionId, pendingOpen, refund, operation, error, budgetError, passCheck, onCheckPass, onClear, onForget }) {
  const tracked = Boolean(session && !closed(session));
  const active = session?.status === 'active';
  const connectionState = offline || status?.mode === 'unavailable' ? 'offline' : status ? 'ready' : 'checking';
  const restoring = Boolean(savedSessionId && !session);
  const refundPending = refund?.state === 'pending';
  const locked = Boolean(operation || tracked || pendingOpen || restoring || refundPending);
  const live = status?.mode === 'live';
  const terms = tracked ? session : pendingOpen?.quote;
  const appliedRate = terms?.ratePerMinute ?? status?.gateway.ratePerMinute;
  const displayRate = appliedRate == null ? '—' : displayTusd(appliedRate);
  const displayBudget = terms?.depositAmount ? displayTusd(terms.depositAmount) : budget;
  const displaySpeed = terms?.speed ?? speed;
  const needsWallet = !wallet || (live && walletKind !== 'injected');
  const guest = needsWallet && !locked;
  const showFeatured = Boolean(featuredSource && !locked);
  const startDisabled = locked || connecting || walletBusy || (!needsWallet && connectionState !== 'ready');
  const failure = error || session?.settlementError;
  const waiting = operation || (restoring ? 'Restoring your saved session…' : tracked && !active ? (
    session.status === 'refunding' ? 'Pass revoked. Waiting for the refund to confirm.' : 'Meter stopped. Waiting for settlement to confirm.'
  ) : '');
  const badgeState = failure ? 'error' : operation || pendingOpen || restoring || refundPending ? 'pending' : refund?.state === 'confirmed' ? 'refunded' : session?.status ?? connectionState;
  return <div id="mode-human" role="tabpanel" aria-labelledby="tab-human" hidden={hidden} className="panel session-panel app-frame">
    <PanelHeading id="workspace-title" icon={Wifi} title="Workspace session" subtitle="Set a cap for a pay-as-you-go Wi-Fi pass. End the session to pay for time used and get the rest back."><StateBadge state={badgeState} /></PanelHeading>
    <form className="session-grid" onSubmit={(event) => { event.preventDefault(); if (startDisabled) return; if (needsWallet) connectWallet(); else activate(); }} noValidate>
      <div className="session-config">
        <div className="session-settings">
          <div className="session-fields">
            <Field id="human-budget" label="Spending cap" value={displayBudget} onChange={setBudget} suffix="tUSD8" disabled={locked} error={budgetError} help="The most you can be charged." />
            <Field id="human-rate" label="Gateway rate" value={displayRate} suffix="tUSD8/min" readOnly help="Set by the gateway." />
          </div>
          <fieldset className="speed-field" disabled={locked} aria-describedby="speed-note">
            <legend>Demo speed</legend>
            <div className="speed-options">
              {[[1, '1x'], [10, '10x'], [60, '1s = 1m']].map(([value, label]) => <label className="speed-choice" key={value}>
                <input type="radio" name="speed" value={value} checked={displaySpeed === value} onChange={() => setSpeed(value)} />
                <span>{label}</span>
              </label>)}
            </div>
            <p id="speed-note" className="help">{displaySpeed === 1 ? 'Real time. Speed is fixed when you start.' : `Every real second counts as ${displaySpeed === 60 ? 'one metered minute' : '10 metered seconds'}.${live ? ' This changes your live charge.' : ''}`}</p>
          </fieldset>
        </div>
        <div className="session-actions">
          <div className="action-buttons">
            {active ? <><button className="button button-primary" type="button" onClick={() => stop('settle')} disabled={Boolean(operation) || refundPending}><Square size={15} aria-hidden="true" />End &amp; Settle</button>
              <KillButton className="mobile-kill" onClick={() => stop('kill')} disabled={Boolean(operation) || refundPending} /></>
              : pendingOpen && !refundPending ? <button className="button button-primary" type="button" onClick={() => recover()} disabled={Boolean(operation)}><ArrowDownToLine size={17} aria-hidden="true" />Recover session</button>
              : <button id="start-session" className="button button-primary" type="submit" disabled={startDisabled}>{needsWallet ? <Wallet size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}{needsWallet ? connecting ? 'Connecting…' : 'Connect wallet' : 'Start session'}<ArrowRight className="button-tail" size={16} aria-hidden="true" /></button>}
          </div>
          {guest && <button className="text-link muted-link" type="button" onClick={seeRealSession} aria-controls="session-readout">See a real session<ChevronRight size={15} aria-hidden="true" /></button>}
          {wallet && !needsWallet && <div className="wallet-inline"><Wallet size={17} aria-hidden="true" /><div><span>{walletKind === 'demo' ? 'Demo burner wallet' : 'Connected wallet'}</span><code title={wallet.address}>{shortHex(wallet.address)}</code></div><CopyButton value={wallet.address} label="Copy wallet address" /></div>}
        </div>
        {(waiting || failure) && <div className="panel-feedback"><Notice tone={failure ? 'error' : 'pending'}>{failure || waiting}</Notice></div>}
      </div>
      <div id="session-readout" className="session-readout" data-featured={featuredSource ?? ""} data-locked={String(locked)}>
        <span className="sr-only" role="status">{showFeatured ? (featuredSource === 'conflict' ? 'The saved session could not be verified.' : 'Past workspace session receipt shown.') : ''}</span>
        {showFeatured ? <FeaturedSessionReceipt source={featuredSource} /> : <LiveMeter session={session} budgetUnits={budgetUnits} localReceipt={localReceipt} />}
      </div>
    </form>
    {restoring && onForget && <div className="panel-feedback"><button className="text-link muted-link" type="button" onClick={onForget}>Forget saved session</button></div>}
    <EdgePass session={session} onCheck={onCheckPass} check={passCheck} busy={Boolean(operation)} />
    {((session?.mode === 'live' && tracked) || pendingOpen?.txHash || refundPending) && <div className="recovery-row">
      <button className="text-link muted-link" type="button" onClick={directRefund} disabled={Boolean(operation) || connecting}>{refundPending ? 'Check wallet refund' : 'Refund directly from wallet'} <ArrowUpRight size={15} aria-hidden="true" /></button>
    </div>}
    {pendingOpen?.txHash && !refundPending && !active && <ReplacementDeposit busy={Boolean(operation)} recover={recover} />}
    <SessionReceipt session={session} pending={pendingOpen} refund={refund} onClear={onClear} />
  </div>;
}

const progress = [
  { label: 'Request a price', detail: '402 Payment Required' },
  { label: 'Authorize & pay', detail: 'Check the gateway and cap' },
  { label: 'Retry with proof', detail: '200 OK + output' },
];

export function AgentPanel({ hidden, status, offline, busy, budget, budgetError, setBudget, run, retry, ownWallet, connecting, walletBusy, connectWallet, pendingProof, events, error, result }) {
  const completed = result ? 3 : events.some((e) => e.phase === 'retry') || pendingProof?.txHash ? 2 : events.some((e) => e.phase === 'challenge') ? 1 : 0;
  const connectionState = offline || status?.mode === 'unavailable' ? 'offline' : status ? 'ready' : 'checking';
  const startDisabled = busy || (!pendingProof && (connectionState !== 'ready' || connecting || walletBusy));
  const last = events.at(-1);
  const duration = result?.payment.secondsUsed ?? status?.policy.agentSeconds;
  const runLabel = busy ? 'Running agent…' : pendingProof ? (pendingProof.txHash || !pendingProof.sponsored ? 'Retry payment proof' : 'Check guest payment') : 'Run AI Agent Burst';
  return <div id="mode-agent" role="tabpanel" aria-labelledby="tab-agent" hidden={hidden} className="panel agent-panel app-frame">
    <PanelHeading icon={Bot} title="Pay-per-request compute" subtitle="The agent asks for a price, checks who gets paid and how much, then shows the result after payment.">
      <StateBadge state={busy ? 'pending' : result ? 'complete' : error ? 'error' : connectionState} />
    </PanelHeading>
    <div className="agent-config">
      <form className="agent-form" onSubmit={(event) => { event.preventDefault(); if (startDisabled) return; if (pendingProof) retry(); else run(); }} noValidate>
        <Field id="agent-budget" label="Agent spending cap" value={budget} onChange={setBudget} suffix="tUSD8" disabled={busy || Boolean(pendingProof)} error={budgetError} help="The most the agent can pay for one request." />
        <div className="agent-actions">
          <button className="button button-primary agent-run" type="submit" disabled={startDisabled}>
            {busy ? <LoaderCircle className="spinner" size={17} aria-hidden="true" /> : <Zap size={17} aria-hidden="true" />}
            {runLabel}<ArrowRight className="button-tail" size={16} aria-hidden="true" />
          </button>
          <div className="agent-payment-choice">
            {!ownWallet ? <button className="text-link muted-link" type="button" onClick={connectWallet} disabled={connecting || walletBusy}>or connect wallet to pay yourself</button>
              : <span className="help">New bursts use your wallet.</span>}
          </div>
        </div>
      </form>
      <div className="agent-route"><code><span>GET</span> /api/edge-compute</code>{status?.policy && <span>One burst: <b className="mono">{money(status.policy.agentPrice)}</b> · {status.policy.agentSeconds}s metered</span>}</div>
    </div>
    {(error || busy) && <div className="panel-feedback"><Notice tone={error ? 'error' : 'pending'}>{error || (last ? `${last.title}. ${last.detail}` : 'Requesting a price from the gateway…')}</Notice></div>}
    <ol className="agent-steps" aria-label="Payment steps">{progress.map((step, i) => <li className={i < completed ? 'step-done' : busy && i === completed ? 'step-running' : ''} key={step.label} aria-current={busy && i === completed ? 'step' : undefined}>
      <span className="step-index" aria-hidden="true">{i < completed ? <Check size={15} /> : i + 1}</span><div><strong>{step.label}</strong><span>{step.detail}</span></div>
    </li>)}</ol>
    {result && <Receipt title="Compute receipt" mode={result.mode} hash={result.payment.txHash}
      detail={result.sponsored ? 'The guest wallet paid for this burst.' : undefined} facts={[
      [result.mode === 'dry-run' ? 'Simulated charge' : 'Charged', money(result.payment.charged)], ['Spending cap', money(result.payment.maxBudget)],
      ...(duration == null ? [] : [['Metered time', `${duration}s`]]),
    ]} />}
    {pendingProof?.txHash && !result && <Receipt title="Burst payment submitted" mode="live" state="pending" hash={pendingProof.txHash}
      detail={busy ? 'Waiting for the gateway to verify the payment and return the output.' : 'Retry the existing proof to get the output. This does not send another payment.'} />}
    <div className="inspector">
      <div className="inspector-title"><h3><Terminal size={17} aria-hidden="true" />HTTP inspector</h3><span>Request / response</span></div>
      {events.length === 0 ? <div className="inspector-empty"><p>{busy ? 'Waiting for a response from the gateway.' : 'Run a burst to see the price headers, payment proof, and compute response.'}</p></div> : <ol className="event-log" aria-label="HTTP 402 request log">
        {events.map((event, index) => <li key={`${event.phase}-${index}`}>
          <div className="log-row"><time className="log-time">{event.time}</time>{event.status && <span className={`http-status http-${event.status}`}>{event.status}</span>}<strong>{event.title}</strong></div>
          <p>{event.detail}</p>
          {event.headers && <pre tabIndex={0} aria-label="Raw HTTP 402 response headers">{Object.entries(event.headers).map(([name, value]) => `${name}: ${value ?? '(missing)'}`).join('\n')}</pre>}
          {event.hash && <ReceiptLink hash={event.hash} label={event.stage?.startsWith('approval') ? 'Token approval' : 'Burst payment'} showHash />}
        </li>)}
      </ol>}
      {result && <div className="compute-output">
        <div className="output-heading"><Check size={18} aria-hidden="true" /><strong>Edge checksum returned</strong><span className="pill http-200">200 OK</span></div>
        <pre tabIndex={0} aria-label="Compute response">{JSON.stringify(result.compute, null, 2)}</pre>
      </div>}
    </div>
  </div>;
}

export function SafetyRail({ status, mode, session, budget, canKill, kill }) {
  const live = status?.mode === 'live' && status.gateway.verified;
  const simulation = status?.mode === 'dry-run';
  const human = mode === 'human';
  const speedLimit = status?.policy.sessionTimeoutSeconds / 3600;
  const gateway = status?.gateway;
  return <aside className="safety-rail" aria-label="Safety and payee registry">
    <section className="panel safety-panel" aria-labelledby="safety-title">
      <PanelHeading id="safety-title" icon={ShieldCheck} title="Safety & controls" />
      <ul className="safety-list">
        <li><LockKeyhole size={18} aria-hidden="true" /><div><strong>Hard spending cap</strong><p>{budget ? <>Charges can’t exceed <b className="mono">{money(budget)}</b> (excludes gas fees).</> : 'Your signed budget is the most the gateway can charge.'}</p></div></li>
        <li><BadgeCheck className={live ? 'positive' : ''} size={19} aria-hidden="true" /><div><strong>Verified payee check</strong><p>{simulation ? 'The demo uses a simulated payee. No tokens move.' : 'Live payments check the gateway against the onchain registry.'}</p></div></li>
        <li><Clock3 size={19} aria-hidden="true" /><div><strong>{human ? 'Automatic stop & refund' : 'One payment per burst'}</strong><p>{human ? `The meter stops at your cap${speedLimit ? ` or after ${speedLimit} hours` : ''}. Unused funds are returned.` : 'The agent pays only the quoted price after checking your cap.'}</p></div></li>
      </ul>
      <div className={`safety-action${human && session?.status === 'active' ? ' safety-mobile-hidden-button' : ''}`}>
        <KillButton onClick={kill} disabled={!canKill} />
        <p>{human ? 'Stops access immediately and requests a full refund for an open session.' : 'Stops the agent. A submitted payment can’t be reversed; its proof can still be retried.'}</p>
      </div>
    </section>
    <section className="panel gateway-panel" aria-labelledby="registry-title">
      <PanelHeading id="registry-title" icon={Server} title="Gateway registry" />
      <div className="registry-body">
        <div className="gateway-name"><span>{gateway?.name ?? 'Gateway status pending'}</span>{live && <BadgeCheck className="positive" size={18} aria-label="Onchain verified" />}</div>
        {gateway && <p>{simulation ? 'Demo gateway · not verified onchain' : live ? gateway.verifiedBadge?.replace(`${gateway.name} · `, '') || 'Verified onchain' : 'No live payments accepted'}</p>}
        <dl className="registry-data">
          <div><dt>Rate per minute</dt><dd>{gateway ? money(gateway.ratePerMinute) : '—'}</dd></div>
          <div><dt>Gateway cap</dt><dd>{gateway ? money(gateway.maxCapPerSession) : '—'}</dd></div>
          {live && <div><dt>Payee</dt><dd><a className="text-link" href={`${EXPLORER}/address/${gateway.recipient}`} {...external} title={gateway.recipient}>{shortHex(gateway.recipient)} <ArrowUpRight size={13} aria-hidden="true" /></a></dd></div>}
        </dl>
        <a className="text-link registry-link" href={live ? `${EXPLORER}/address/${status.meter}` : EXPLORER} {...external}>{live ? 'View PulseMeter contract' : 'Open Aevum Explorer'}<ArrowUpRight size={15} aria-hidden="true" /></a>
      </div>
    </section>
  </aside>;
}
