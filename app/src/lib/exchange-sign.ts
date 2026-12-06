// Passkey-signed Niara Exchange order intents and cancellations (E4b task A; exchange decision W8).
// TESTNET ONLY. The rules are niara-exchange-engine docs/webauthn-intent-spec.md:
//
//   text      = the signed text, UTF-8, lines joined by "\n", no trailing newline
//   domain    = "niara-exchange:intent:v1" | "niara-exchange:cancel:v1"   (24 ASCII bytes)
//   challenge = SHA-256(domain || u32_le(byte length of text) || text)
//
// The site sends the text; this module parses it under the spec and REBUILDS it from the parsed
// fields, and refuses unless the rebuilt bytes equal the received ones. So what the screen shows
// (the parsed fields, and the text itself) is exactly what the passkey signs, and a text the engine
// would never build is never signed. The wire signature is the engine's
// `{ scheme: "webauthn", publicKey, authenticatorData, clientDataJSON, signature }`: unpadded
// canonical base64url, a 33-byte compressed P-256 key, and r || s with low S.
import { PublicKey } from "@solana/web3.js";
import { concat, toBase64Url } from "./bytes.ts";
import { derToCompactLowS, sha256 } from "./niara.ts";

export const INTENT_DOMAIN = "niara-exchange:intent:v1";
export const CANCEL_DOMAIN = "niara-exchange:cancel:v1";

/** CAIP-2 of Solana devnet (the first 32 characters of its genesis hash), as the engine writes it. */
export const DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
/** The devnet niara_exchange program (the engine's `settlement` on solana-devnet). */
export const DEVNET_EXCHANGE_PROGRAM = "B311xH3PcEx86gdRbuinrGrh1r9G2qzjDCji8uc6eD9v";

const U64_MAX = (1n << 64n) - 1n;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const NONCE = /^[0-9a-f]{32}$/;
const TIF_TEXT = {
  GTC: "GTC (rests in the book until filled, cancelled or expired)",
  IOC: "IOC (fills now up to the limit price; the rest is cancelled)",
} as const;
const TESTNET_LINE = "TESTNET ONLY: no real assets, no real money.";

export type SignKind = "intent" | "cancel";

export interface ParsedIntent {
  kind: "intent";
  version: 1 | 2 | 3;
  chain: string;
  program: string;
  wallet: string;
  side: "buy" | "sell";
  asset: string;
  quantity: bigint;
  lotSize: bigint;
  limitPrice: bigint;
  timeInForce: "GTC" | "IOC";
  displayQuantity: bigint | null;
  paymentAsset: string;
  nonce: string;
  expiresAt: number;
}

export interface ParsedCancel {
  kind: "cancel";
  version: 1;
  chain: string;
  program: string;
  wallet: string;
  nonce: string;
}

export type ParsedText = ParsedIntent | ParsedCancel;

export class SignTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignTextError";
  }
}

/** A canonical base58 Solana public key (32 bytes, re-encodes identically). */
function address(field: string, v: string): string {
  try {
    if (new PublicKey(v).toBase58() === v) return v;
  } catch {
    // below
  }
  throw new SignTextError(`${field} is not a base58 public key`);
}

function positive(field: string, v: string): bigint {
  if (!DECIMAL.test(v)) throw new SignTextError(`${field} is not a plain decimal`);
  const n = BigInt(v);
  if (n <= 0n || n > U64_MAX) throw new SignTextError(`${field} must be a positive u64`);
  return n;
}

function nonce(v: string): string {
  if (!NONCE.test(v) || /^0+$/.test(v)) throw new SignTextError("nonce must be 16 non-zero bytes as 32 lowercase hex chars");
  return v;
}

/** Reads `Label: value` from `line`, or throws. `suffix` is the fixed text after the value. */
function field(line: string | undefined, label: string, suffix = ""): string {
  const prefix = `${label}: `;
  if (line === undefined || !line.startsWith(prefix) || !line.endsWith(suffix) || line.length <= prefix.length + suffix.length) {
    throw new SignTextError(`expected "${prefix}…${suffix}"`);
  }
  return line.slice(prefix.length, line.length - suffix.length);
}

