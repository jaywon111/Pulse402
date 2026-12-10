# Pulse402

A metered bandwidth and edge-compute gateway for the QDay Aevum Builder Challenge. Human Mode opens a capped workspace session and issues a simulated Wi-Fi pass. Agent Mode makes a real HTTP request, reads a `402 Payment Required` quote, authorizes a bounded payment, and retries for a gated SHA-256 result.

## Run from the project root

Requires Node.js 20.19+ and npm. No Foundry, Android SDK, or native blockchain CLI is needed.

```sh
npm ci
npm run check              # Solidity compilation, HTTP/invariant tests, client env check, Vite build
npm run dev                # Express :4020 + Vite :5173; Ctrl+C stops both
```

Open **http://localhost:5173**. With the blank `.env`, auto mode selects **Dry run**. Signatures, timekeeping, HTTP status codes, and the compute result are real; no testnet tokens move. To use one port after building: `npm run build && npm run server`, then open **http://localhost:4020**.

### Try both modes

1. **Human:** Select **See a real session** to see a past Aevum settlement without connecting a wallet. The saved receipt shows 03:00 metered, a `0.50 tUSD8` deposit, `0.30 tUSD8` charged, and `0.20 tUSD8` refunded. The UI displays it immediately and then asks `GET /api/sessions/featured` to check it onchain. Both the [deposit](https://explorer-test.qday.info/tx/0x7f56857789224e591af3dc0c02a99923fbc8717f847f66911ea7a799cf0ac1cf) and [settlement](https://explorer-test.qday.info/tx/0xb0963ec7f3f7409b85886290be70736f08698b3c0148baa53c9290d5951842be) are public. To open your own session, connect a wallet or select **Use Demo Burner Wallet** in the dry-run notice. **End & Settle** bills metered time; **Kill switch** stops access and requests a full refund.
2. **Agent:** Click **Run AI Agent Burst**. The default 15-second burst costs `0.025 tUSD8`. With a funded server guest wallet, no browser wallet is needed for a live payment. Connect a wallet to pay yourself. The inspector shows the actual `402` headers, then the payment and `200 OK` compute result. Live receipts link to the payment transaction; dry-run receipts have no transaction hash.

### Deploy to QDay Aevum Testnet

1. If `.env` is missing, run `cp .env.example .env`. Set `DEPLOYER_PRIVATE_KEY` to a **disposable** Aevum account funded with native `tQDAY` from the [faucet](https://faucet.qday.info). The deployer also becomes the gateway verifier and settlement operator. Leave `PAYMENT_MODE=auto`, or select `live` to fail closed rather than simulate.
2. Run:

   ```sh
   npm run deploy
   npm run dev
   ```

   Deployment compiles the contract, checks chain ID and gas, deploys `PulseMeter`, then registers and verifies `Abuja-Edge-Node-01`. It replaces `server/contract-config.json` and `web/src/contract-config.json` with the address, ABI, and gateway ID. Restart both processes after deployment; rebuild if serving `web/dist`.
3. To let visitors run live guest bursts, set `DEMO_PRIVATE_KEY` on the **Express server** to a separate, expendable wallet funded with `tQDAY` and `tUSD8`. Don’t reuse the operator or payee wallet. Restart Express. The sponsor pays only the verified quote (at most `0.10 tUSD8` per burst) and reserves at most 30 payment attempts per UTC day by default (`DEMO_DAILY_BURSTS`). The quota is stored alongside sessions; run one backend process and keep its store on a persistent volume. No keys are sent to the browser.
4. To pay yourself, connect a browser test wallet with `tQDAY` for gas and `tUSD8` for payment. It can add or switch to Aevum during the first live transaction. In dry-run mode, the web demo generates a temporary signer in browser memory and moves no funds.

   If you previously served a build or dev preview that exposed a funded browser demo key, treat that key as public. Rotate it and remove old published assets; use the original account in an injected wallet if you need to recover its existing testnet escrow.

| Network | Value |
| --- | --- |
| Name | QDay Aevum Testnet |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` |
| Explorer | `https://explorer-test.qday.info` |
| Faucet | `https://faucet.qday.info` |
| tUSD8 (6 decimals) | `0x456569838f1d43009A91ebA4263147Afd7233483` |

### Test the HTTP 402 exchange

With the backend running:

```sh
curl -i http://127.0.0.1:4020/api/edge-compute
npm run agent -- 0.10
```

The first command returns `402` with `x-402-price`, `x-402-token`, `x-402-recipient`, and `x-402-session-cap`, plus a challenge ID and JSON quote. Header prices are decimal tUSD8; JSON amounts use integer base units as strings. The CLI signs the quoted terms; the browser guest route sends only the quote ID and cap to `POST /api/edge-compute/sponsor`. Both flows retry the GET with base64url JSON in `x-402-proof`. Live compute is gated on the signature, expiry, and matching onchain `BurstPaid` event. Check the same guest payment or retry the existing proof if the connection drops; neither sends a second payment.

## Deploy the console on Vercel

Import the repository with its root directory unchanged. `vercel.json` installs from the lockfile, runs `npm run build`, and publishes `web/dist`.

1. Run the Express gateway separately with `npm ci && npm run server` on a host with HTTPS, a single service process, and a persistent volume for `PULSE_STORE_FILE`. The gateway needs to keep sessions and run its meter even when nobody has the console open. Don’t deploy it as a stateless Vercel Function.
2. Set the backend’s `WEB_ORIGIN` to your exact frontend origin (for example `https://your-project.vercel.app`). Use a comma-separated list if you allow preview origins. Restart Express after changing it.
3. Set only `VITE_API_URL` in Vercel to your public HTTPS Express origin, with no `/api` suffix. Redeploy the frontend. For live mode, both deployments must use the same generated `PulseMeter` configuration; keep private keys on the Express/deployer side, never in Vercel’s frontend settings.

## Settlement and recovery

- Verified gateway owners receive `min(deposit, floor(secondsUsed × ratePerMinute / 60))`. PulseMeter refunds the rest and records the exact outcome. A live wallet approves only the needed allowance when its current allowance is insufficient; the signed open also pins rate and speed. The gateway's published rate must match the user's input.
- The server stops pass access on cap, timeout, end, kill switch, or a detected clock rollback. Cap and timeout settle usage; kill switch and clock rollback request a full refund. Fast-forward is authorized before opening: `1×`, `10×`, or `60×` (one second per metered minute).
- If the backend cannot close an escrow, **Refund directly from wallet** calls `emergencyRefund` as the original payer. If a settlement has already confirmed, it cannot be undone. Pending deposits and agent proofs can be retried in the same browser tab. The signed budget limits the token charge, not native gas fees.
- The live mode treats the gateway server as the trusted usage meter. The contract bounds it by authenticated payer/terms, elapsed time, and the deposit. The backend keeps quotes and sessions in a local JSON store (`server/data/pulse402.json` by default); use one process and preserve that file across restarts. The Wi-Fi pass is simulated and this is a testnet MVP, not a production facilitator or a full interoperable x402 implementation.
