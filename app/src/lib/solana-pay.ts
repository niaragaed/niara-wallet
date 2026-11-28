// Solana Pay transfer requests (https://docs.solanapay.com/spec):
//   solana:<recipient>?amount=<decimal>&spl-token=<mint>&reference=<key>&label=&message=&memo=
// Transaction requests (solana:https://...) are accepted only from this app's
// own /api/pay (see pay-request.ts): their parameters are read and paid
// through the normal passkey flow. Any other host is refused.
import { PublicKey } from "@solana/web3.js";
import { USDT_DECIMALS, USDT_MINT } from "./config.ts";
import { PayRequestError, isOwnPayLink, parsePayParams, transactionRequestLink } from "./pay-request.ts";
import { formatUnits } from "./units.ts";

export interface TransferRequest {
  recipient: PublicKey;
  /** Decimal string in token (or SOL) units, as written in the URL. */
  amount?: string;
  splToken?: PublicKey;
  references: PublicKey[];
  label?: string;
  message?: string;
  memo?: string;
}

export class SolanaPayError extends Error {
  readonly code: "not-solana" | "transaction-request" | "bad-recipient" | "bad-amount" | "bad-token" | "bad-reference";
  constructor(code: SolanaPayError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

function parseKey(s: string, code: SolanaPayError["code"]): PublicKey {
  try {
    const k = new PublicKey(s);
    if (k.toBase58() !== s) throw new Error();
    return k;
  } catch {
    throw new SolanaPayError(code, `not a valid address: ${s}`);
  }
}

/**
 * Parses a transfer request, or a transaction request whose link is this
 * app's /api/pay on one of `payOrigins`.
 */
export function parseSolanaPayUrl(input: string, payOrigins: readonly string[] = []): TransferRequest {
  const s = input.trim();
  if (!/^solana:/i.test(s)) throw new SolanaPayError("not-solana", "not a solana: URL");
  const link = transactionRequestLink(s);
  if (link) {
    if (!isOwnPayLink(link, payOrigins)) throw new SolanaPayError("transaction-request", "transaction requests are only accepted from Niara Wallet");
    try {
      const p = parsePayParams(link.searchParams);
      return {
        recipient: p.recipient,
        amount: formatUnits(p.amount, USDT_DECIMALS).replace(/,/g, ""),
        splToken: USDT_MINT,
        references: [p.reference],
        label: p.label,
        message: p.message,
      };
    } catch (e) {
      if (e instanceof PayRequestError) {
        const code = e.code === "bad-amount" ? "bad-amount" : e.code === "bad-mint" ? "bad-token" : e.code === "bad-reference" ? "bad-reference" : "bad-recipient";
        throw new SolanaPayError(code, e.message);
      }
      throw e;
    }
  }
  const rest = s.slice("solana:".length);
  const decoded = decodeURIComponent(rest.split("?")[0] ?? "");
  if (/^https?:/i.test(decoded)) {
    throw new SolanaPayError("transaction-request", "transaction requests are only accepted from Niara Wallet");
  }
  const q = rest.indexOf("?");
  const params = new URLSearchParams(q >= 0 ? rest.slice(q + 1) : "");
  const recipient = parseKey(decoded, "bad-recipient");

  const amount = params.get("amount") ?? undefined;
  if (amount !== undefined && !/^\d+(\.\d+)?$/.test(amount)) {
    throw new SolanaPayError("bad-amount", "amount must be a plain decimal number");
  }
  const tokenParam = params.get("spl-token");
  const splToken = tokenParam ? parseKey(tokenParam, "bad-token") : undefined;
  const references = params.getAll("reference").map((r) => parseKey(r, "bad-reference"));

  const opt = (k: string) => {
    const v = params.get(k);
    return v === null || v === "" ? undefined : v;
  };
  return { recipient, amount, splToken, references, label: opt("label"), message: opt("message"), memo: opt("memo") };
}

export function encodeSolanaPayUrl(r: {
  recipient: PublicKey;
  amount?: string;
  splToken?: PublicKey;
  reference?: PublicKey;
  label?: string;
  message?: string;
}): string {
  const parts: string[] = [];
  const add = (k: string, v: string | undefined) => {
    if (v !== undefined && v !== "") parts.push(`${k}=${encodeURIComponent(v)}`);
  };
  add("amount", r.amount);
  add("spl-token", r.splToken?.toBase58());
  add("reference", r.reference?.toBase58());
  add("label", r.label);
  add("message", r.message);
  return `solana:${r.recipient.toBase58()}${parts.length ? `?${parts.join("&")}` : ""}`;
}
