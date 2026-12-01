// Charges: the owner's list of payment requests, kept in the app's Upstash store with NO expiry.
// Shared by the browser, the server routes (/api/charges/*) and the MCP connector.
//
// A charge never expires by time. It closes only when it is paid with a valid payment (the
// shared rule in payment-proof.ts: the reference AND exactly the amount of the mint to the
// wallet) or when its owner revokes it. A payment with another amount, mint or recipient does
// not close it: it stays Open and payable, and the list shows the invalid payment next to it.
// Every charge has a fixed amount above zero; "any amount" is the plain address QR, never a charge.
//
// Writes are proved by the wallet's own keys; Niara holds none. The signed message is
//   "niara-wallet:charges:v2" | u32 len | chain tag | wallet (32) | u8 action | body | i64 at | nonce (32)
// where body is, for create: reference (32) | u64 amount | u8 has-mint | mint (32)? | u8 decimals
// | u32 len | label | u32 len | message; for revoke and delete: reference (32).
// `at` is the signer's clock (unix seconds); the server accepts it within 5 minutes of its own and
// stores it as createdAt / revokedAt / deletedAt. The owner signs sha256(message) as a WebAuthn
// challenge with one passkey of the wallet; an agent signs the message itself with its ed25519
// key. Inside the owner's 12-hour session, a create is signed instead by a session key the passkey
// delegated to (SessionDelegation), with no new passkey prompt. The nonce is issued by the server,
// single use, valid 5 minutes.
//
// Before a device is removed, the app signs the open charges that device created again (action
// "reissue"): the create body over the STORED fields plus the ORIGINAL createdAt, with a fresh
// nonce, signed at `resignedAt` by another device of the wallet (its passkey or its session key):
//   ... | u8 5 | create body | i64 createdAt | i64 resignedAt (the `at`) | nonce
// The record keeps createdAt and gains resignedAt; its creation proof and signer are replaced. A
// reader checks both times from the signed message. Without this, a removed device's charges could
// no longer be verified.
//
// Every record keeps the exact signed message, the nonce and the proof of its creation, and of its
// revocation and removal (charge-verify.ts), so the browser can check a record itself against the
// wallet's on-chain keys instead of trusting the store. Records written before proofs existed
// (v: 1) have none: they are no longer payable anywhere ("This charge must be created again").
import { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url } from "./bytes.ts";
import { MAX_LABEL_LEN, MAX_MESSAGE_LEN } from "./pay-request.ts";
import { sha256 } from "./niara.ts";

export const CHARGE_DOMAIN = "niara-wallet:charges:v2";
/** How far the signer's clock (`at`) may be from the server's. */
export const CHARGE_CLOCK_SKEW_SEC = 5 * 60;
export const CHARGE_NONCE_TTL_SEC = 5 * 60;
export const CHARGE_SESSION_TTL_SEC = 12 * 60 * 60;
/** 4 was "open the list" before session keys; the list now opens with a delegation (below). */
export const CHARGE_ACTIONS = { create: 1, revoke: 2, delete: 3, reissue: 5 } as const;
export const DELEGATION_DOMAIN = "niara-wallet:charges-session:v1";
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

/** `passkey` is the device key that signed (directly, or the delegation of the session key that signed). */
export type ChargeCreator = { kind: "owner"; passkey: string } | { kind: "agent"; agent: string };

