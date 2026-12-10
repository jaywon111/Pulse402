import type { Page } from '@playwright/test';
import { APPROVAL_DATA, CHAIN_HEX, CHAIN_ID, RPC, SITE, TOKEN, WI_FI_SESSION } from './aevum.ts';

export async function installWallet(page: Page) {
  await page.addInitScript(({ origin, chain, decimalChain, rpc, account, token, approvalData, approvalTx }) => {
    if (location.origin !== origin || window !== window.top) return;
    let connected = false;
    const events = new Map<string, Set<(...args: unknown[]) => void>>();
    const readOnly = new Set([
      'eth_call', 'eth_blockNumber', 'eth_getBalance', 'eth_getBlockByNumber',
      'eth_getCode', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
    ]);
    const reject = () => Object.assign(new Error('The capture wallet only replays the verified Wi-Fi approval. It cannot sign or send transactions.'), { code: 4200 });
    const provider = {
      async request({ method, params = [] }: { method: string; params?: unknown[] }) {
        switch (method) {
          case 'eth_requestAccounts':
            if (!connected) {
              await new Promise((resolve) => setTimeout(resolve, 220));
              connected = true;
              events.get('accountsChanged')?.forEach((listener) => listener([account]));
            }
            return [account];
          case 'eth_accounts': return connected ? [account] : [];
          case 'eth_chainId': return chain;
          case 'net_version': return String(decimalChain);
          case 'wallet_switchEthereumChain':
          case 'wallet_addEthereumChain':
            if ((params[0] as { chainId?: string })?.chainId?.toLowerCase() !== chain) throw reject();
            return null;
          case 'eth_sendTransaction': {
            // Return only the real historical hash, after the runner has checked its receipt.
            // This branch never broadcasts, even if a site script asks it to.
            const tx = params[0] as { from?: string; to?: string; data?: string; value?: string; chainId?: string } | undefined;
            if (!connected || tx?.from?.toLowerCase() !== account.toLowerCase() || tx?.to?.toLowerCase() !== token.toLowerCase() ||
                tx.data?.toLowerCase() !== approvalData || ![undefined, '0x0', '0x00'].includes(tx.value) ||
                (tx.chainId !== undefined && tx.chainId.toLowerCase() !== chain)) throw reject();
            return approvalTx;
          }
          default: {
            if (!readOnly.has(method)) throw reject();
            const response = await fetch(rpc, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(6000),
            });
            if (!response.ok) throw new Error('Aevum RPC is unavailable.');
            const payload = await response.json();
            if (payload.error) throw Object.assign(new Error('Aevum RPC rejected the read.'), { code: payload.error.code });
            return payload.result;
          }
        }
      },
      on(event: string, listener: (...args: unknown[]) => void) {
        if (!events.has(event)) events.set(event, new Set());
        events.get(event)!.add(listener);
        return provider;
      },
      removeListener(event: string, listener: (...args: unknown[]) => void) {
        events.get(event)?.delete(listener);
        return provider;
      },
    };
    Object.defineProperty(window, 'ethereum', { value: provider, configurable: false, writable: false });
  }, {
    origin: SITE, chain: CHAIN_HEX, decimalChain: CHAIN_ID, rpc: RPC,
    account: WI_FI_SESSION.payer, token: TOKEN, approvalData: APPROVAL_DATA, approvalTx: WI_FI_SESSION.approvalTx,
  });
}
