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
/**
 * An AI agent acted: the wallet's own agent paid, the payer's agent paid this wallet, or (W7j) the
 * owner approved a payment an agent asked for (`proposedBy`, recorded on-chain).
 */
export const byAgent = (i: TransferItem): boolean =>
  i.type === "agent" || ("viaAgent" in i && !!i.viaAgent) || (i.type === "received" && !!i.agent) || agentRequested(i);
/** The owner approved with the passkey a payment an agent asked for (an approval link, W7j). */
export const agentRequested = (i: TransferItem): boolean => "proposedBy" in i && !!i.proposedBy;

/** An agent's configuration changed (created, limits changed, revoked, renewed): an agent act, shown with the Nia-Orb. */
export type AgentConfigItem = Extract<ActivityItem, { type: "agentConfig" }>;
export const isAgentConfig = (i: ActivityItem): i is AgentConfigItem => i.type === "agentConfig";
/** An agent of this wallet created or cancelled a charge to it (W7j task D): an agent act, with the Nia-Orb. */
export type AgentChargeItem = Extract<ActivityItem, { type: "agentCharge" }>;
export const isAgentCharge = (i: ActivityItem): i is AgentChargeItem => i.type === "agentCharge";

/**
 * Where a row belongs. "value": money moved (sent, received, an agent's payment, a payment the owner
 * approved at an agent's request): the Statement, and nothing else. "agent": an agent's configuration
 * (created, limits changed, renewed, revoked): Agents > Agent history. "charge": a charge an agent
 * created or cancelled: followed in Charges (lib/charge-chain.ts), not here. "account": everything else
 * the wallet logged (passkeys, approval policy, payment keys, charges sessions, delegations, wallet
 * created): Settings > Account history.
 */
export type RowClass = "value" | "agent" | "charge" | "account";
export function classifyRow(i: ActivityItem): RowClass {
  if (isTransfer(i)) return "value";
  if (isAgentConfig(i)) return "agent";
  if (isAgentCharge(i)) return "charge";
  return "account";
}
/** The rows the Statement lists: money in and money out, whoever made it (the owner or an agent). */
export const isActivityRow = (i: ActivityItem): boolean => classifyRow(i) === "value";
/** The rows of Settings > Account history. */
export const isAccountEvent = (i: ActivityItem): i is Extract<ActivityItem, { type: "action" | "created" }> => classifyRow(i) === "account";
/** Which icon an account event wears in Account history (components/AccountHistory.tsx picks the glyph). */
export type AccountIcon = "key" | "shield" | "at" | "charges" | "delegation" | "wallet" | "other";
export function accountIcon(i: Extract<ActivityItem, { type: "action" | "created" }>): AccountIcon {
  if (i.type === "created") return "wallet";
  switch (i.kind) {
    case "addPasskey":
    case "removePasskey":
      return "key";
    case "setPolicy":
      return "shield";
    case "registerAlias":
    case "releaseAlias":
      return "at";
    case "createCharge":
    case "revokeCharge":
    case "payCharge":
    case "openChargeSession":
    case "closeChargeSession":
      return "charges";
    case "approve":
    case "revoke":
    case "approveDelegation":
      return "delegation";
    default:
      return "other";
  }
}
/** Any act related to an agent: wears the Nia-Orb (in the Statement only money an agent made or asked for is listed). */
export const isAgentRelated = (i: ActivityItem): boolean => (isTransfer(i) ? byAgent(i) : isAgentConfig(i) || isAgentCharge(i));
/** This wallet received money that another wallet's agent paid. */
export const receivedFromAgent = (i: ActivityItem): i is Extract<TransferItem, { type: "received" }> => i.type === "received" && byAgent(i);
/** "@alias's agent" for money another wallet's agent paid: the payer's payment key, else its short address. */
export function agentPayerTitle(payer: string, book: NameBook, agentOf: (who: string) => string): string {
  const key = paymentKeyOf(payer, book);
  return agentOf(key ? `@${key}` : shortAddress(payer));
}
/** Money left the wallet (sent by the owner or by the owner's agent). */
export const isOutgoing = (i: TransferItem): boolean => i.type !== "received";
/** "+" for money in, "−" (a real minus sign) for money out. */
export const signOf = (i: TransferItem): "+" | "−" => (isOutgoing(i) ? "−" : "+");

/** The payment key of `address` if the name book knows one: the one looked up, else that of a payment-key contact saved for it. */
export function paymentKeyOf(address: string, book: NameBook): string | null {
  return book.paymentKeys.get(address) ?? book.contacts.find((c) => c.kind === "alias" && c.address === address)?.target ?? null;
}