/** One passkey assertion. Binary fields are base64url; `passkey` is the device key (hex, 33 bytes). */
export interface PasskeyProof {
  kind: "passkey";
  passkey: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/**
 * The owner's 12-hour charges session: one passkey assertion over sha256 of
 *   "niara-wallet:charges-session:v1" | u32 len | chain tag | wallet (32) | session key (65) | i64 expiresAt | nonce (32)
 * delegates charge creation to a P-256 key the browser generated (non-extractable, kept only on
 * that device) until `expiresAt`. Revoking and removing still need a fresh passkey assertion.
 */
export interface SessionDelegation {
  /** Uncompressed P-256 public key (65 bytes), hex. */
  sessionKey: string;
  expiresAt: number;
  nonce: string;
  /** The exact delegation message (base64url). */
  message: string;
  proof: PasskeyProof;
}

/** A proof as sent and stored. */
export type WriteProof =
  | PasskeyProof
  | { kind: "agent"; agent: string; signature: string }
  /** ECDSA P-256 / SHA-256 over the message by the delegated session key; `signature` is r || s (64 bytes). */
  | { kind: "session"; delegation: SessionDelegation; signature: string };

/** One signed write as stored: the exact signed bytes (base64url), the server nonce, the signer's time and the proof. */
export interface SignedWrite {
  message: string;
  nonce: string;
  at: number;
  proof: WriteProof;
}

/** A final state, cached so it is never queried again. */
export interface ChargeFinal {
  state: "paid" | "paid-after-revocation";
  signature: string;
  payments: number;
  checkedAt: number;
}

export interface ChargeRecord extends ChargeFields {
  /** 1: written before proofs were stored (no `created`); 2: every write carries its proof. */
  v: 1 | 2;
  wallet: string;
  createdAt: number;
  createdBy: ChargeCreator;
  /** The creation as signed (v2), or its re-signing by another device (then `resignedAt` is set). */
  created?: SignedWrite;
  /** When another device signed the record again before the creating device was removed; createdAt stays the original. */
  resignedAt?: number | null;
  revokedAt: number | null;
  /** The owner's signed revocation (v2): the tombstone. */
  revocation?: SignedWrite | null;
  /** Hidden from the list by its owner. The record is kept, so a revoked charge stays refused. */
  deletedAt: number | null;
  deletion?: SignedWrite | null;
  final: ChargeFinal | null;
}

export type ChargeStatus = "open" | "paid" | "revoked" | "paid-after-revocation";

export class ChargeError extends Error {
  /** A machine-readable reason, when a reader acts on it (e.g. "agent-revoked"). */
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

/** What payers and the owner are told about a record with no proof (charge-verify.ts, recordBlock). */
export const CHARGE_UNSIGNED = { en: "This charge must be created again", pt: "Esta cobrança precisa ser criada de novo" } as const;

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
const i64 = (n: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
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
export function chargeMessage(p: { chainTag: string; wallet: PublicKey; action: ChargeAction; fields?: ChargeFields; reference?: string; createdAt?: number; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  let body: Uint8Array;
  if (p.action === "create" || p.action === "reissue") {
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
    if (p.action === "reissue") {
      const c = p.createdAt;
      if (c === undefined || !Number.isSafeInteger(c) || c < 0 || c > p.at) throw new ChargeError("createdAt: the original creation time, not after the re-signing");
      body = concat(body, i64(c));
    }
  } else if (p.action === "revoke" || p.action === "delete") {
    body = parseKey(p.reference, "reference").toBytes();
  } else {
    throw new ChargeError("action: create, revoke, delete or reissue");
  }
  return concat(enc.encode(CHARGE_DOMAIN), str(p.chainTag), p.wallet.toBytes(), new Uint8Array([CHARGE_ACTIONS[p.action]]), body, i64(p.at), parseNonce(p.nonce));
}

/** The exact bytes a session delegation commits to (see SessionDelegation). */
export function delegationMessage(p: { chainTag: string; wallet: PublicKey; sessionKey: Uint8Array; expiresAt: number; nonce: string }): Uint8Array {
  if (p.sessionKey.length !== 65 || p.sessionKey[0] !== 4) throw new ChargeError("session key: an uncompressed P-256 key");
  if (!Number.isSafeInteger(p.expiresAt) || p.expiresAt < 0) throw new ChargeError("expiresAt: unix seconds");
  return concat(enc.encode(DELEGATION_DOMAIN), str(p.chainTag), p.wallet.toBytes(), p.sessionKey, i64(p.expiresAt), parseNonce(p.nonce));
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

/**
 * Which charges the Charges screen looks up on the chain, to keep RPC calls low: Open charges are
 * polled while the screen is open; Revoked ones are checked once when it opens and when the owner
 * asks ("Check again"), since only a payment made outside Niara can still arrive; a final state
 * (paid, paid after revocation) is cached and never looked up again.
 */
export function checkPlan<T extends { reference: string; final: ChargeFinal | null }>(items: readonly T[], statusOf: (c: T) => ChargeStatus): { poll: T[]; once: T[] } {
  const live = items.filter((c) => c.final === null);
  return { poll: live.filter((c) => statusOf(c) === "open"), once: live.filter((c) => statusOf(c) === "revoked") };
}

/** The final state a valid first payment gives: after revocation if it landed after the owner revoked. */
export function finalFor(r: Pick<ChargeRecord, "revokedAt">, first: { signature: string; blockTime: number | null }, payments: number, nowSec: number): ChargeFinal {
  const after = r.revokedAt !== null && first.blockTime !== null && first.blockTime > r.revokedAt;
  return { state: after ? "paid-after-revocation" : "paid", signature: first.signature, payments, checkedAt: nowSec };
}

/**
 * What anyone holding the link may read: enough to pay it, and the signed writes so the payer's
 * browser can verify the record against the wallet's on-chain keys (it names the device key or
 * agent key that signed, both public on-chain anyway). Removal and the cached final state are not included.
 */
export interface PublicCharge {
  v: 1 | 2;
  reference: string;
  wallet: string;
  amount: string;
  mint: string | null;
  decimals: number;
  label: string;
  message: string;
  createdAt: number;
  created: SignedWrite | null;
  resignedAt: number | null;
  revokedAt: number | null;
  revocation: SignedWrite | null;
  /** As stored, before the reader checks the revocation's proof. */
  status: ChargeStatus;
}

export function publicView(r: ChargeRecord): PublicCharge {
  return {
    v: r.v,
    reference: r.reference,
    wallet: r.wallet,
    amount: r.amount,
    mint: r.mint,
    decimals: r.decimals,
    label: r.label,
    message: r.message,
    createdAt: r.createdAt,
    created: r.created ?? null,
    resignedAt: r.resignedAt ?? null,
    revokedAt: r.revokedAt,
    revocation: r.revocation ?? null,
    status: chargeStatus(r),
  };
}
