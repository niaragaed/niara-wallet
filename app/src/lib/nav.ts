// The header navigation's tabs, in order. Labels come from the dictionary (`t.nav[key]`); the Shell
// renders exactly this list, so the unit test sees what users see.
// Charges is a sub-area of Receive (ReceiveTabs); contacts live inside Pay (W7). Loans is an honest
// "under construction" page (docs/lending-design.md).

export type NavKey = "home" | "pay" | "receive" | "cards" | "loans" | "agents" | "settings";

export interface NavLink {
  href: string;
  key: NavKey;
  /** Other paths under which this tab is the current page. */
  also?: readonly string[];
}

export const NAV: readonly NavLink[] = [
  { href: "/", key: "home" },
  { href: "/pay", key: "pay" },
  { href: "/receive", key: "receive", also: ["/charges"] },
  { href: "/cards", key: "cards" },
  { href: "/loans", key: "loans" },
  { href: "/agents", key: "agents" },
  { href: "/settings", key: "settings" },
];

/** Is this tab the current page at `path`? */
export function isActive(link: NavLink, path: string): boolean {
  return link.href === "/" ? path === "/" : [link.href, ...(link.also ?? [])].some((h) => path.startsWith(h));
}
