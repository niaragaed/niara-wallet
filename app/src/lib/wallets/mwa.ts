// Mobile Wallet Adapter on Android Chrome (Solana Mobile: "Android - Chrome ✅ ... also works with
// Chrome PWAs"; other Android browsers and every iOS browser: no MWA). registerMwa adds one Wallet
// Standard wallet that hands the payment to any MWA wallet app installed (Phantom, Solflare, ...),
// so it pays through the same path as an extension (standard.ts). Loaded only on Android Chrome.
import {
  createDefaultChainSelector,
  createDefaultWalletNotFoundHandler,
  registerMwa,
  type AuthorizationCache,
} from "@solana-mobile/wallet-standard-mobile";
import { PAY_CHAIN } from "./pay.ts";

/** In memory only: the default cache keeps the wallet's account in localStorage (personal data). */
export function memoryAuthorizationCache(): AuthorizationCache {
  let current: Awaited<ReturnType<AuthorizationCache["get"]>>;
  return {
    clear: async () => {
      current = undefined;
    },
    get: async () => current,
    set: async (a) => {
      current = a;
    },
  };
}

let registered = false;

export function registerMobileWalletAdapter(origin: string): void {
  if (registered) return;
  registered = true;
  registerMwa({
    appIdentity: { name: "Niara Wallet", uri: origin, icon: "/icons/apple-icon.png" },
    authorizationCache: memoryAuthorizationCache(),
    chains: [PAY_CHAIN],
    chainSelector: createDefaultChainSelector(),
    onWalletNotFound: createDefaultWalletNotFoundHandler(),
  });
}
