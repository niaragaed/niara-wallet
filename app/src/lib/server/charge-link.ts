// The server's read of a charge link /c/<reference> (src/proxy.ts): rate limit (per IP, like the
// other charge routes), the store (which wallet; label and message), the chain (state, amount,
// mint, label hash) and the recipient's payment key. Fails closed: a missing shared store, a store
// error or an RPC failure is "unavailable" or "store-missing" (503), never a page with a payment.
// Also renders the pages of a link that is not payable (paid, revoked, missing, old, ...), in the
// request's language, with their HTTP status.
import "server-only";
import { PublicKey } from "@solana/web3.js";
import { DISC, SIZE, decodeAlias } from "../accounts.ts";
import { base58Encode } from "../bytes.ts";
import { chargeState } from "../charge-chain.ts";
import { readMintMeta } from "../currencies.ts";
import { isOldCharge } from "../charges.ts";
import { chargeLinkStatus, chargeLinkView, isReference, type ChargeLinkHandoff, type ChargeLinkKind } from "../charge-link.ts";
import { en } from "../i18n/en.ts";
import { pt } from "../i18n/pt.ts";
import { PROGRAM_ID } from "../niara.ts";
import { getCharge } from "./charge-store.ts";
import { clientIp, ensureDevnet, serverConnection } from "./env.ts";
import { hit, sharedStoreMissing } from "./rate-limit.ts";

export type Resolved = { kind: "open"; handoff: ChargeLinkHandoff } | { kind: Exclude<ChargeLinkKind, "open"> };

/** The recipient's first payment key (as the owner's Receive screen shows it), or null. */
async function aliasOf(wallet: PublicKey): Promise<string | null> {
  const accs = await serverConnection().getProgramAccounts(PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ dataSize: SIZE.alias }, { memcmp: { offset: 0, bytes: base58Encode(DISC.alias) } }, { memcmp: { offset: 8, bytes: wallet.toBase58() } }],
  });
  const handles = accs
    .map((a) => decodeAlias(a.account.data))
    .filter((a) => a.wallet.equals(wallet))
    .map((a) => a.handle)
    .sort((a, b) => a.localeCompare(b));
  return handles[0] ?? null;
}

export async function resolveChargeLink(request: Request, reference: string): Promise<Resolved> {
  if (sharedStoreMissing()) return { kind: "store-missing" };
  try {
    if (await hit([{ name: "charge-link:ip", key: clientIp(request.headers), max: 240, windowSec: 600 }])) return { kind: "rate-limited" };
    if (!isReference(reference)) return { kind: "missing" };
    const stored = await getCharge(reference);
    if (!stored) return { kind: "missing" };
    await ensureDevnet();
    const state = isOldCharge(stored) ? null : await chargeState(serverConnection(), new PublicKey(stored.wallet), new PublicKey(reference));
    const view = await chargeLinkView(stored, state, (mint) => readMintMeta(serverConnection(), mint));
    if (view.kind !== "open") return { kind: view.kind };
    // The payment key is a name for the recipient read from the chain; without it the page shows the address.
    const alias = await aliasOf(new PublicKey(view.wallet)).catch(() => null);
    return { kind: "open", handoff: { view, alias } };
  } catch (e) {
    console.error("charge link error", e);
    return { kind: "unavailable" };
  }
}

/** "pt" when the request prefers Portuguese (Accept-Language), else "en". */
export function requestLang(headers: Headers): "en" | "pt" {
  const first = (headers.get("accept-language") ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return first.startsWith("pt") ? "pt" : "en";
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The page of a link that is not payable, and its status. */
export function closedPage(kind: Exclude<ChargeLinkKind, "open">, lang: "en" | "pt"): { status: number; html: string } {
  const t = (lang === "pt" ? pt : en).chargeLink;
  const [title, text] = {
    paid: [t.paidTitle, t.paidText],
    revoked: [t.revokedTitle, t.revokedText],
    missing: [t.missingTitle, t.missingText],
    old: [t.oldTitle, t.oldText],
    "not-accepted": [t.notAcceptedTitle, t.notAcceptedText],
    "rate-limited": [t.rateLimitedTitle, t.rateLimitedText],
    unavailable: [t.unavailableTitle, t.unavailableText],
    "store-missing": [t.unavailableTitle, t.unavailableText],
  }[kind];
  const tone = kind === "paid" ? "#16c784" : kind === "revoked" || kind === "old" || kind === "not-accepted" ? "#f6465d" : "#f0b90b";
  const html = `<!doctype html>
<html lang="${lang === "pt" ? "pt-BR" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Niara Wallet</title>
<style>
body{margin:0;min-height:100vh;background:#05070e;color:#a6b0c3;font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;flex-direction:column}
.banner{background:#f0b90b;color:#05070e;text-align:center;font-size:12px;font-weight:600;padding:4px}
header{border-bottom:1px solid #1c2438;padding:12px 16px}
header a{display:inline-flex;align-items:center;gap:8px;color:#f4f6fb;text-decoration:none;font-weight:600}
main{flex:1;display:flex;justify-content:center;align-items:flex-start;padding:32px 16px}
.card{width:100%;max-width:28rem;background:#0a0e1a;border:1px solid #1c2438;border-radius:12px;padding:24px;border-top:3px solid ${tone}}
h1{color:#f4f6fb;font-size:1.25rem;margin:0 0 8px}
p{margin:0 0 16px}
.home{color:#38bdf8;text-decoration:none;font-size:14px}
footer{border-top:1px solid #1c2438;padding:24px 16px;text-align:center;font-size:12px;color:#6b7688}
</style></head>
<body>
<div class="banner">${esc((lang === "pt" ? pt : en).testnet.label)}</div>
<header><a href="/"><img src="/niara-mark.png" alt="" width="31" height="26">Niara Wallet</a></header>
<main><section class="card" data-testid="charge-link-closed" data-kind="${kind}"><h1>${esc(title)}</h1><p>${esc(text)}</p><a class="home" href="/">${esc(t.home)}</a></section></main>
<footer>Niara Wallet · Solana devnet · TESTNET</footer>
</body></html>`;
  return { status: chargeLinkStatus(kind), html };
}
