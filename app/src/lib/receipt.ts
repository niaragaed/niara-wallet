// The receipt of one transfer, as plain data: what the dialog shows and the PNG draws. Nothing here
// is personal beyond what the activity row already shows (the counterparty's name as the owner
// labelled it, payment keys, short addresses, the date and the transaction signature).
import { explorerTx } from "./config.ts";
import { displayName, formatWhen, shortAddress, type NameBook } from "./display-name.ts";
import { agentPayerTitle, agentRequested, amountText, byAgent, isOutgoing, paymentKeyOf, receivedFromAgent, signOf, type Decimals, type TransferItem } from "./activity-view.ts";

/** The cluster the app talks to. TESTNET ONLY: nothing simulated may look real. */
export const NETWORK = { name: "Solana devnet", testnet: true } as const;

/** The mark on every testnet receipt, in both languages whatever the app's language. */
export const TESTNET_MARK = "TESTNET — sem valor real / no real value";

export interface ReceiptParty {
  /** The nickname (or "You"). */
  name: string;
  /** The payment key ("@maria.silva") when known, else the short address. */
  id: string;
  /** The full address. */
  address: string;
}

export interface ReceiptData {
  direction: "sent" | "received";
  /** An AI agent executed it. */
  byAgent: boolean;
  /** The owner approved a payment the agent asked for (W7j): "requested by", not "paid by". */
  agentRequested: boolean;
  /** Which side of an agent's payment this wallet is: "payer" (its own agent paid), "payee" (another wallet's agent paid it), null (no agent). */
  agentSide: "payer" | "payee" | null;
  /** The amount with its sign: "−US$ 12.50 USDC". */
  amount: string;
  /** The counterparty's display name (nickname, else payment key, else short address); "" when unknown. For money another wallet's agent paid: "@alias's agent". */
  counterpartyName: string;
  from: ReceiptParty;
  to: ReceiptParty;
  /** Date and time in the app's language (never the browser's), whole. */
  when: string;
  network: string;
  testnet: boolean;
  signature: string;
  explorerUrl: string;
}

export function buildReceipt(
  item: TransferItem,
  ctx: {
    wallet: string;
    /** This wallet's own payment key, if it has one. */
    ownKey: string | null;
    book: NameBook;
    decimals: Decimals;
    lang: "en" | "pt";
    /** What to call the owner and an unknown counterparty. */
    you: string;
    unknown: string;
    /** "@alias's agent" in the app's language (t.activity.agentOf). */
    agentOf: (who: string) => string;
    /** Time zone for the date; undefined = the device's. */
    timeZone?: string;
  },
): ReceiptData {
  const out = isOutgoing(item);
  const own: ReceiptParty = { name: ctx.you, id: ctx.ownKey ? `@${ctx.ownKey}` : shortAddress(ctx.wallet), address: ctx.wallet };
  let other: ReceiptParty;
  let counterpartyName = "";
  if (item.counterparty) {
    const address = item.counterparty.toBase58();
    const key = paymentKeyOf(address, ctx.book);
    const name = displayName(address, ctx.book).text;
    counterpartyName = receivedFromAgent(item) ? agentPayerTitle(address, ctx.book, ctx.agentOf) : name;
    other = { name, id: key ? `@${key}` : shortAddress(address), address };
  } else {
    counterpartyName = ctx.unknown;
    other = { name: ctx.unknown, id: "—", address: "" };
  }
  return {
    direction: out ? "sent" : "received",
    byAgent: byAgent(item),
    agentRequested: agentRequested(item),
    agentSide: !byAgent(item) ? null : receivedFromAgent(item) ? "payee" : "payer",
    amount: `${signOf(item)}${amountText(item.mint, item.amount, ctx.decimals, ctx.lang)}`,
    counterpartyName,
    from: out ? own : other,
    to: out ? other : own,
    when: formatWhen(item.time, ctx.lang, ctx.timeZone),
    network: NETWORK.name,
    testnet: NETWORK.testnet,
    signature: item.signature,
    explorerUrl: explorerTx(item.signature),
  };
}