/** The engine's `solanaIntentMessage`, mirrored (niara-exchange-engine src/intents/solana.ts). */
export function intentText(i: Omit<ParsedIntent, "kind">): string {
  const lines = [
    `Niara Exchange order intent v${i.version}`,
    TESTNET_LINE,
    "",
    `Chain: ${i.chain}`,
    `Program: ${i.program}`,
    `Wallet: ${i.wallet}`,
    `Side: ${i.side}`,
    `Asset: ${i.asset}`,
    `Quantity: ${i.quantity} (asset base units)`,
    `Lot size: ${i.lotSize} (asset base units)`,
    `Limit price: ${i.limitPrice} (payment base units per lot)`,
    ...(i.version === 1 ? [] : [`Time in force: ${TIF_TEXT[i.timeInForce]}`]),
    ...(i.version === 3 ? [`Display quantity: ${i.displayQuantity} (asset base units shown in the book at a time)`] : []),
    `Payment asset: ${i.paymentAsset}`,
    `Nonce: ${i.nonce}`,
    `Expires at: ${i.expiresAt} (unix seconds)`,
  ];
  return lines.join("\n");
}

/** The engine's `solanaCancelMessage`, mirrored (niara-exchange-engine src/intents/cancel.ts). */
export function cancelText(c: Omit<ParsedCancel, "kind">): string {
  return [`Niara Exchange cancel order v${c.version}`, TESTNET_LINE, "", `Chain: ${c.chain}`, `Program: ${c.program}`, `Wallet: ${c.wallet}`, `Order nonce: ${c.nonce}`].join("\n");
}

function parseIntent(lines: string[]): ParsedIntent {
  const head = /^Niara Exchange order intent v([123])$/.exec(lines[0] ?? "");
  if (!head) throw new SignTextError("not a Niara Exchange order intent (v1, v2 or v3)");
  const version = Number(head[1]) as 1 | 2 | 3;
  let k = 3;
  const next = () => lines[k++];
  const chain = field(next(), "Chain");
  const program = address("program", field(next(), "Program"));
  const wallet = address("wallet", field(next(), "Wallet"));
  const side = field(next(), "Side");
  if (side !== "buy" && side !== "sell") throw new SignTextError("side must be buy or sell");
  const asset = address("asset", field(next(), "Asset"));
  const quantity = positive("quantity", field(next(), "Quantity", " (asset base units)"));
  const lotSize = positive("lot size", field(next(), "Lot size", " (asset base units)"));
  const limitPrice = positive("limit price", field(next(), "Limit price", " (payment base units per lot)"));
  let timeInForce: "GTC" | "IOC" = "GTC";
  if (version !== 1) {
    const tif = field(next(), "Time in force");
    const found = (Object.keys(TIF_TEXT) as ("GTC" | "IOC")[]).find((x) => TIF_TEXT[x] === tif);
    if (!found) throw new SignTextError("time in force must be GTC or IOC");
    timeInForce = found;
  }
  let displayQuantity: bigint | null = null;
  if (version === 3) displayQuantity = positive("display quantity", field(next(), "Display quantity", " (asset base units shown in the book at a time)"));
  const paymentAsset = address("payment asset", field(next(), "Payment asset"));
  const n = nonce(field(next(), "Nonce"));
  const exp = field(next(), "Expires at", " (unix seconds)");
  if (!DECIMAL.test(exp) || !Number.isSafeInteger(Number(exp)) || Number(exp) <= 0) throw new SignTextError("expiry must be positive unix seconds");
  if (k !== lines.length) throw new SignTextError("unexpected lines after the expiry");

  if (asset === paymentAsset) throw new SignTextError("asset and payment asset must differ");
  if (quantity % lotSize !== 0n) throw new SignTextError("quantity must be a whole number of lots");
  if ((quantity / lotSize) * limitPrice > U64_MAX) throw new SignTextError("the order's total does not fit in u64");
  if (version === 3) {
    if (timeInForce !== "GTC") throw new SignTextError("an iceberg order must be GTC");
    if (displayQuantity! % lotSize !== 0n || displayQuantity! >= quantity) throw new SignTextError("display quantity must be whole lots, below the quantity");
  }
  return { kind: "intent", version, chain, program, wallet, side, asset, quantity, lotSize, limitPrice, timeInForce, displayQuantity, paymentAsset, nonce: n, expiresAt: Number(exp) };
}

