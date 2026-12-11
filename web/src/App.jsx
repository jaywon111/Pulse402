import { useCallback, useEffect, useRef, useState } from 'react';
import { createPublicClient, http, parseEventLogs } from 'viem';
import { AgentPanel, HumanPanel, Notice, SafetyRail } from './Panels.jsx';
import { closed } from './Receipts.jsx';
import { BackgroundActivity, HowItWorks, Intro, ModeTabs, ShellFooter, ShellHeader } from './Shell.jsx';
import { bearer, checkSharedTerms, makeApi, retryPending, runAgent, submitBurstProof, submitSponsoredPayment } from '../../shared/api.mjs';
import { FEATURED_SESSION } from '../../shared/featured-session.mjs';
import { displayTusd, humanAuthorization, parseTusd, qday, TX_PATTERN } from '../../shared/qday.mjs';
import { burnerWallet, injectedWallet } from '../../shared/wallet.mjs';
import config from './contract-config.json';
import { playSfx } from './lib/sfx.js';

const api = makeApi(__PULSE_API_URL__);
const chain = createPublicClient({ chain: qday, transport: http(undefined, { timeout: 8500, retryCount: 1 }) });
const WORKSPACE = 'pulse402.workspace.v1';
const AGENT = 'pulse402.agent.v1';
const WALLET_REFUND = 'pulse402.refund.v1';
const START_WITH = '2.00';
const FEATURED_CONFLICT = new Set(['PROOF_MISMATCH', 'TX_REVERTED', 'WRONG_TOKEN', 'GATEWAY_UNVERIFIED']);
const NO_SPONSOR_RETRY = new Set(['SPONSOR_UNAVAILABLE', 'SPONSOR_FAILED', 'SPONSOR_UNCERTAIN', 'SPONSOR_UNFUNDED', 'SPONSOR_NOT_SENT', 'SPONSOR_BUSY', 'SPONSOR_LIMIT', 'SPONSOR_BUDGET', 'BUDGET_CAP']);

function load(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); }
  catch { return null; }
}
function save(key, value) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch { /* The current tab still keeps the state in memory. */ }
}
function showError(error) {
  if (error?.name === 'AbortError') return 'The request was stopped.';
  if (error?.code === 4001 || error?.name === 'UserRejectedRequestError' || error?.walk?.((cause) => cause?.code === 4001)) return 'You canceled the wallet request. You can try again.';
  const text = String(error?.shortMessage ?? error?.message ?? 'The request could not be completed.');
  if (text === 'Failed to fetch' || text === 'Load failed') return 'Could not reach the gateway. Check the connection and try again.';
  if (error?.status === 425) return 'The transaction has not confirmed yet. Check the receipt or retry without paying again.';
  return text.split('\n')[0].slice(0, 250);
}
function unitsOrNull(value) {
  try { return parseTusd(value); }
  catch { return null; }
}
const walletSteps = {
  allowance: 'Checking whether tUSD8 approval is needed…', approving: 'Confirm tUSD8 approval in your wallet…',
  'approval-submitted': 'Waiting for the token approval…', 'approval-confirmed': 'Token approval confirmed…',
  submitting: 'Confirm the transaction in your wallet…', submitted: 'Transaction submitted. Waiting for confirmation…',
};
const clockTime = () => new Date().toLocaleTimeString('en-GB', { hour12: false });

