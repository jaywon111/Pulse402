import { useId } from 'react';

export function EdgeTrace() {
  const id = useId();
  const signal = 'M29 146h78l25-20h31l30-48 39 103 37-71 21 36h68l21-20h60';
  return <svg className="edge-trace" aria-hidden="true" viewBox="0 0 512 226" fill="none" data-enter-media>
    <defs>
      <pattern id={`${id}meter-grid`} width="22" height="22" patternUnits="userSpaceOnUse"><path d="M0 22V0h22" stroke="#829db8" strokeOpacity=".21" /></pattern>
      <linearGradient id={`${id}meter-fade`}><stop stopColor="white" stopOpacity=".15" /><stop offset=".33" stopColor="white" /><stop offset=".82" stopColor="white" /><stop offset="1" stopColor="white" stopOpacity=".12" /></linearGradient>
      <mask id={`${id}meter-mask`}><rect width="512" height="226" fill={`url(#${id}meter-fade)`} /></mask>
      <linearGradient id={`${id}meter-signal`} x1="25" x2="439" y1="146" y2="100" gradientUnits="userSpaceOnUse"><stop stopColor="#a2684e" /><stop offset=".47" stopColor="#ffd1b4" /><stop offset="1" stopColor="#fb9765" /></linearGradient>
    </defs>
    <g mask={`url(#${id}meter-mask)`}>
      <rect x="29" y="34" width="447" height="164" fill={`url(#${id}meter-grid)`} />
      <path d="M29 54h447M29 146h447M29 198h447M193 34v164m260-164v164" stroke="#4f6682" strokeOpacity=".7" strokeDasharray="3 6" />
      <path d="M29 34v12m0-12h12m423 0h12v12m0 140v12h-12m-423 0H29v-12" stroke="#617792" strokeWidth="1.2" />
    </g>
    <path d="M29 181h72l33-20h32l27-26 39 55 37-37 21 28h64l25-23h53M29 106h69l30-21h30l35-27 39 55 37-39 21 32h62l28-20h52" stroke="#37506b" strokeWidth="1.1" opacity=".65" />
    <path d={signal} stroke="#804c39" strokeWidth="8" strokeLinejoin="round" strokeLinecap="round" opacity=".18" />
    <path className="trace-signal" pathLength="100" d={signal} stroke={`url(#${id}meter-signal)`} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
    <g stroke="#f9ad85" fill="#132032" strokeWidth="1.7">
      <circle cx="29" cy="146" r="3.5" /><circle cx="193" cy="78" r="4.5" /><circle cx="232" cy="181" r="3.5" />
      <circle cx="453" cy="126" r="13.5" /><circle cx="453" cy="126" r="4.5" fill="#fb9765" stroke="none" />
    </g>
    <path d="M453 99h.01m0 54h.01M29 71h.01m0 17h.01" stroke="#758ca7" strokeWidth="4" strokeLinecap="round" />
    <g fill="#a9bbd0" fontFamily="var(--mono)" fontSize="12">
      <text x="29" y="219">Usage</text><text x="475" y="24" textAnchor="end">Spending cap</text>
    </g>
  </svg>;
}

export function MeterGraphic({ fraction }) {
  const id = useId();
  const width = 360;
  const x = 4 + 352 * fraction;
  const y = 67 - 55 * fraction;
  return (
    <div className="meter-plot" aria-hidden="true">
      <svg viewBox="0 0 360 76" preserveAspectRatio="none" fill="none">
        <defs>
          <pattern id={`${id}grid`} width="44" height="18" patternUnits="userSpaceOnUse"><path d="M44 0H0v18" stroke="#7891ac" strokeOpacity=".19" /></pattern>
          <linearGradient id={`${id}fill`} x2="0" y2="100%"><stop stopColor="#fb9765" stopOpacity=".25" /><stop offset="1" stopColor="#fb9765" stopOpacity=".02" /></linearGradient>
        </defs>
        <rect x="0" y="0" width={width} height="76" fill={`url(#${id}grid)`} />
        <path d="M4 67 356 12" stroke="#ad856f" strokeWidth="1.4" strokeDasharray="4 5" opacity=".8" vectorEffect="non-scaling-stroke" />
        <path d={`M4 67 L${x} ${y} V75 H4Z`} fill={`url(#${id}fill)`} />
        <path d={`M4 67 L${x} ${y}`} stroke="#fb9765" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <circle cx={x} cy={y} r="3" fill="#fb9765" />
        <path d="M356 7v11" stroke="#ad856f" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="plot-axis"><span>Start</span><span>Spending cap</span></div>
    </div>
  );
}
