// On-chain charges (docs/program-v2-spec.md §15.6): what the chain says about a charge.
//
// A charge is the program account ["charge", wallet, reference]. It exists while the charge is
// Open; pay_charge (or the owner's PayCharge, or an agent's agent_pay_charge) and every revoke
// close it in the same instruction. So:
//   account exists                -> Open (amount, mint, label hash on the account);
//   account closed                -> the newest ChargePaid or ChargeRevoked event of that charge,
//                                    found through the reference (a read-only account of every
//                                    create, pay and revoke, so getSignaturesForAddress finds it);
//   neither                       -> "none": never created on-chain (an old Upstash-only charge, or
//                                    a reference that is not a charge).
// Nothing here trusts the app's store: the label and message it keeps are checked against the
// label hash the creator committed to on-chain.
import { PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { DISC } from "./accounts.ts";
import { programEvents } from "./activity.ts";
import { concat, equalBytes } from "./bytes.ts";
import { PROGRAM_ID, chargePda, decodeChargeAccount, sha256, type ChargeAccount } from "./niara.ts";

export const LABEL_DOMAIN = "niara-wallet:charge-label:v1";
/** Newest reference signatures looked at for the closing event. */
export const CHARGE_LOOKUP_LIMIT = 20;

const enc = new TextEncoder();
const lenPrefixed = (s: string) => {
  const b = enc.encode(s);
  const n = new Uint8Array(4);
  new DataView(n.buffer).setUint32(0, b.length, true);
  return concat(n, b);
};

/** sha256("niara-wallet:charge-label:v1" | u32 LE len | label | u32 LE len | message): the charge's `label_hash`. */
export function labelHash(label: string, message: string): Promise<Uint8Array> {
  return sha256(concat(enc.encode(LABEL_DOMAIN), lenPrefixed(label), lenPrefixed(message)));
}

/** True when `label` and `message` are exactly what the creator committed to on-chain. */
export async function labelMatches(hash: Uint8Array, label: string, message: string): Promise<boolean> {
  return equalBytes(hash, await labelHash(label, message));
}

/** The part of web3.js `Connection` the reader needs (tests pass a fake). */
export interface ChargeSource {
  getAccountInfo(key: PublicKey, commitment?: "confirmed"): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
  getSignaturesForAddress(address: PublicKey, options: { limit: number }, commitment: "confirmed"): Promise<readonly { signature: string; err: unknown; blockTime?: number | null }[]>;
  getTransaction(signature: string, options: { maxSupportedTransactionVersion: 0; commitment: "confirmed" }): Promise<VersionedTransactionResponse | null>;
}

/** The open charge account, or null when there is none (closed or never created). Throws when the RPC fails. */
export async function readCharge(chain: Pick<ChargeSource, "getAccountInfo">, wallet: PublicKey, reference: PublicKey): Promise<ChargeAccount | null> {
  const info = await chain.getAccountInfo(chargePda(wallet, reference), "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID) || info.data.length < 8 || !equalBytes(info.data.subarray(0, 8), DISC.charge)) return null;
  const c = decodeChargeAccount(info.data);
  // Defense in depth: the account at the PDA can only be this charge.
  if (!c.wallet.equals(wallet) || !c.reference.equals(reference)) return null;
  return c;
}

export interface ChargeFacts {
  wallet: PublicKey;
  reference: PublicKey;
  mint: PublicKey;
  amount: bigint;
  labelHash: Uint8Array;
}

export type ChargeState =
  | ({ state: "open"; createdAt: number; creatorKind: number; creator: PublicKey; rentPayer: PublicKey } & ChargeFacts)
  | ({ state: "paid"; signature: string; at: number; payer: PublicKey; path: number } & ChargeFacts)
  | ({ state: "revoked"; signature: string; at: number; byKind: number; by: PublicKey } & ChargeFacts)
  /** No charge account and no closing event: never created on-chain (or its history is out of reach). */
  | { state: "none"; wallet: PublicKey; reference: PublicKey };

/** The ChargePaid / ChargeRevoked events of `charge` in one transaction. */
export function closingEvents(tx: VersionedTransactionResponse, charge: PublicKey) {
  if (tx.meta?.err) return [];
  return programEvents(tx).filter(
    (e): e is Extract<ReturnType<typeof programEvents>[number], { name: "ChargePaid" | "ChargeRevoked" }> =>
      (e.name === "ChargePaid" || e.name === "ChargeRevoked") && e.charge.equals(charge),
  );
}

/**
 * The charge's state from the chain. Fails closed: an RPC failure throws, and a listed transaction
 * that cannot be read yet throws too (never decide on partial data).
 */
export async function chargeState(chain: ChargeSource, wallet: PublicKey, reference: PublicKey): Promise<ChargeState> {
  const open = await readCharge(chain, wallet, reference);
  if (open) {
    return {
      state: "open",
      wallet,
      reference,
      mint: open.mint,
      amount: open.amount,
      labelHash: open.labelHash,
      createdAt: open.createdAt,
      creatorKind: open.creatorKind,
      creator: open.creator,
      rentPayer: open.rentPayer,
    };
  }
  const charge = chargePda(wallet, reference);
  const sigs = await chain.getSignaturesForAddress(reference, { limit: CHARGE_LOOKUP_LIMIT }, "confirmed");
  for (const s of sigs) {
    if (s.err !== null && s.err !== undefined) continue;
    const tx = await chain.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx) throw new Error(`transaction ${s.signature} is not available yet`);
    const ev = closingEvents(tx, charge).at(-1);
    if (!ev) continue;
    const facts = { wallet, reference, mint: ev.mint, amount: ev.amount, labelHash: ev.labelHash };
    if (ev.name === "ChargePaid") return { state: "paid", ...facts, signature: s.signature, at: ev.paidAt, payer: ev.payer, path: ev.path };
    return { state: "revoked", ...facts, signature: s.signature, at: ev.revokedAt, byKind: ev.byKind, by: ev.by };
  }
  return { state: "none", wallet, reference };
}

/** `ChargeCreated.creator_kind` / `ChargeRevoked.by_kind` of an agent (state.rs `charge_by::AGENT`). */
export const CHARGE_BY_AGENT = 1;

/** One step of a charge's life, as the chain recorded it (`at`: chain clock, unix seconds). */
export type ChargeStep =
  | { step: "created"; at: number; byAgent: boolean; by: PublicKey; signature: string }
  | { step: "paid"; at: number; byAgent: boolean; payer: PublicKey; signature: string }
  | { step: "cancelled"; at: number; byAgent: boolean; by: PublicKey; signature: string };

/** Steps of `state` that need no read: an open charge was created (its account says by whom and when); a closed one is paid or cancelled. */
export function stepsOfState(s: ChargeState): ChargeStep[] {
  if (s.state === "open") return [{ step: "created", at: s.createdAt, byAgent: s.creatorKind === CHARGE_BY_AGENT, by: s.creator, signature: "" }];
  if (s.state === "paid") return [{ step: "paid", at: s.at, byAgent: s.path === 2, payer: s.payer, signature: s.signature }];
  if (s.state === "revoked") return [{ step: "cancelled", at: s.at, byAgent: s.byKind === CHARGE_BY_AGENT, by: s.by, signature: s.signature }];
  return [];
}

/** The steps one transaction recorded for `charge` (created, paid, cancelled), in event order. */
export function stepsOf(tx: VersionedTransactionResponse, charge: PublicKey, signature: string): ChargeStep[] {
  if (tx.meta?.err) return [];
  const out: ChargeStep[] = [];
  for (const e of programEvents(tx)) {
    if (!("charge" in e) || !e.charge.equals(charge)) continue;
    if (e.name === "ChargeCreated") out.push({ step: "created", at: e.createdAt, byAgent: e.creatorKind === CHARGE_BY_AGENT, by: e.creator, signature });
    else if (e.name === "ChargePaid") out.push({ step: "paid", at: e.paidAt, byAgent: e.path === 2, payer: e.payer, signature });
    else if (e.name === "ChargeRevoked") out.push({ step: "cancelled", at: e.revokedAt, byAgent: e.byKind === CHARGE_BY_AGENT, by: e.by, signature });
  }
  return out;
}

/**
 * Everything the chain recorded about a charge, oldest first: created (by the owner, an agent or a
 * charges session), then paid or cancelled. Read through the reference's own signatures (every create,
 * pay and revoke lists it). Charges closed long ago may have lost their creation from the newest
 * CHARGE_LOOKUP_LIMIT signatures; the closing step is always found. An RPC failure throws.
 */
export async function chargeHistory(chain: ChargeSource, wallet: PublicKey, reference: PublicKey): Promise<ChargeStep[]> {
  const charge = chargePda(wallet, reference);
  const sigs = await chain.getSignaturesForAddress(reference, { limit: CHARGE_LOOKUP_LIMIT }, "confirmed");
  const steps: ChargeStep[] = [];
  for (const s of sigs) {
    if (s.err !== null && s.err !== undefined) continue;
    const tx = await chain.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx) throw new Error(`transaction ${s.signature} is not available yet`);
    steps.push(...stepsOf(tx, charge, s.signature));
  }
  const order = { created: 0, paid: 1, cancelled: 1 } as const;
  return steps.sort((a, b) => a.at - b.at || order[a.step] - order[b.step]);
}

/** JSON-friendly form of a ChargeState (API responses, the MCP tool). */
export interface ChargeStateJson {
  state: ChargeState["state"];
  wallet: string;
  reference: string;
  mint: string | null;
  amount: string | null;
  labelHash: string | null;
  signature: string | null;
  /** Open: created at; paid: paid at; revoked: revoked at (chain clock, unix seconds). */
  at: number | null;
  payer: string | null;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function stateJson(s: ChargeState): ChargeStateJson {
  const base = { state: s.state, wallet: s.wallet.toBase58(), reference: s.reference.toBase58() };
  if (s.state === "none") return { ...base, mint: null, amount: null, labelHash: null, signature: null, at: null, payer: null };
  const facts = { mint: s.mint.toBase58(), amount: s.amount.toString(), labelHash: hex(s.labelHash) };
  if (s.state === "open") return { ...base, ...facts, signature: null, at: s.createdAt, payer: null };
  if (s.state === "paid") return { ...base, ...facts, signature: s.signature, at: s.at, payer: s.payer.toBase58() };
  return { ...base, ...facts, signature: s.signature, at: s.at, payer: null };
}
