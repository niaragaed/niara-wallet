// Charges: payment requests that live ON-CHAIN (docs/program-v2-spec.md §15.6). Shared by the
// browser, the server routes (/api/charges/*) and the MCP connector.
//
// A charge is the niara_wallet account ["charge", wallet, reference]: it exists while the charge
// is open, holds the exact amount and mint, and is closed in the same instruction that pays it
// (pay_charge, or a Niara wallet's PayCharge / agent_pay_charge) or revokes it. Status always
// comes from the chain (charge-chain.ts): the account exists = Open; closed = the ChargePaid or
// ChargeRevoked event found through the reference. A second payment, or the payment of a revoked
// charge, fails in the program because the account no longer exists.
//
// Every charge has a fixed amount above zero and is paid only through `pay_charge` (the Solana Pay
// transaction request at /api/pay, or the Niara app). There is no transfer link for a charge: a
// plain transfer to the wallet is a deposit ("receive any amount", the address QR), never a
// charge payment, even with the right amount or the reference.
//
// The app's Upstash store keeps only the owner's list index (which references a wallet has) and
// the label and message, which readers check against the label hash the creator committed to
// on-chain (charge-chain.ts, labelMatches). Records written before charges moved on-chain (v1, v2)
// are kept and shown as "Old charge: create it again": they are not payable anywhere.
//
// The owner creates and revokes charges with the 12-hour charges session key (lib/charge-session-key.ts),
// which ONE passkey tap registers on-chain (execute OpenChargeSession). The same session key signs
// the owner's contacts and agent names (lib/contacts.ts, lib/agent-names.ts): the proof types below
// (passkey assertion, session key, agent) are theirs.
import { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url } from "./bytes.ts";
import { MAX_LABEL_LEN, MAX_MESSAGE_LEN } from "./pay-request.ts";
import { sha256 } from "./niara.ts";

/** How far a signer's clock (`at`) may be from the server's (contacts, agent names). */
export const CHARGE_CLOCK_SKEW_SEC = 5 * 60;
export const CHARGE_NONCE_TTL_SEC = 5 * 60;
export const CHARGE_SESSION_TTL_SEC = 12 * 60 * 60;
/** Domain of the first, off-chain session delegation (v1, still verified for records signed with it). */
export const DELEGATION_DOMAIN = "niara-wallet:charges-session:v1";
/** What the session key signs to prove it holds the key when it opens the list (server cookie). */
export const LIST_PROOF_DOMAIN = "niara-wallet:charges-list:v1";

export class ChargeError extends Error {
  /** A machine-readable reason, when a reader acts on it (e.g. "agent-revoked"). */
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

/** What payers and the owner are told about a charge from before charges moved on-chain. */
export const CHARGE_OLD = { en: "Old charge: create it again", pt: "Cobrança antiga: crie de novo" } as const;

// ---------------------------------------------------------------- the list index

/** One entry of the owner's list in the store. Amount, mint and state come from the chain. */
export interface ChargeIndex {
  v: 3;
  reference: string;
  wallet: string;
  label: string;
  message: string;
  /** When the server listed it (unix seconds); for ordering only. */
  listedAt: number;
  /** Hidden from the list by its owner (a closed charge only). */
  deletedAt: number | null;
}

/** A record written before charges moved on-chain (v1, v2): only what the list still shows. */
export interface OldChargeRecord {
  v: 1 | 2;
  reference: string;
  wallet: string;
  amount: string;
  /** null = SOL. */
  mint: string | null;
  decimals: number;
  label: string;
  message: string;
  createdAt: number;
  deletedAt: number | null;
}

export type StoredCharge = ChargeIndex | OldChargeRecord;

export const isOldCharge = (c: { v: number }): c is OldChargeRecord => c.v === 1 || c.v === 2;

/**
 * What anyone holding a charge link may read (GET /api/charges/<reference>): the label and message
 * from the store and, for a current charge, the state the server read from the chain. Readers that
 * matter (Pay, /api/pay, the MCP) read the chain again themselves and check the label against the
 * on-chain hash.
 */
export interface PublicCharge {
  v: 1 | 2 | 3;
  reference: string;
  wallet: string;
  label: string;
  message: string;
  /** Old records only (v1, v2): what they asked for. Never payable. */
  old: { amount: string; mint: string | null; decimals: number; createdAt: number } | null;
}

export function publicView(r: StoredCharge): PublicCharge {
  return {
    v: r.v,
    reference: r.reference,
    wallet: r.wallet,
    label: r.label,
    message: r.message,
    old: isOldCharge(r) ? { amount: r.amount, mint: r.mint, decimals: r.decimals, createdAt: r.createdAt } : null,
  };
}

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

/** The label and message as stored and hashed (trimmed, bounded, no control characters). Throws ChargeError. */
export function validateLabel(o: { label?: unknown; message?: unknown }): { label: string; message: string } {
  return { label: text(o.label, MAX_LABEL_LEN, "label"), message: text(o.message, MAX_MESSAGE_LEN, "message") };
}

export function parseNonce(s: unknown): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s)) throw new ChargeError("nonce: malformed");
  return fromBase64Url(s);
}

