// How an activity item is classified for display (components/ActivityList.tsx, components/Receipt.tsx).
import type { ActivityItem } from "./activity.ts";

/** The transfer kinds: the ones with a counterparty, a direction and an amount. */
export type TransferItem = Extract<ActivityItem, { type: "sent" | "received" | "agent" }>;
export const isTransfer = (i: ActivityItem): i is TransferItem => i.type === "sent" || i.type === "received" || i.type === "agent";
/** An AI agent executed it: the wallet's own agent paid, or the payer's agent paid this wallet. */
export const byAgent = (i: TransferItem): boolean => i.type === "agent" || (i.type === "received" && !!i.agent);
/** Money left the wallet (sent by the owner or by the owner's agent). */
export const isOutgoing = (i: TransferItem): boolean => i.type !== "received";
/** "+" for money in, "−" (a real minus sign) for money out. */
export const signOf = (i: TransferItem): "+" | "−" => (isOutgoing(i) ? "−" : "+");