export default function App() {
  const [mode, setMode] = useState('human');
  const [status, setStatus] = useState(null);
  const [offline, setOffline] = useState(false);
  const [statusNonce, setStatusNonce] = useState(0);
  const [wallet, setWallet] = useState(null);
  const [walletKind, setWalletKind] = useState(null);
  const browserWallet = walletKind === 'injected' ? wallet : null;
  const [connecting, setConnecting] = useState(false);
  const connectingGuard = useRef(false);
  const [globalError, setGlobalError] = useState('');
  const burner = useRef(null);
  const [budget, setBudget] = useState(START_WITH);
  const [speed, setSpeed] = useState(1);
  const [auth, setAuth] = useState(() => load(WORKSPACE)?.auth ?? null);
  const [pendingOpen, setPendingOpen] = useState(() => load(WORKSPACE)?.pending ?? null);
  const [gatewaySession, setSession] = useState(null);
  const [localReceipt, setLocalReceipt] = useState(Date.now);
  const [operation, setOperation] = useState('');
  const [humanError, setHumanError] = useState('');
  const [featuredSource, setFeaturedSource] = useState(null);
  const featuredAbort = useRef(null);
  const [budgetError, setBudgetError] = useState('');
  const [passCheck, setPassCheck] = useState('');
  const passRequest = useRef(null);
  const [pollError, setPollError] = useState('');
  const [canForget, setCanForget] = useState(false);
  const [refund, setRefund] = useState(() => load(WALLET_REFUND));
  const session = refund?.state === 'confirmed' && (!gatewaySession || gatewaySession.id === refund.id)
    ? { ...gatewaySession, ...refund, accessKey: null, settlementError: null }
    : gatewaySession;
  const opGuard = useRef(false);
  const epoch = useRef(0);
  const [agentBudget, setAgentBudget] = useState(() => {
    const saved = load(AGENT)?.maxBudget;
    return typeof saved === 'string' && /^\d{1,29}$/.test(saved) ? displayTusd(saved) : '0.10';
  });
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentError, setAgentError] = useState('');
  const [agentBudgetError, setAgentBudgetError] = useState('');
  const [events, setEvents] = useState([]);
  const [agentResult, setAgentResult] = useState(null);
  const [pendingProof, setPendingProof] = useState(() => load(AGENT));
  const agentAbort = useRef(null);
  const agentUsesWallet = useRef(false);
  const sentProof = useRef(pendingProof);
  const sessionActive = Boolean(session && !closed(session));

  useEffect(() => {
    const abort = new AbortController();
    const timeout = setTimeout(() => { setOffline(true); abort.abort(); }, 8000);
    api('/api/status', { signal: abort.signal }).then(({ data }) => {
      if (abort.signal.aborted) return;
      setStatus(data);
      setOffline(false);
    }).catch(() => { if (!abort.signal.aborted) setOffline(true); }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); abort.abort(); };
  }, [statusNonce]);

  useEffect(() => {
    const provider = window.ethereum;
    if (!provider?.on || walletKind !== 'injected') return undefined;
    const reset = () => { setWallet(null); setWalletKind(null); };
    provider.on('accountsChanged', reset);
    provider.on('disconnect', reset);
    return () => { provider.removeListener?.('accountsChanged', reset); provider.removeListener?.('disconnect', reset); };
  }, [walletKind]);

  const updateSession = useCallback((next) => {
    setSession(next);
    setLocalReceipt(Date.now());
    if (next.status !== 'active') {
      passRequest.current?.abort();
      setPassCheck('');
    }
  }, []);

  useEffect(() => {
    if (!auth || closed(session)) return undefined;
    const abort = new AbortController();
    let timer;
    const pull = async () => {
      const identity = epoch.current;
      let nextDelay = 1000;
      try {
        const { data } = await api(`/api/sessions/${auth.id}`, { headers: bearer(auth.credential), signal: abort.signal });
        if (!abort.signal.aborted && identity === epoch.current && !opGuard.current) {
          updateSession(data.session);
          setPollError('');
          setCanForget(false);
        }
        if (data.session.status !== 'active' && !closed(data.session)) nextDelay = 1800;
      } catch (error) {
        if (!abort.signal.aborted && identity === epoch.current) {
          setCanForget(error.status === 401);
          setPollError(error.status === 401 ? 'This gateway no longer recognizes the saved session.' : 'Could not refresh the meter. Reconnecting…');
          nextDelay = 2500;
        }
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(pull, nextDelay);
      }
    };
    pull();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [auth, session?.status, updateSession]);

  useEffect(() => () => { agentAbort.current?.abort(); passRequest.current?.abort(); featuredAbort.current?.abort(); }, []);

  async function seeRealSession() {
    setFeaturedSource((current) => current ?? 'saved');
    if (featuredAbort.current) return;
    const abort = new AbortController();
    featuredAbort.current = abort;
    const timeout = setTimeout(() => abort.abort(), 15_000);
    try {
      const { data } = await api('/api/sessions/featured', { signal: abort.signal });
      if (abort.signal.aborted) return;
      const matches = Object.entries(FEATURED_SESSION).every(([key, value]) => data.session?.[key] === value);
      if (data.source === 'live') setFeaturedSource(matches ? 'live' : 'conflict');
      else if (!matches) setFeaturedSource('conflict');
    } catch (error) {
      if (!abort.signal.aborted && FEATURED_CONFLICT.has(error.code)) setFeaturedSource('conflict');
    } finally {
      clearTimeout(timeout);
      if (featuredAbort.current === abort) featuredAbort.current = null;
    }
  }

  async function connectWallet(report = setGlobalError) {
    if (connectingGuard.current || opGuard.current || agentUsesWallet.current) return;
    setGlobalError('');
    report('');
    if (!window.ethereum) {
      report('No browser wallet found. Open Pulse402 in a wallet browser to connect, or try a guest action.');
      return;
    }
    connectingGuard.current = true;
    setConnecting(true);
    try { setWallet(await injectedWallet(window.ethereum)); setWalletKind('injected'); }
    catch (error) { report(showError(error)); }
    finally { connectingGuard.current = false; setConnecting(false); }
  }

  function toggleWallet() {
    if (opGuard.current || agentUsesWallet.current || connectingGuard.current) return;
    if (!browserWallet) return connectWallet();
    setWallet(null);
    setWalletKind(null);
    setGlobalError('');
  }

  function chooseBurner() {
    if (connectingGuard.current || status?.mode === 'live') throw new Error('Use a funded Aevum wallet for live transactions.');
    burner.current ??= burnerWallet();
    setWallet(burner.current);
    setWalletKind('demo');
    return burner.current;
  }

  function setNewAuth(next) {
    setAuth(next);
    setPendingOpen(null);
    save(WORKSPACE, next ? { auth: next } : null);
  }
  function setPending(next) {
    setPendingOpen(next);
    save(WORKSPACE, next ? { pending: next } : auth ? { auth } : null);
  }
  async function attach({ quote, signature, txHash }) {
    const { data } = await retryPending(() => api('/api/sessions', {
      body: { quoteId: quote.id, signature, ...(txHash ? { txHash } : {}) },
    }));
    updateSession(data.session);
    setNewAuth({ id: data.session.id, credential: data.credential });
    setPollError('');
  }

  async function activate() {
    if (opGuard.current || connectingGuard.current || !status || offline || status.mode === 'unavailable' || sessionActive || pendingOpen || refund?.state === 'pending' || (auth && !closed(session))) return;
    setGlobalError('');
    setHumanError('');
    setBudgetError('');
    let maxBudget;
    try {
      maxBudget = parseTusd(budget);
      if (maxBudget > BigInt(status.gateway.maxCapPerSession)) throw new Error(`Use ${displayTusd(status.gateway.maxCapPerSession)} tUSD8 or less.`);
    } catch (error) {
      setBudgetError(error.message);
      document.getElementById('human-budget')?.focus();
      return;
    }
    if (status.mode === 'live' && walletKind !== 'injected') {
      setHumanError('Connect a funded Aevum test wallet before starting a live session.');
      return;
    }
    clearReceipt();
    featuredAbort.current?.abort();
    setFeaturedSource(null);
    opGuard.current = true;
    try {
      const openingWallet = wallet ?? chooseBurner();
      setOperation('Requesting the gateway’s price and cap…');
      const { data: { quote } } = await api('/api/sessions/quote', { body: { payer: openingWallet.address, maxBudget: String(maxBudget), ratePerMinute: status.gateway.ratePerMinute, speed } });
      checkSharedTerms(quote, status);
      if (quote.depositAmount !== String(maxBudget) || quote.speed !== speed || quote.payer.toLowerCase() !== openingWallet.address.toLowerCase()) {
        throw new Error('The quote changed the payer, spending cap, or speed. No payment was sent.');
      }
      setOperation(walletKind === 'injected' ? 'Sign your spending cap and rate in your wallet…' : 'Signing your demo session…');
      const signature = await openingWallet.signMessage(humanAuthorization(quote));
      const pending = { quote, signature };
      if (quote.mode === 'live') {
        pending.txHash = await openingWallet.openSession(quote, config, ({ stage, hash }) => {
          setOperation(walletSteps[stage] ?? 'Preparing the deposit…');
          if (stage === 'submitted') setPending({ ...pending, txHash: hash });
        });
        setPending(pending);
      }
      setOperation(quote.mode === 'live' ? 'Checking the deposit confirmation on Aevum…' : 'Opening a dry-run session…');
      await attach(pending);
      rememberRefund(null);
    } catch (error) { setHumanError(showError(error)); }
    finally { opGuard.current = false; setOperation(''); }
  }

  async function recover(replacement) {
    if (!pendingOpen || opGuard.current || refund?.state === 'pending') return;
    const txHash = replacement ?? pendingOpen.txHash;
    if (!TX_PATTERN.test(txHash)) {
      setHumanError('Enter the full transaction hash from Aevum Explorer.');
      return;
    }
    opGuard.current = true;
    setOperation('Checking your deposit transaction…');
    setHumanError('');
    try { await attach({ ...pendingOpen, txHash }); rememberRefund(null); }
    catch (error) {
      if (txHash.toLowerCase() === pendingOpen.txHash.toLowerCase() && ['TX_REVERTED', 'TX_FAILED'].includes(error.code)) setPending(null);
      setHumanError(showError(error));
    }
    finally { opGuard.current = false; setOperation(''); }
  }

  async function stop(action) {
    if (!auth || session?.status !== 'active' || opGuard.current) return;
    opGuard.current = true;
    epoch.current += 1;
    setOperation(action === 'kill' ? 'Stopping access and requesting a refund…' : 'Stopping the meter…');
    setHumanError('');
    setPollError('');
    try {
      const { data } = await api(`/api/sessions/${auth.id}/${action}`, { method: 'POST', headers: bearer(auth.credential) });
      updateSession(data.session);
    } catch (error) { setHumanError(showError(error)); }
    finally { opGuard.current = false; setOperation(''); }
  }

  function rememberRefund(next) {
    setRefund(next);
    save(WALLET_REFUND, next);
  }

  async function refundFromWallet() {
    let submitted = refund?.state === 'pending' ? refund : null;
    if (opGuard.current || connectingGuard.current || refund?.state === 'confirmed' || (!submitted && !pendingOpen && (!session?.id || closed(session)))) return;
    const owner = pendingOpen?.quote.payer ?? session?.payer;
    if (!submitted && (!wallet || wallet.address.toLowerCase() !== owner?.toLowerCase())) {
      setHumanError('Connect the original wallet to refund this deposit.');
      return;
    }
    opGuard.current = true;
    epoch.current += 1;
    setHumanError('');
    setOperation('Checking the onchain deposit…');
    try {
      if (!submitted) {
        let sessionId = session?.id;
        const meter = pendingOpen?.quote.meter ?? session.meter;
        const depositAmount = pendingOpen?.quote.depositAmount ?? session.depositAmount;
        const openTxHash = pendingOpen?.txHash ?? session?.openTxHash;
        if (pendingOpen?.txHash) {
          const receipt = await chain.getTransactionReceipt({ hash: pendingOpen.txHash });
          if (receipt.status !== 'success') { setPending(null); throw new Error('The deposit transaction reverted. There is nothing to refund.'); }
          const entries = parseEventLogs({ abi: config.abi, eventName: 'SessionOpened', strict: true, logs: receipt.logs.filter((log) => log.address.toLowerCase() === meter.toLowerCase()) });
          sessionId = entries.find(({ args }) => args.payer.toLowerCase() === owner.toLowerCase() && String(args.depositAmount) === depositAmount)?.args.sessionId;
          if (!sessionId) throw new Error('No matching deposit was found in the receipt.');
        }
        const txHash = await wallet.refundSession(sessionId, { ...config, address: meter }, ({ stage }) => setOperation(walletSteps[stage] ?? 'Requesting your refund…'));
        submitted = { state: 'pending', mode: 'live', id: sessionId, meter, payer: owner, depositAmount, txHash, openTxHash };
        rememberRefund(submitted);
      }
      setOperation('Refund sent. Waiting for confirmation on Aevum…');
      const receipt = await chain.waitForTransactionReceipt({ hash: submitted.txHash, timeout: 20_000 });
      if (receipt.status !== 'success') {
        rememberRefund({ ...submitted, state: 'error', message: 'The refund transaction reverted. Check the escrow before trying again.' });
        throw new Error('The refund transaction reverted. You can check it in the explorer.');
      }
      const entries = parseEventLogs({ abi: config.abi, eventName: 'SessionRefunded', strict: true, logs: receipt.logs.filter((log) => log.address.toLowerCase() === submitted.meter.toLowerCase()) });
      const event = entries.find(({ args }) => args.sessionId.toLowerCase() === submitted.id.toLowerCase() && args.payer.toLowerCase() === submitted.payer.toLowerCase());
      if (!event || String(event.args.refunded) !== submitted.depositAmount) {
        rememberRefund({ ...submitted, state: 'error', message: 'The transaction did not confirm the expected refund.' });
        throw new Error('No matching refund was found. Check the transaction and the current escrow status.');
      }
      const confirmed = { ...submitted, txHash: receipt.transactionHash, state: 'confirmed', status: 'refunded', secondsUsed: 0, charged: '0', refunded: String(event.args.refunded) };
      rememberRefund(confirmed);
      if (session?.id === submitted.id || auth?.id === submitted.id) updateSession({ ...session, ...confirmed, accessKey: null, settlementError: null });
      if (pendingOpen) setPending(null);
    } catch (error) { setHumanError(showError(error)); }
    finally { opGuard.current = false; setOperation(''); }
  }

  async function checkPass() {
    if (!session?.accessKey || opGuard.current || passRequest.current) return;
    const controller = new AbortController();
    passRequest.current = controller;
    setPassCheck('checking');
    setHumanError('');
    try {
      await api(`/api/edge-access?session=${encodeURIComponent(session.id)}`, { headers: { 'X-Edge-Pass': session.accessKey }, signal: controller.signal });
      if (!controller.signal.aborted) setPassCheck('verified');
    } catch (error) {
      if (!controller.signal.aborted) { setPassCheck(''); setHumanError(showError(error)); }
    } finally { passRequest.current = null; }
  }
  function clearReceipt() {
    if (pendingOpen || refund?.state === 'pending') return;
    epoch.current += 1;
    setSession(null);
    setNewAuth(null);
    rememberRefund(null);
    setHumanError('');
    setPollError('');
    setCanForget(false);
  }

  function onAgentEvent(event) {
    let detail = event.detail;
    if (event.phase === 'payment' && event.stage) detail = walletSteps[event.stage] ?? detail;
    if (event.phase === 'authorize' && event.wallet) detail = `${detail}. Review and sign in your wallet.`;
    setEvents((old) => [...old, { ...event, detail, time: clockTime() }]);
  }

  function stopAgent() {
    const controller = agentAbort.current;
    if (!controller || controller.signal.aborted) return;
    onAgentEvent({ phase: 'stopping', title: 'Stopping the agent', detail: agentUsesWallet.current ? 'Close any wallet prompt. A submitted payment can’t be reversed.' : 'A payment already sent to Aevum can’t be reversed.' });
    controller.abort();
  }
  function rememberProof(proof) {
    sentProof.current = proof;
    setPendingProof(proof);
    save(AGENT, proof);
  }
  async function runBurst(recovery = false) {
    if (agentAbort.current || (recovery && !sentProof.current) || (!recovery && (opGuard.current || connectingGuard.current || offline || !status || status.mode === 'unavailable'))) return;
    setAgentError('');
    setAgentBudgetError('');
    setGlobalError('');
    let maxBudget;
    if (!recovery) {
      try { maxBudget = parseTusd(agentBudget); }
      catch (error) { setAgentBudgetError(error.message); document.getElementById('agent-budget')?.focus(); return; }
    }
    const controller = new AbortController();
    agentAbort.current = controller;
    agentUsesWallet.current = !recovery && Boolean(browserWallet);
    setAgentBusy(true);
    setAgentResult(null);
    if (!recovery) setEvents([]);
    try {
      if (recovery) {
        let proof = sentProof.current;
        if (proof.sponsored && !proof.txHash) {
          proof = await submitSponsoredPayment({ api, request: proof, checkOnly: true, onEvent: onAgentEvent, signal: controller.signal });
          rememberProof(proof);
        }
        const result = await submitBurstProof({ api, proof, onEvent: onAgentEvent, signal: controller.signal });
        if ((result.payment.txHash ?? null) !== (proof.txHash ?? null) || result.payment.maxBudget !== proof.maxBudget || result.mode !== (proof.txHash ? 'live' : 'dry-run')) {
          throw new Error('The compute receipt does not match the saved payment proof.');
        }
        rememberProof(null);
        setAgentResult({ ...result, sponsored: proof.sponsored });
      } else {
        const sponsored = status.mode === 'live' && !browserWallet;
        const signer = sponsored ? null : wallet ?? (burner.current ??= burnerWallet());
        const result = await runAgent({ api, status, wallet: signer, sponsored, maxBudget, config, onEvent: onAgentEvent,
          onProof: rememberProof, signal: controller.signal });
        playSfx("chime"); setAgentResult(result);
      }
    } catch (error) {
      const wasStopped = controller.signal.aborted;
      const starting = sentProof.current;
      if (error.status === 410 || ['PROOF_REPLAY', 'TX_REVERTED', 'TX_FAILED'].includes(error.code) ||
          NO_SPONSOR_RETRY.has(error.code) || (wasStopped && !starting?.txHash && !starting?.sponsored)) rememberProof(null);
      const message = error.code === 'PROOF_REPLAY'
        ? 'The gateway already used this proof. Check any payment in the explorer before running another burst.'
        : wasStopped && starting?.sponsored ? 'Stopped waiting. You can check this guest payment without sending a second one.'
        : wasStopped && starting?.txHash ? 'Stopped after payment was submitted. You can still retry the proof.' : showError(error);
      setAgentError(message);
      onAgentEvent({ phase: 'error', title: wasStopped ? 'Agent stopped' : 'Burst did not return output', detail: message, hash: starting?.txHash });
    } finally {
      agentAbort.current = null;
      agentUsesWallet.current = false;
      setAgentBusy(false);
    }
  }

  const reportedBudget = mode === 'human' ? (sessionActive ? session.depositAmount : pendingOpen?.quote.depositAmount ?? unitsOrNull(budget)) : pendingProof?.maxBudget ?? unitsOrNull(agentBudget);
  const statusNote = offline ? 'The gateway didn’t respond. Check the connection and try again.'
    : status?.mode === 'dry-run' ? 'Dry-run payments move no tokens. The past session receipt is on Aevum.'
    : status?.mode === 'live' && mode === 'agent' && !browserWallet ? (status.sponsorship?.available
      ? 'The guest wallet pays for one burst and its network fees.' : 'Guest payments are unavailable. You can still pay with your own wallet.')
    : status?.mode === 'live' ? 'Live payments need tUSD8 and tQDAY for network fees.'
    : status?.mode === 'unavailable' ? 'The gateway isn’t accepting live payments. You can still recover a submitted deposit or proof.'
    : 'Checking the gateway before accepting payments…';
  const visibleStatus = offline ? null : status;
  const canStopHuman = session?.status === 'active' && !operation && refund?.state !== 'pending';
  const canStopAgent = agentBusy && !agentAbort.current?.signal.aborted;
  const walletBusy = Boolean(operation || agentUsesWallet.current);
  const offerBurner = mode === 'human' && visibleStatus?.mode === 'dry-run' && !wallet && !sessionActive && !pendingOpen && (!auth || closed(session)) && refund?.state !== 'pending';
  function showMode(next) {
    setMode(next);
    document.getElementById(`tab-${next}`)?.focus();
  }
  return <>
    <ShellHeader wallet={browserWallet} pending={connecting} blocked={walletBusy} onWallet={toggleWallet} live={visibleStatus?.mode === 'live'} />
    {globalError && <div className="wrap shell-feedback"><Notice tone="error">{globalError}</Notice></div>}
    <main id="top" tabIndex={-1}>
      <Intro />
      <HowItWorks gateway={visibleStatus?.gateway.name} />
      <section id="gateway" tabIndex={-1} className="wrap workspace" aria-label="Gateway console">
        <ModeTabs mode={mode} setMode={setMode} status={status} offline={offline} sessionActive={session?.status === 'active'} />
        <div className="mode-note"><p>{statusNote}</p>{(offline || status?.mode === 'unavailable') && <button className="text-link" type="button" onClick={() => {
          setStatus(null); setOffline(false); setStatusNonce((old) => old + 1);
        }}>Retry connection</button>}
          {offerBurner && <button className="text-link muted-link" type="button" disabled={connecting || walletBusy} onClick={() => {
            setGlobalError(''); setHumanError('');
            try { chooseBurner(); document.getElementById('start-session')?.focus(); }
            catch (error) { setHumanError(showError(error)); }
          }}>Use Demo Burner Wallet</button>}
        </div>
        {mode === 'agent' && sessionActive && <BackgroundActivity mode="human" busy={session.status !== 'active'} canKill={canStopHuman} onShow={() => showMode('human')} onKill={() => stop('kill')} />}
        {mode === 'human' && agentBusy && <BackgroundActivity mode="agent" canKill={canStopAgent} onShow={() => showMode('agent')} onKill={stopAgent} />}
        <div className="dashboard-grid">
          <div className="work-area">
            <HumanPanel hidden={mode !== 'human'} session={session} localReceipt={localReceipt} budget={budget} setBudget={(value) => { setBudget(value); setBudgetError(''); }}
              speed={speed} setSpeed={setSpeed} status={visibleStatus} offline={offline} wallet={wallet} walletKind={walletKind} connecting={connecting}
              walletBusy={agentUsesWallet.current} budgetUnits={pendingOpen?.quote.depositAmount ?? unitsOrNull(budget)} activate={activate} connectWallet={() => connectWallet(setHumanError)}
              featuredSource={featuredSource} seeRealSession={seeRealSession}
              stop={stop} recover={recover} directRefund={refundFromWallet} pendingOpen={pendingOpen} savedSessionId={auth?.id} refund={refund} operation={operation} budgetError={budgetError}
              error={humanError || pollError} passCheck={passCheck} onCheckPass={checkPass} onClear={clearReceipt} onForget={canForget ? clearReceipt : null} />
            <AgentPanel hidden={mode !== 'agent'} status={visibleStatus} offline={offline} busy={agentBusy} budget={agentBudget} budgetError={agentBudgetError}
              setBudget={(value) => { setAgentBudget(value); setAgentBudgetError(''); }} run={() => runBurst()} retry={() => runBurst(true)} ownWallet={Boolean(browserWallet)}
              connecting={connecting} walletBusy={Boolean(operation)} connectWallet={() => connectWallet(setAgentError)} pendingProof={pendingProof} events={events} error={agentError} result={agentResult} />
          </div>
          <SafetyRail status={visibleStatus} mode={mode} session={session} budget={reportedBudget} canKill={mode === 'human' ? canStopHuman : canStopAgent} kill={mode === 'human' ? () => stop('kill') : stopAgent} />
        </div>
      </section>
    </main>
    <ShellFooter />
  </>;
}
