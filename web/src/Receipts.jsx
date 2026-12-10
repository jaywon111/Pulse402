import { ArrowUpRight, Check, Clock3, FlaskConical, ReceiptText, TriangleAlert } from 'lucide-react';
import { FEATURED_SESSION } from '../../shared/featured-session.mjs';
import { displayTusd, txLink } from '../../shared/qday.mjs';

export const external = { target: '_blank', rel: 'noreferrer' };
export const closed = (session) => ['settled', 'refunded'].includes(session?.status);
export const shortHex = (value) => value && value.length > 17 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
export const money = (units) => `${displayTusd(units)} tUSD8`;

export function meteredTime(value, compact = false) {
  const h = Math.floor(value / 3600);
  const m = Math.floor(value % 3600 / 60);
  const s = value % 60;
  return (compact && h === 0 ? [m, s] : [h, m, s]).map((n) => String(n).padStart(2, '0')).join(':');
}

export function ReceiptLink({ hash, label = 'View on Aevum Explorer', showHash = false }) {
  const href = txLink(hash);
  return href ? <a className="text-link receipt-link" href={href} {...external} title={hash}>
    {label}{showHash && <code>{shortHex(hash)}</code>}<ArrowUpRight size={15} aria-hidden="true" />
  </a> : null;
}

export function Receipt({ title, mode, state = 'confirmed', detail, facts = [], hash, transactionLabel, showHash = true, badgeLabel, footer }) {
  const demo = mode === 'dry-run';
  const Icon = state === 'error' ? TriangleAlert : state === 'pending' ? Clock3 : demo ? FlaskConical : Check;
  const badge = badgeLabel ?? (state === 'error' ? 'Not confirmed' : state === 'pending' ? 'Awaiting confirmation' : demo ? 'Dry run' : 'Confirmed');
  return <section className={`receipt receipt-${state}`} aria-label={title}>
    <div className="receipt-heading"><ReceiptText size={19} aria-hidden="true" /><h3>{title}</h3><span className="pill receipt-badge"><Icon size={14} aria-hidden="true" />{badge}</span></div>
    {detail && <p className="receipt-detail">{detail}</p>}
    {facts.length > 0 && <dl className="receipt-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {(hash || demo || footer || state === 'confirmed') && <div className="receipt-footer">
      {demo ? <span>No testnet tokens moved.</span> : hash ? <ReceiptLink hash={hash} label={transactionLabel} showHash={showHash} /> : state === 'confirmed' && <span>No transaction hash was supplied by the gateway.</span>}
      {footer}
    </div>}
  </section>;
}

export function FeaturedSessionReceipt({ source }) {
  const { secondsUsed, depositAmount, charged, refunded, openTx, settleTx, gatewayName } = FEATURED_SESSION;
  if (source === 'conflict') return <Receipt title="Past workspace session" mode="live" state="error"
    detail="The gateway couldn’t match the saved receipt on Aevum. Try checking the session again." />;
  return <Receipt title="Past workspace session" mode="live" badgeLabel={source === 'live' ? 'Checked on Aevum' : 'Saved receipt'}
    detail={`Settled on Aevum at ${gatewayName}. Viewing this receipt doesn’t charge your wallet.`} facts={[
      ['Metered time', meteredTime(secondsUsed, true)], ['Deposit', money(depositAmount)],
      ['Charged', money(charged)], ['Refunded', money(refunded)],
    ]} footer={<ReceiptLink hash={settleTx} label="View settlement" />} hash={openTx} transactionLabel="View deposit" showHash={false} />;
}

const stopReasons = {
  ended: 'You ended the session. The remaining balance was returned to the payer.',
  'budget-cap': 'The meter stopped at your spending cap.',
  'time-limit': 'The meter stopped at the session time limit.',
  'kill-switch': 'The kill switch revoked the pass and returned the full deposit.',
  'clock-anomaly': 'The gateway detected a clock issue and returned the full deposit.',
};

export function SessionReceipt({ session, pending, refund, onClear }) {
  if (!session && !pending && !refund) return null;
  if (pending && refund?.openTxHash !== pending.txHash) return <Receipt title="Deposit submitted" mode="live" state="pending" hash={pending.txHash}
    detail="Recover the session after the gateway confirms the deposit." facts={[[ 'Deposit', money(pending.quote.depositAmount) ]]} />;
  if (refund?.state === 'confirmed' || closed(session)) {
    const isRefund = refund?.state === 'confirmed' || session.status === 'refunded';
    const details = isRefund && refund?.state === 'confirmed' ? refund : session;
    return <Receipt title={isRefund ? 'Session refunded' : 'Session settled'} mode={details.mode} hash={details.txHash}
      detail={refund?.state === 'confirmed' ? 'Your wallet closed the session and recovered the full deposit.' : stopReasons[session.stopReason]}
      facts={[
        ['Metered time billed', meteredTime(details.secondsUsed)],
        [details.mode === 'dry-run' ? 'Simulated charge' : 'Charged', money(details.charged)],
        [details.mode === 'dry-run' ? 'Simulated refund' : 'Refunded', money(details.refunded)],
      ]}
      footer={<>
        <ReceiptLink hash={session?.openTxHash ?? refund?.openTxHash} label="View deposit" />
        <button className="text-link muted-link" type="button" onClick={onClear}>Dismiss receipt</button>
      </>} />;
  }
  if (refund) return <Receipt title={refund.state === 'error' ? 'Wallet refund needs a check' : 'Wallet refund submitted'} mode="live" state={refund.state} hash={refund.txHash}
    detail={refund.state === 'error' ? refund.message : 'Waiting for the refund transaction on QDay Aevum Testnet.'}
    facts={refund.depositAmount ? [['Deposit', money(refund.depositAmount)]] : []} />;
  if (session?.status === 'active') return <Receipt title="Session opened" mode={session.mode} hash={session.openTxHash}
    detail={session.mode === 'dry-run' ? 'Your simulated pass is active.' : 'Your deposit is confirmed and your simulated pass is active.'}
    facts={[
      [session.mode === 'dry-run' ? 'Simulated deposit' : 'Deposit', money(session.depositAmount)],
      ['Opened at', new Date(session.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })],
    ]} />;
  if (session) return <Receipt title={session.status === 'refunding' ? 'Refund in progress' : 'Settlement in progress'} mode={session.mode} state="pending" hash={session.txHash}
    detail="Access has stopped. The gateway is checking the onchain outcome."
    facts={[[session.status === 'refunding' ? 'Deposit' : 'Metered time', session.status === 'refunding' ? money(session.depositAmount) : meteredTime(session.secondsUsed)]]} />;
  return null;
}