function parseCancel(lines: string[]): ParsedCancel {
  if (lines[0] !== "Niara Exchange cancel order v1") throw new SignTextError("not a Niara Exchange cancellation (v1)");
  if (lines.length !== 7) throw new SignTextError("a cancellation has exactly 7 lines");
  return {
    kind: "cancel",
    version: 1,
    chain: field(lines[3], "Chain"),
    program: address("program", field(lines[4], "Program")),
    wallet: address("wallet", field(lines[5], "Wallet")),
    nonce: nonce(field(lines[6], "Order nonce")),
  };
}

/**
 * Parses the text the site asks to sign, as `kind`, and checks it is exactly the text the engine
 * builds for those fields, on Solana devnet and the devnet exchange program. Throws SignTextError.
 */
export function parseSignText(kind: SignKind, text: string): ParsedText {
  if (typeof text !== "string" || text.length === 0 || text.length > 4096) throw new SignTextError("empty or oversized text");
  if (text.includes("\r")) throw new SignTextError("lines must be joined by \\n only");
  const lines = text.split("\n");
  if (lines[1] !== TESTNET_LINE || lines[2] !== "") throw new SignTextError("missing the testnet notice");
  const parsed = kind === "intent" ? parseIntent(lines) : parseCancel(lines);
  if (parsed.chain !== DEVNET_CAIP2) throw new SignTextError("not Solana devnet");
  if (parsed.program !== DEVNET_EXCHANGE_PROGRAM) throw new SignTextError("not the Niara Exchange devnet program");
  const rebuilt = parsed.kind === "intent" ? intentText(parsed) : cancelText(parsed);
  if (rebuilt !== text) throw new SignTextError("the text is not in the exact form the Exchange signs");
  return parsed;
}

/** domain || u32_le(byte length of text) || text. */
export function signPreimage(kind: SignKind, text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, body.length, true);
  return concat(new TextEncoder().encode(kind === "intent" ? INTENT_DOMAIN : CANCEL_DOMAIN), len, body);
}

/** The 32 bytes the passkey signs. */
export async function signChallenge(kind: SignKind, text: string): Promise<Uint8Array> {
  return sha256(signPreimage(kind, text));
}

/** The engine's wire signature for a passkey (spec §3); exactly these five members. */
export interface WebauthnWireSignature {
  scheme: "webauthn";
  publicKey: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/**
 * The wire form from what the authenticator returned: `derSignature` is converted to r || s with
 * S replaced by n - S when S > n/2; every value is unpadded base64url.
 */
export function wireSignature(p: { publicKey: Uint8Array; authenticatorData: Uint8Array; clientDataJSON: Uint8Array; derSignature: Uint8Array }): WebauthnWireSignature {
  if (p.publicKey.length !== 33 || (p.publicKey[0] !== 0x02 && p.publicKey[0] !== 0x03)) throw new Error("publicKey must be a 33-byte compressed P-256 key");
  if (p.authenticatorData.length < 37) throw new Error("authenticatorData is too short");
  return {
    scheme: "webauthn",
    publicKey: toBase64Url(p.publicKey),
    authenticatorData: toBase64Url(p.authenticatorData),
    clientDataJSON: toBase64Url(p.clientDataJSON),
    signature: toBase64Url(derToCompactLowS(p.derSignature)),
  };
}
