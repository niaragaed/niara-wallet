// WalletConnect for /c/<reference> (Tangem, Kraken Wallet, and any wallet that supports WalletConnect
// on Solana) through Reown's official Solana adapter, at the AppKit version niara-site pins (1.8.19).
// No RPC method names are written here: the adapter's provider speaks WalletConnect for us.
// On a computer AppKit shows a QR; on a phone it opens the chosen wallet app. Loaded on demand,
// only when the user picks WalletConnect (no WalletConnect traffic for other visitors).
import { PublicKey } from "@solana/web3.js";
import { PayError, classifyWalletError, requestPayment, type PayTarget } from "./pay.ts";
import type { HardwareSigner } from "./hardware.ts";

/** CAIP-2 Solana devnet (namespaces.chainagnostic.org/solana/caip2: truncate(genesisHash, 32)). */
export const SOLANA_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

/** The part of Reown's Solana provider this page uses. */
export interface SolanaWalletProvider {
  signAndSendTransaction: (transaction: import("@solana/web3.js").Transaction) => Promise<string>;
  disconnect: () => Promise<void>;
}

/** The part of the AppKit modal this page uses (a seam for unit tests). */
export interface AppKitLike {
  open: (options: { view: "Connect"; namespace: "solana" }) => Promise<unknown>;
  getAccount: (namespace: "solana") => { address?: string; isConnected?: boolean } | undefined;
  getProvider: <T>(namespace: "solana") => T | undefined;
  subscribeAccount: (cb: (s: { address?: string; isConnected?: boolean }) => void, namespace: "solana") => () => void;
  subscribeState: (cb: (s: { open: boolean }) => void) => () => void;
}

let modal: Promise<AppKitLike> | null = null;

async function appKit(projectId: string, origin: string): Promise<AppKitLike> {
  modal ??= (async () => {
    const [{ createAppKit }, { SolanaAdapter }, { solanaDevnet }] = await Promise.all([
      import("@reown/appkit"),
      import("@reown/appkit-adapter-solana"),
      import("@reown/appkit/networks"),
    ]);
    if (`${solanaDevnet.caipNetworkId}` !== SOLANA_DEVNET_CAIP2) throw new PayError("unsupported", "unexpected devnet network id");
    // Types only: AppKit's own solanaDevnet fails its own parameter type through a duplicate viem copy.
    type Options = Parameters<typeof createAppKit>[0];
    return createAppKit({
      adapters: [new SolanaAdapter()],
      networks: [solanaDevnet] as unknown as Options["networks"],
      defaultNetwork: solanaDevnet as unknown as Options["defaultNetwork"],
      projectId,
      metadata: { name: "Niara Wallet", description: "Pay a Niara charge (test USDT on devnet)", url: origin, icons: [`${origin}/icons/apple-icon.png`] },
      features: { analytics: false, email: false, socials: false, swaps: false, onramp: false, history: false, send: false },
      enableWalletGuide: false,
    }) as unknown as AppKitLike;
  })();
  return modal;
}

/** Opens AppKit and resolves with the connected Solana address; rejects if the modal closes first. */
export function waitForAccount(kit: AppKitLike): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const now = kit.getAccount("solana");
    if (now?.isConnected && now.address) return resolve(now.address);
    let opened = false;
    const offAccount = kit.subscribeAccount((s) => {
      if (s.isConnected && s.address) {
        cleanup();
        resolve(s.address);
      }
    }, "solana");
    const offState = kit.subscribeState((s) => {
      if (s.open) opened = true;
      else if (opened) {
        cleanup();
        reject(new PayError("rejected", "WalletConnect was closed"));
      }
    });
    const cleanup = () => {
      offAccount();
      offState();
    };
    kit.open({ view: "Connect", namespace: "solana" }).catch((e) => {
      cleanup();
      reject(classifyWalletError(e));
    });
  });
}

/** Pays /api/pay's transaction with a connected WalletConnect wallet (it signs and sends). */
export async function payWithProvider(provider: SolanaWalletProvider, address: string, target: PayTarget, fetcher?: typeof fetch): Promise<string> {
  const unsigned = await requestPayment(target, new PublicKey(address), fetcher);
  try {
    return await provider.signAndSendTransaction(unsigned);
  } catch (e) {
    throw classifyWalletError(e);
  }
}

export async function connectWalletConnect(o: { projectId: string; origin: string; target: PayTarget; send: (raw: Buffer) => Promise<string>; kit?: AppKitLike }): Promise<HardwareSigner> {
  try {
    const kit = o.kit ?? (await appKit(o.projectId, o.origin));
    const address = await waitForAccount(kit);
    const provider = kit.getProvider<SolanaWalletProvider>("solana");
    if (!provider) throw new PayError("failed", "WalletConnect returned no Solana provider");
    return {
      name: "WalletConnect",
      address,
      pay: () => payWithProvider(provider, address, o.target),
      disconnect: () => provider.disconnect().catch(() => undefined),
    };
  } catch (e) {
    throw classifyWalletError(e);
  }
}
