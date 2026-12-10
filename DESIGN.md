# Pulse402 design system

## Console

The product opens in the gateway console (Operate mode). A short split hero introduces the two purchases, and a ruled “How Pulse402 works” row puts the hard cap, tUSD8 and the target network ahead of the controls. Human and Agent tabs say what each mode buys. Workspace settings, metered time, pass and receipt share one working panel. The narrower rail holds the kill switch and gateway terms. The agent view swaps the meter for payment steps and an HTTP inspector.

## Tokens

| Role | Value |
| --- | --- |
| Canvas | `#0a101a` |
| Shell | `#0c131e` |
| Panel | `#111a28` |
| Input | `#0b1421` |
| Rule | `#263448` |
| Main text | `#f1f5fa` |
| Secondary | `#a3b1c6` |
| Primary action | `#fb9765` |
| Confirmed | `#75ddba` |
| Stop / error | `#ff9ca3` |
| Panel and control corners | `14px`, `8px` |

Manrope Variable is self-hosted. Monospace is reserved for elapsed time, HTTP, IDs, and addresses. Use filled amber for the work area's primary action; secondary actions use outlined slate, and the kill switch uses an outlined red treatment. Each state includes text or an icon; color is supplementary. Panel depth comes from borders and surface changes, not a stack of shadows.

## Data and motion

The diagram above the console and the Pulse402 mark are authored SVG geometry. The spend plot draws actual usage against the selected cap with no invented traffic. Intro and hover motion terminate quickly and respect reduced motion. The session timer is not an aria-live region; outcomes, errors, and major states use text notices. Dry run is shown before action and in receipts; only actual transaction hashes link to the explorer.

## Responsive

The two-column layout collapses below 850px. On narrow screens, fields and mode controls stay above the meter; the safety rail follows the work area. HTTP headers and transaction values wrap without expanding the viewport.
