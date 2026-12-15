// Multi-device approval links. When an owner action needs more passkeys than
// the device at hand, that device signs and hands over a link
//
//   /cosign#<base64url(JSON request)>
//
// The request travels in the URL fragment only, so it never reaches a server
// log. It carries the exact signed payload inputs (wallet, borsh action,
// nonce, expiry) and the assertions collected so far. The next device decodes
// it, shows the action, re-checks every assertion locally, adds its own and,
// once enough devices approved, submits them all in one transaction. The
// program checks everything again: a link can never authorize anything by
// itself.
import { PublicKey } from "@solana/web3.js";
import { CONFIGURED_ORIGINS } from "./config.ts";
import { checkAssertion } from "./webauthn-check.ts";
import { Reader, equalBytes, fromBase64Url, fromHex, hex, toBase64Url } from "./bytes.ts";
import {
  base64url,
  encodeAction,
  executePayloadHash,
  MAX_ASSERTIONS,
  PROGRAM_ID,
  type ActionAccounts,
  type RawAssertion,
  type WalletAction,
} from "./niara.ts";

export const COSIGN_VERSION = 1;
/** How long a multi-device request stays valid (the program checks it). */
export const COSIGN_TTL_SEC = 30 * 60;
export const MAX_COSIGN_LINK = 6000;

export interface CosignApproval {
  /** 33-byte compressed passkey public key. */
  pubkey: Uint8Array;
  assertion: RawAssertion;
}

export interface CosignRequest {
  wallet: PublicKey;
  action: WalletAction;
  nonce: bigint;
  expiresAt: bigint;
  accounts: ActionAccounts;
  approvals: CosignApproval[];
  /** Free text from the device that started it (shown as untrusted). */
  note: string;
  /**
   * The agent that proposed the action (an approval link, W7j): part of the challenge every device
   * signs, sent as `execute_proposal`, so the chain records which agent asked. Absent: the owner's own.
   */
  origin?: PublicKey | null;
}

export class CosignError extends Error {}

// ------------------------------------------------------------------ borsh action decoder

const pk = (r: Reader) => new PublicKey(Uint8Array.from(r.bytes(32)));
const optPk = (r: Reader) => (r.u8() === 1 ? pk(r) : null);

/** Inverse of encodeAction (programs/niara_wallet/src/actions.rs order). Throws on trailing bytes. */
export function decodeAction(bytes: Uint8Array): WalletAction {
  const r = new Reader(bytes);
  const a = readAction(r);
  // Approval links carry only the actions /cosign knows how to show (as before readAction existed).
  if (LINK_ONLY_NOT.has(a.kind)) throw new CosignError("unknown action");
  if (r.remaining !== 0) throw new CosignError("unexpected bytes after the action");
  return a;
}

const LINK_ONLY_NOT = new Set<WalletAction["kind"]>(["createCharge", "revokeCharge", "payCharge", "openChargeSession"]);

