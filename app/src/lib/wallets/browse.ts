// Browse links: open this page inside a wallet app's own browser, where the wallet registers itself
// (Wallet Standard) and pays with "connect". Only links whose format the wallet documents officially:
//   Phantom  https://phantom.com/ul/browse/<url>?ref=<ref>       docs.phantom.com/phantom-deeplinks/other-methods/browse
//   Solflare https://solflare.com/ul/v1/browse/<url>?ref=<ref>   docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
//   Backpack https://backpack.app/ul/v1/browse/<url>?ref=<ref>   docs.backpack.app/deeplinks/other-methods/browse
// `url` and `ref` are both required and URL-encoded. MetaMask documents https://link.metamask.io/dapp/{url}
// without saying whether {url} keeps its scheme or is encoded, so it is not offered (see the audit).
// Pure: unit-tested (test/wallet-browse.test.ts).

export type BrowseWallet = "phantom" | "solflare" | "backpack";

const PREFIX: Record<BrowseWallet, string> = {
  phantom: "https://phantom.com/ul/browse/",
  solflare: "https://solflare.com/ul/v1/browse/",
  backpack: "https://backpack.app/ul/v1/browse/",
};

export const BROWSE_WALLETS: readonly BrowseWallet[] = ["phantom", "solflare", "backpack"];

export const BROWSE_NAMES: Record<BrowseWallet, string> = { phantom: "Phantom", solflare: "Solflare", backpack: "Backpack" };

/** The wallet's browse link for `pageUrl` (absolute https URL), with `ref` the page's origin. */
export function browseLink(wallet: BrowseWallet, pageUrl: string): string {
  const page = new URL(pageUrl);
  return `${PREFIX[wallet]}${encodeURIComponent(page.href)}?ref=${encodeURIComponent(page.origin)}`;
}