// ---------------------------------------------------------------- proofs (contacts, agent names)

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
 * The owner's 12-hour session: a passkey assertion that delegates to a P-256 key the browser
 * generated (non-extractable, kept only on that device) until `expiresAt`.
 *
 * v2 (current): the assertion IS the `execute` that registered the key on-chain
 * (WalletAction::OpenChargeSession { session_key, expires_at }, signed at the wallet's nonce
 * `walletNonce` with request expiry `txExpiresAt`); a reader recomputes that execute payload.
 * v1 (before charges moved on-chain): an assertion over
 *   "niara-wallet:charges-session:v1" | u32 len | chain tag | wallet (32) | session key (65) | i64 expiresAt | nonce (32)
 * still verified for contacts and agent names signed with it.
 */
export type SessionDelegation =
  | {
      v?: undefined;
      /** Uncompressed P-256 public key (65 bytes), hex. */
      sessionKey: string;
      expiresAt: number;
      nonce: string;
      /** The exact delegation message (base64url). */
      message: string;
      proof: PasskeyProof;
    }
  | {
      v: 2;
      /** Uncompressed P-256 public key (65 bytes), hex. */
      sessionKey: string;
      expiresAt: number;
      /** The wallet nonce the execute was signed at (decimal). */
      walletNonce: string;
      /** The execute request's own expiry (unix seconds). */
      txExpiresAt: number;
      proof: PasskeyProof;
    };

/** A proof as sent and stored. */
export type WriteProof =
  | PasskeyProof
  | { kind: "agent"; agent: string; signature: string }
  /** ECDSA P-256 / SHA-256 over the message by the delegated session key; `signature` is r || s (64 bytes). */
  | { kind: "session"; delegation: SessionDelegation; signature: string };

const enc = new TextEncoder();
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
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

/** The exact bytes a v1 session delegation commits to (see SessionDelegation). */
export function delegationMessage(p: { chainTag: string; wallet: PublicKey; sessionKey: Uint8Array; expiresAt: number; nonce: string }): Uint8Array {
  if (p.sessionKey.length !== 65 || p.sessionKey[0] !== 4) throw new ChargeError("session key: an uncompressed P-256 key");
  if (!Number.isSafeInteger(p.expiresAt) || p.expiresAt < 0) throw new ChargeError("expiresAt: unix seconds");
  return concat(enc.encode(DELEGATION_DOMAIN), str(p.chainTag), p.wallet.toBytes(), p.sessionKey, i64(p.expiresAt), parseNonce(p.nonce));
}

/** What the session key signs to open the list: domain | u32 len | chain tag | wallet (32) | nonce (32). */
export function listProofMessage(p: { chainTag: string; wallet: PublicKey; nonce: string }): Uint8Array {
  return concat(enc.encode(LIST_PROOF_DOMAIN), str(p.chainTag), p.wallet.toBytes(), parseNonce(p.nonce));
}

/** The 32-byte WebAuthn challenge for an owner write: sha256 of the message. */
export function chargeChallenge(message: Uint8Array): Promise<Uint8Array> {
  return sha256(message);
}