/** Reads one borsh WalletAction at the reader's position (an execute instruction carries more after it). */
export function readAction(r: Reader): WalletAction {
  const limits = () => ({
    mints: r.vec((r) => ({ mint: pk(r), maxPerPayment: r.u64(), dailyCap: r.u64() })),
    recipients: r.vec(pk),
    expiresAt: r.i64(),
  });
  let a: WalletAction;
  switch (r.u8()) {
    case 0:
      a = { kind: "transferSol", recipient: pk(r), lamports: r.u64(), reference: optPk(r) };
      break;
    case 1:
      a = { kind: "transferToken", mint: pk(r), recipient: pk(r), amount: r.u64(), decimals: r.u8(), reference: optPk(r) };
      break;
    case 2:
      a = { kind: "approve", tokenAccount: pk(r), delegate: pk(r), amount: r.u64(), decimals: r.u8() };
      break;
    case 3:
      a = { kind: "revoke", tokenAccount: pk(r) };
      break;
    case 4:
      a = { kind: "addPasskey", passkey: { pubkey: Uint8Array.from(r.bytes(33)), credentialIdHash: Uint8Array.from(r.bytes(32)) } };
      break;
    case 5:
      a = { kind: "removePasskey", pubkey: Uint8Array.from(r.bytes(33)) };
      break;
    case 6:
      a = { kind: "addAgent", agent: pk(r), limits: limits() };
      break;
    case 7:
      a = { kind: "updateAgentLimits", agent: pk(r), limits: limits() };
      break;
    case 8:
      a = { kind: "revokeAgent", agent: pk(r) };
      break;
    case 9:
      a = { kind: "registerAlias", handle: r.string() };
      break;
    case 10:
      a = { kind: "releaseAlias", handle: r.string() };
      break;
    case 11: {
      const threshold = r.u8();
      const solDailyAllowance = r.u64();
      a = { kind: "setPolicy", threshold, solDailyAllowance, allowances: r.vec((r) => ({ mint: pk(r), amount: r.u64() })) };
      break;
    }
    case 12:
      a = { kind: "createCharge", reference: pk(r), mint: pk(r), amount: r.u64(), labelHash: Uint8Array.from(r.bytes(32)) };
      break;
    case 13:
      a = { kind: "revokeCharge", reference: pk(r) };
      break;
    case 14:
      a = { kind: "payCharge", recipient: pk(r), reference: pk(r), mint: pk(r), amount: r.u64() };
      break;
    case 15:
      a = { kind: "openChargeSession", sessionKey: Uint8Array.from(r.bytes(33)), expiresAt: r.i64() };
      break;
    case 16:
      a = { kind: "approveDelegation", tokenAccount: pk(r), delegate: pk(r), amount: r.u64(), decimals: r.u8(), expiresAt: r.i64() };
      break;
    default:
      throw new CosignError("unknown action");
  }
  return a;
}

// ------------------------------------------------------------------ link encoding

interface ApprovalJson {
  k: string; // pubkey hex
  d: string; // authenticatorData
  c: string; // clientDataJSON
  g: string; // DER signature
}

interface RequestJson {
  v: number;
  w: string;
  a: string; // borsh action
  n: string;
  e: string;
  acc?: Partial<Record<keyof ActionAccounts, string>>;
  s: ApprovalJson[];
  m?: string;
  /** The proposing agent (CosignRequest.origin). */
  o?: string;
}

const ACCOUNT_KEYS: (keyof ActionAccounts)[] = ["source", "destination", "tokenProgram", "mint", "rentPayer"];

function address(s: unknown, what: string): PublicKey {
  if (typeof s !== "string") throw new CosignError(`${what}: missing`);
  let k: PublicKey;
  try {
    k = new PublicKey(s);
  } catch {
    throw new CosignError(`${what}: not an address`);
  }
  if (k.toBase58() !== s) throw new CosignError(`${what}: not an address`);
  return k;
}

function uint(s: unknown, what: string): bigint {
  if (typeof s !== "string" || !/^\d{1,19}$/.test(s)) throw new CosignError(`${what}: not an integer`);
  return BigInt(s);
}

export function encodeCosign(req: CosignRequest): string {
  const acc: RequestJson["acc"] = {};
  for (const k of ACCOUNT_KEYS) if (req.accounts[k]) acc[k] = req.accounts[k]!.toBase58();
  const json: RequestJson = {
    v: COSIGN_VERSION,
    w: req.wallet.toBase58(),
    a: toBase64Url(encodeAction(req.action)),
    n: req.nonce.toString(),
    e: req.expiresAt.toString(),
    ...(Object.keys(acc).length ? { acc } : {}),
    s: req.approvals.map((x) => ({
      k: hex(x.pubkey),
      d: toBase64Url(x.assertion.authenticatorData),
      c: toBase64Url(x.assertion.clientDataJSON),
      g: toBase64Url(x.assertion.signature),
    })),
    ...(req.note ? { m: req.note.slice(0, 140) } : {}),
    ...(req.origin ? { o: req.origin.toBase58() } : {}),
  };
  return toBase64Url(new TextEncoder().encode(JSON.stringify(json)));
}

