// Shared e2e helpers: a virtual WebAuthn authenticator, and a Wallet Standard test wallet injected
// before the page loads, backed by a local keypair (it registers like a browser extension).
import type { BrowserContext, Page } from "@playwright/test";

export async function withAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

/**
 * The wallet's script. "send": it has solana:signAndSendTransaction, and signs and sends through
 * Node (window.__e2eWalletSend, which returns the signature). "sign": it has only
 * solana:signTransaction (as hardware-backed wallets do): Node signs (window.__e2eWalletSign, which
 * returns the signed bytes) and the PAGE sends them, through /api/rpc.
 * window.__e2eWalletReject = true makes it decline like a user would.
 */
export function testWalletScript(publicKey: number[], address: string, mode: "send" | "sign" = "send") {
  const feature =
    mode === "send"
      ? `"solana:signAndSendTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
          signAndSendTransaction: async ({ transaction }) => {
            if (window.__e2eWalletReject) { const e = new Error("User rejected the request."); e.code = 4001; throw e; }
            const sig = await window.__e2eWalletSend(b64(transaction));
            return [{ signature: new Uint8Array(sig) }];
          } }`
      : `"solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
          signTransaction: async ({ transaction }) => {
            if (window.__e2eWalletReject) { const e = new Error("User rejected the request."); e.code = 4001; throw e; }
            const signed = await window.__e2eWalletSign(b64(transaction));
            return [{ signedTransaction: new Uint8Array(signed) }];
          } }`;
  const name = mode === "send" ? "E2E Wallet" : "E2E Signer";
  return `(() => {
    const b64 = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
    const account = { address: ${JSON.stringify(address)}, publicKey: new Uint8Array(${JSON.stringify(publicKey)}), chains: ["solana:devnet"], features: [${JSON.stringify(mode === "send" ? "solana:signAndSendTransaction" : "solana:signTransaction")}] };
    const wallet = {
      version: "1.0.0", name: ${JSON.stringify(name)}, icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
      chains: ["solana:devnet"], accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        ${feature},
      },
    };
    const cb = ({ register }) => register(wallet);
    try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: cb })); } catch {}
    window.addEventListener("wallet-standard:app-ready", ({ detail }) => cb(detail));
  })();`;
}

export const TEST_WALLET_NAME = { send: "E2E Wallet", sign: "E2E Signer" } as const;
