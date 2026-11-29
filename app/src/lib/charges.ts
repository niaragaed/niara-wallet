// Charges: the owner's list of payment requests, kept in the app's Upstash store with NO expiry.
// Shared by the browser, the server routes (/api/charges/*) and the MCP connector.
//
// A charge never expires by time. It closes only when it is paid with a valid payment (the
// shared rule in payment-proof.ts: the reference AND exactly the amount of the mint to the
// wallet) or when its owner revokes it. A payment with another amount, mint or recipient does
// not close it: it stays Open and payable, and the list shows the invalid payment next to it.
//
// Writes are proved by the wallet's own keys; Niara holds none. The signed message is
//   "niara-wallet:charges:v1" | u32 len | chain tag | wallet (32) | u8 action | body | nonce (32)
// where body is, for create: reference (32) | u64 amount | u8 has-mint | mint (32)? | u8 decimals
// | u32 len | label | u32 len | message; for revoke and delete: reference (32); for session: empty.
// The owner signs sha256(message) as a WebAuthn challenge with one passkey of the wallet; an
// agent signs the message itself with its ed25519 key. The nonce is issued by the server, single
// use, valid 5 minutes.
import { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url } from "./bytes.ts";
import { MAX_LABEL_LEN, MAX_MESSAGE_LEN } from "./pay-request.ts";
import { sha256 } from "./niara.ts";

export const CHARGE_DOMAIN = "niara-wallet:charges:v1";
export const CHARGE_NONCE_TTL_SEC = 5 * 60;
export const CHARGE_SESSION_TTL_SEC = 12 * 60 * 60;
export const CHARGE_ACTIONS = { create: 1, revoke: 2, delete: 3, session: 4 } as const;
export type ChargeAction = keyof typeof CHARGE_ACTIONS;

/** What the signer commits to when creating a charge. Amounts are base units, as decimal strings. */
export interface ChargeFields {
  reference: string;
  amount: string;
  /** null = SOL. */
  mint: string | null;
  decimals: number;
  label: string;
  message: string;
}

export type ChargeCreator = { kind: "owner"; passkey: string } | { kind: "agent"; agent: string };

/** A final state, cached so it is never queried again. */
export interface ChargeFinal {
  state: "paid" | "paid-after-revocation";
  signature: string;
  payments: number;
  checkedAt: number;
}

export interface ChargeRecord extends ChargeFields {
  v: 1;
  wallet: string;
  createdAt: number;
  createdBy: ChargeCreator;
  revokedAt: number | null;
  /** Hidden from the list by its owner. The record is kept, so a revoked charge stays refused. */
  deletedAt: number | null;
  final: ChargeFinal | null;
}

export type ChargeStatus = "open" | "paid" | "revoked" | "paid-after-revocation";

export class ChargeError extends Error {}

const enc = new TextEncoder();
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const str = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};

export function parseKey(s: unknown, what: string): PublicKey {
  if (typeof s !== "string") throw new ChargeError(`${what}: missing`);
  try {
    const k = new PublicKey(s);
    if (k.toBase58() !== s) throw new Error();
    return k;
  } catch {
    throw new ChargeError(`${what}: not an address`);
  }
}

function text(s: unknown, max: number, what: string): string {
  if (s === undefined || s === null) return "";
  if (typeof s !== "string" || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) throw new ChargeError(`${what}: at most ${max} characters, no control characters`);
  return s.trim();
}

/** Checks the fields as the server stores them. Throws ChargeError. */
export function validateFields(f: unknown): ChargeFields {
  const o = (f ?? {}) as Record<string, unknown>;
  parseKey(o.reference, "reference");
  // Every registered charge has a fixed amount: "any amount" is the plain address QR, never a charge.
  if (o.amount === undefined || o.amount === null || o.amount === "") throw new ChargeError("amount: a charge needs a fixed amount above zero");
  if (typeof o.amount !== "string" || !/^[1-9]\d{0,19}$/.test(o.amount) || BigInt(o.amount) >= 1n << 64n) throw new ChargeError("amount: a positive integer in base units");
  if (o.mint !== null) parseKey(o.mint, "mint");
  if (!Number.isInteger(o.decimals) || (o.decimals as number) < 0 || (o.decimals as number) > 18) throw new ChargeError("decimals");
  if (o.mint === null && o.decimals !== 9) throw new ChargeError("decimals: SOL has 9");
  return {
    reference: o.reference as string,
    amount: o.amount,
    mint: o.mint as string | null,
    decimals: o.decimals as number,
    label: text(o.label, MAX_LABEL_LEN, "label"),
    message: text(o.message, MAX_MESSAGE_LEN, "message"),
  };
}

export function parseNonce(s: unknown): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s)) throw new ChargeError("nonce: malformed");
  return fromBase64Url(s);
}

/** The exact bytes a charge write commits to (see the header). */
export function chargeMessage(p: { chainTag: string; wallet: PublicKey; action: ChargeAction; fields?: ChargeFields; reference?: string; nonce: string }): Uint8Array {
  let body: Uint8Array;
  if (p.action === "create") {
    if (!p.fields) throw new ChargeError("create needs the charge fields");
    const f = p.fields;
    body = concat(
      parseKey(f.reference, "reference").toBytes(),
      u64(BigInt(f.amount)),
      f.mint === null ? new Uint8Array([0]) : concat(new Uint8Array([1]), parseKey(f.mint, "mint").toBytes()),
      new Uint8Array([f.decimals]),
      str(f.label),
      str(f.message),
    );
  } else if (p.action === "revoke" || p.action === "delete") {
    body = parseKey(p.reference, "reference").toBytes();
  } else {
    body = new Uint8Array(0);
  }
  return concat(enc.encode(CHARGE_DOMAIN), str(p.chainTag), p.wallet.toBytes(), new Uint8Array([CHARGE_ACTIONS[p.action]]), body, parseNonce(p.nonce));
}

/** The 32-byte WebAuthn challenge for an owner write: sha256 of the message. */
export function chargeChallenge(message: Uint8Array): Promise<Uint8Array> {
  return sha256(message);
}

/** Status from the record alone (live checks can only add a final state). */
export function chargeStatus(r: Pick<ChargeRecord, "revokedAt" | "final">): ChargeStatus {
  if (r.final) return r.final.state;
  return r.revokedAt ? "revoked" : "open";
}

/** The final state a valid first payment gives: after revocation if it landed after the owner revoked. */
export function finalFor(r: Pick<ChargeRecord, "revokedAt">, first: { signature: string; blockTime: number | null }, payments: number, nowSec: number): ChargeFinal {
  const after = r.revokedAt !== null && first.blockTime !== null && first.blockTime > r.revokedAt;
  return { state: after ? "paid-after-revocation" : "paid", signature: first.signature, payments, checkedAt: nowSec };
}

/** What anyone holding the link may read: enough to pay it, nothing about who made it. */
export interface PublicCharge {
  reference: string;
  wallet: string;
  amount: string;
  mint: string | null;
  decimals: number;
  label: string;
  message: string;
  createdAt: number;
  status: ChargeStatus;
}

export function publicView(r: ChargeRecord): PublicCharge {
  return {
    reference: r.reference,
    wallet: r.wallet,
    amount: r.amount,
    mint: r.mint,
    decimals: r.decimals,
    label: r.label,
    message: r.message,
    createdAt: r.createdAt,
    status: chargeStatus(r),
  };
}
