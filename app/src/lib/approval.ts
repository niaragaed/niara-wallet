// Approval links: how an agent asks the owner for something its policy does not
// allow (for example a payment over its per-payment max).
//
//   /approve#a=<base64url(JSON proposal)>   (fragment: never sent to a server;
//   links issued before as /approve?a=... are still read)
//
// The proposal is signed by the agent's own ed25519 key, so the page can show
// which agent asked. The signature covers
//   "niara-wallet:approval:v1" | wallet | agent | u32 len | borsh(action) | i64 expiresAt | u32 len | note
// The owner then signs the exact same action with the passkey (the program's
// owner path); the agent's signature only proves who asked, never authorizes.
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url, toBase64Url } from "./bytes.ts";
import { encodeAction, type WalletAction } from "./niara.ts";

export const APPROVAL_DOMAIN = "niara-wallet:approval:v1";
export const MAX_NOTE_LEN = 140;

/** Actions an agent may ask for. Passkey changes, approvals and alias changes are never offered. */
export type ApprovableAction = Extract<WalletAction, { kind: "transferToken" | "transferSol" | "updateAgentLimits" }>;

type ActionJson =
  | { kind: "transferToken"; mint: string; recipient: string; amount: string; decimals: number; reference?: string }
  | { kind: "transferSol"; recipient: string; lamports: string; reference?: string }
  | {
      kind: "updateAgentLimits";
      agent: string;
      limits: { mints: { mint: string; maxPerPayment: string; dailyCap: string }[]; recipients: string[]; expiresAt: string };
    };

interface ProposalJson {
  v: 1;
  wallet: string;
  agent: string;
  action: ActionJson;
  expiresAt: string;
  note?: string;
  sig: string;
}

export interface Proposal {
  wallet: PublicKey;
  agent: PublicKey;
  action: ApprovableAction;
  /** Unix seconds after which the link is refused. */
  expiresAt: bigint;
  note: string;
}

export class ApprovalError extends Error {}

const key = (s: unknown, what: string): PublicKey => {
  if (typeof s !== "string") throw new ApprovalError(`${what}: missing`);
  try {
    const k = new PublicKey(s);
    if (k.toBase58() !== s) throw new Error();
    return k;
  } catch {
    throw new ApprovalError(`${what}: not an address`);
  }
};
const uint = (s: unknown, what: string): bigint => {
  if (typeof s !== "string" || !/^\d{1,20}$/.test(s)) throw new ApprovalError(`${what}: not an integer`);
  const v = BigInt(s);
  if (v >= 1n << 64n) throw new ApprovalError(`${what}: out of range`);
  return v;
};

function actionFromJson(a: ActionJson): ApprovableAction {
  switch (a?.kind) {
    case "transferToken": {
      if (!Number.isInteger(a.decimals) || a.decimals < 0 || a.decimals > 18) throw new ApprovalError("decimals");
      return {
        kind: "transferToken",
        mint: key(a.mint, "mint"),
        recipient: key(a.recipient, "recipient"),
        amount: uint(a.amount, "amount"),
        decimals: a.decimals,
        reference: a.reference ? key(a.reference, "reference") : null,
      };
    }
    case "transferSol":
      return {
        kind: "transferSol",
        recipient: key(a.recipient, "recipient"),
        lamports: uint(a.lamports, "lamports"),
        reference: a.reference ? key(a.reference, "reference") : null,
      };
    case "updateAgentLimits":
      return {
        kind: "updateAgentLimits",
        agent: key(a.agent, "agent"),
        limits: {
          mints: (a.limits?.mints ?? []).map((m) => ({
            mint: key(m.mint, "mint"),
            maxPerPayment: uint(m.maxPerPayment, "maxPerPayment"),
            dailyCap: uint(m.dailyCap, "dailyCap"),
          })),
          recipients: (a.limits?.recipients ?? []).map((r) => key(r, "recipient")),
          expiresAt: uint(a.limits?.expiresAt, "expiresAt"),
        },
      };
    default:
      throw new ApprovalError("this action cannot be requested by an agent");
  }
}

