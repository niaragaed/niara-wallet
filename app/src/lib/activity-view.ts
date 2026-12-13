// How an activity item is classified for display (components/ActivityList.tsx, components/Receipt.tsx).
import type { PublicKey } from "@solana/web3.js";
import { SOL_DECIMALS } from "./config.ts";
import { formatAsset } from "./currencies.ts";
import { shortAddress, type NameBook } from "./display-name.ts";
import type { ActivityItem } from "./activity.ts";

/** Decimals by mint, read from the mint accounts (the Home balances read every allowlisted one). */
export type Decimals = ReadonlyMap<string, number>;

/**
 * SOL; an allowlisted currency with its symbol (US$, €, R$) and the mint's decimals; any other token
 * in base units with its short address (never named as a currency).
 */
export function amountText(mint: PublicKey | null, amount: bigint, decimals: Decimals, lang: "en" | "pt"): string {
  if (mint === null) return formatAsset(amount, SOL_DECIMALS, null, lang);
  const d = decimals.get(mint.toBase58());
  return d !== undefined ? formatAsset(amount, d, mint, lang) : `${amount} ${shortAddress(mint.toBase58())}`;
}

/** The transfer kinds: the ones with a counterparty, a direction and an amount. */
export type TransferItem = Extract<ActivityItem, { type: "sent" | "received" | "agent" }>;
export const isTransfer = (i: ActivityItem): i is TransferItem => i.type === "sent" || i.type === "received" || i.type === "agent";
/** An AI agent executed it: the wallet's own agent paid, or the payer's agent paid this wallet. */
export const byAgent = (i: TransferItem): boolean => i.type === "agent" || ("viaAgent" in i && !!i.viaAgent) || (i.type === "received" && !!i.agent);

/** System events about an agent (added, limits changed, revoked). The program has no event for an agent renewing or expiring, so there is none to list. */
export const AGENT_ACTION_KINDS: readonly string[] = ["addAgent", "updateAgentLimits", "revokeAgent"];
/** Any act related to an agent: wears the Nia-Orb in Activity. */
export const isAgentRelated = (i: ActivityItem): boolean => (isTransfer(i) ? byAgent(i) : i.type === "action" && AGENT_ACTION_KINDS.includes(i.kind));
/** Money left the wallet (sent by the owner or by the owner's agent). */
export const isOutgoing = (i: TransferItem): boolean => i.type !== "received";
/** "+" for money in, "−" (a real minus sign) for money out. */
export const signOf = (i: TransferItem): "+" | "−" => (isOutgoing(i) ? "−" : "+");

/** The payment key of `address` if the name book knows one: the one looked up, else that of a payment-key contact saved for it. */
export function paymentKeyOf(address: string, book: NameBook): string | null {
  return book.paymentKeys.get(address) ?? book.contacts.find((c) => c.kind === "alias" && c.address === address)?.target ?? null;
}