/** Parses the fragment (with or without "#"). Shape only: call verifyCosign before trusting it. */
export function decodeCosign(fragment: string): CosignRequest {
  const raw = fragment.replace(/^#/, "");
  if (!raw) throw new CosignError("this link is empty");
  if (raw.length > MAX_COSIGN_LINK) throw new CosignError("this link is too long");
  let json: RequestJson;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(raw)));
  } catch {
    throw new CosignError("this link is malformed");
  }
  if (json?.v !== COSIGN_VERSION) throw new CosignError("unsupported link version");
  let actionBytes: Uint8Array;
  try {
    actionBytes = fromBase64Url(String(json.a));
  } catch {
    throw new CosignError("this link is malformed");
  }
  const action = decodeAction(actionBytes);
  if (!equalBytes(encodeAction(action), actionBytes)) throw new CosignError("the action is not canonical");
  const accounts: ActionAccounts = {};
  for (const k of ACCOUNT_KEYS) {
    const v = json.acc?.[k];
    if (v !== undefined) accounts[k] = address(v, k);
  }
  if (!Array.isArray(json.s) || json.s.length > MAX_ASSERTIONS) throw new CosignError("too many approvals");
  const approvals = json.s.map((x) => {
    try {
      return {
        pubkey: fromHex(String(x.k)),
        assertion: {
          authenticatorData: fromBase64Url(String(x.d)),
          clientDataJSON: fromBase64Url(String(x.c)),
          signature: fromBase64Url(String(x.g)),
        },
      };
    } catch {
      throw new CosignError("an approval is malformed");
    }
  });
  return {
    wallet: address(json.w, "wallet"),
    action,
    nonce: uint(json.n, "nonce"),
    expiresAt: uint(json.e, "expiry"),
    accounts,
    approvals,
    note: typeof json.m === "string" ? json.m.slice(0, 140) : "",
    origin: json.o === undefined ? null : address(json.o, "agent"),
  };
}

export function cosignUrl(origin: string, req: CosignRequest): string {
  return `${origin}/cosign#${encodeCosign(req)}`;
}

// ------------------------------------------------------------------ local checks

export interface WalletView {
  passkeys: { pubkey: Uint8Array }[];
  nonce: bigint;
}

/**
 * Everything the next device can check before adding its signature: the
 * request is for this wallet's current nonce and not expired, and every
 * approval is a valid, user-verified assertion by a distinct passkey of the
 * wallet over this exact request, from an accepted origin. Throws CosignError.
 */
export async function verifyCosign(
  req: CosignRequest,
  wallet: WalletView,
  opts: { chainTag: string; nowSec: number; origins?: readonly string[] },
): Promise<void> {
  if (req.expiresAt < BigInt(opts.nowSec)) throw new CosignError("this request has expired");
  if (req.nonce !== wallet.nonce) {
    throw new CosignError("the wallet has changed since this request was made (another action ran); start again");
  }
  const challenge = base64url(await executePayloadHash(opts.chainTag, req.wallet, req.action, req.nonce, req.expiresAt, PROGRAM_ID, req.origin ?? null));
  const origins = opts.origins ?? CONFIGURED_ORIGINS;
  const seen: Uint8Array[] = [];
  for (const [i, a] of req.approvals.entries()) {
    const n = i + 1;
    if (!wallet.passkeys.some((p) => equalBytes(p.pubkey, a.pubkey))) throw new CosignError(`approval ${n} is not from a passkey of this wallet`);
    if (seen.some((s) => equalBytes(s, a.pubkey))) throw new CosignError(`approval ${n} repeats a device`);
    seen.push(a.pubkey);
    const problem = await checkAssertion(a.assertion, a.pubkey, challenge, origins);
    if (problem === "malformed") throw new CosignError(`approval ${n} is malformed`);
    if (problem === "other-request") throw new CosignError(`approval ${n} was made for another request`);
    if (problem === "other-site") throw new CosignError(`approval ${n} comes from another site`);
    if (problem === "not-verified") throw new CosignError(`approval ${n} was not confirmed by the user`);
    if (problem === "bad-signature") throw new CosignError(`approval ${n} has an invalid signature`);
  }
}

// ------------------------------------------------------------------ sharing

/** Official WhatsApp share link: opens WhatsApp with `text` ready to send. */
export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