function actionToJson(a: ApprovableAction): ActionJson {
  switch (a.kind) {
    case "transferToken":
      return {
        kind: a.kind,
        mint: a.mint.toBase58(),
        recipient: a.recipient.toBase58(),
        amount: a.amount.toString(),
        decimals: a.decimals,
        ...(a.reference ? { reference: a.reference.toBase58() } : {}),
      };
    case "transferSol":
      return {
        kind: a.kind,
        recipient: a.recipient.toBase58(),
        lamports: a.lamports.toString(),
        ...(a.reference ? { reference: a.reference.toBase58() } : {}),
      };
    case "updateAgentLimits":
      return {
        kind: a.kind,
        agent: a.agent.toBase58(),
        limits: {
          mints: a.limits.mints.map((m) => ({
            mint: m.mint.toBase58(),
            maxPerPayment: m.maxPerPayment.toString(),
            dailyCap: m.dailyCap.toString(),
          })),
          recipients: a.limits.recipients.map((r) => r.toBase58()),
          expiresAt: a.limits.expiresAt.toString(),
        },
      };
  }
}

/** The bytes the agent signs. */
export function proposalMessage(p: Proposal): Uint8Array {
  const enc = new TextEncoder();
  const action = encodeAction(p.action);
  const note = enc.encode(p.note);
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  const i64 = new Uint8Array(8);
  new DataView(i64.buffer).setBigInt64(0, p.expiresAt, true);
  return concat(enc.encode(APPROVAL_DOMAIN), p.wallet.toBytes(), p.agent.toBytes(), u32(action.length), action, i64, u32(note.length), note);
}

function checkShape(p: Proposal): void {
  if (p.note.length > MAX_NOTE_LEN) throw new ApprovalError(`note: at most ${MAX_NOTE_LEN} characters`);
  if (p.action.kind === "updateAgentLimits" && !p.action.agent.equals(p.agent)) {
    throw new ApprovalError("an agent can only ask to change its own limits");
  }
}

/**
 * Builds the `a` parameter. `agentSecretKey` is the agent's 64-byte Solana
 * secret key (seed || public key); it never leaves the agent's machine.
 */
export function encodeProposal(p: Proposal, agentSecretKey: Uint8Array): string {
  if (agentSecretKey.length !== 64) throw new ApprovalError("agent secret key must be 64 bytes");
  if (!new PublicKey(agentSecretKey.subarray(32)).equals(p.agent)) throw new ApprovalError("secret key does not match agent");
  checkShape(p);
  const sig = ed25519.sign(proposalMessage(p), agentSecretKey.subarray(0, 32));
  const json: ProposalJson = {
    v: 1,
    wallet: p.wallet.toBase58(),
    agent: p.agent.toBase58(),
    action: actionToJson(p.action),
    expiresAt: p.expiresAt.toString(),
    ...(p.note ? { note: p.note } : {}),
    sig: toBase64Url(sig),
  };
  return toBase64Url(new TextEncoder().encode(JSON.stringify(json)));
}

/** Parses and verifies the agent's signature and the expiry. Throws ApprovalError. */
export function decodeProposal(a: string, nowSec: number): Proposal {
  if (a.length > 4096) throw new ApprovalError("link is too long");
  let json: ProposalJson;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(a)));
  } catch {
    throw new ApprovalError("link is malformed");
  }
  if (json?.v !== 1) throw new ApprovalError("unsupported link version");
  const p: Proposal = {
    wallet: key(json.wallet, "wallet"),
    agent: key(json.agent, "agent"),
    action: actionFromJson(json.action),
    expiresAt: uint(json.expiresAt, "expiresAt"),
    note: typeof json.note === "string" ? json.note : "",
  };
  checkShape(p);
  let sig: Uint8Array;
  try {
    sig = fromBase64Url(json.sig);
  } catch {
    throw new ApprovalError("signature is malformed");
  }
  if (sig.length !== 64 || !ed25519.verify(sig, proposalMessage(p), p.agent.toBytes())) {
    throw new ApprovalError("the agent's signature is not valid");
  }
  if (p.expiresAt < BigInt(nowSec)) throw new ApprovalError("this request has expired");
  return p;
}
