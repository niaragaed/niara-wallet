// Checks a charge write (lib/charges.ts) against the wallet's own on-chain keys. Shared by the
// server (when a write arrives, and before /c and /api/pay honour a revocation) and the browser
// (Pay, Charges), so a record changed in the store is caught where it is shown:
//  - owner: a WebAuthn assertion over sha256(message) by ONE device key listed in the wallet's
//    on-chain account (whatever the wallet's threshold: a charge moves no funds);
//  - agent: an ed25519 signature over the message by an agent whose on-chain policy for this
//    wallet exists, is not revoked and had not expired at the write's time;
//  - session: a P-256 signature by the owner's session key, plus the passkey's delegation to that
//    key (checked as an owner assertion), with the write's time inside the delegation's 12 hours.
// What this protects against: a leaked or misused store token (Upstash). It cannot protect against
// a compromised Niara server, which also serves this code and the /api/rpc proxy it reads through.
import { ed25519 } from "@noble/curves/ed25519";
import { p256 } from "@noble/curves/nist";
import type { PublicKey, VersionedTransactionResponse } from "@solana/web3.js";
import { decodeAgentPolicy, decodeWallet, DISC } from "./accounts.ts";
import { agentStatusOf } from "./approval-gate.ts";
import { equalBytes, fromBase64Url, fromHex, toBase64Url } from "./bytes.ts";
import {
  CHARGE_SESSION_TTL_SEC,
  ChargeError,
  chargeChallenge,
  chargeMessage,
  delegationMessage,
  parseKey,
  type ChargeCreator,
  type ChargeRecord,
  type ChargeStatus,
  type PasskeyProof,
  type PublicCharge,
  type SessionDelegation,
  type SignedWrite,
  type WriteProof,
} from "./charges.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, agentPda, base64url, sha256 } from "./niara.ts";
import { checkAssertion } from "./webauthn-check.ts";
import { validPayment, type ExpectedPayment } from "./payment-proof.ts";

/** The part of web3.js `Connection` the check needs (tests pass a fake). */
export interface AccountReader {
  getAccountInfo(key: PublicKey, commitment?: "confirmed"): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
}

/** Reads each account once (a list of charges shares the wallet and agent accounts). Failures are not kept. */
export function cachedReader(chain: AccountReader): AccountReader {
  const memo = new Map<string, Promise<{ owner: PublicKey; data: Uint8Array } | null>>();
  return {
    getAccountInfo(key) {
      const k = key.toBase58();
      let p = memo.get(k);
      if (!p) {
        p = chain.getAccountInfo(key, "confirmed");
        memo.set(k, p);
        p.catch(() => memo.delete(k));
      }
      return p;
    },
  };
}

const b64 = (s: unknown, what: string) => {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{1,4096}$/.test(s)) throw new ChargeError(`${what}: malformed`);
  return fromBase64Url(s);
};

function parsePasskey(o: Record<string, unknown>): PasskeyProof {
  if (o.kind !== "passkey") throw new ChargeError("proof: a passkey assertion");
  if (typeof o.passkey !== "string" || !/^0[23][0-9a-f]{64}$/.test(o.passkey)) throw new ChargeError("passkey: malformed");
  b64(o.authenticatorData, "authenticatorData");
  b64(o.clientDataJSON, "clientDataJSON");
  b64(o.signature, "signature");
  return { kind: "passkey", passkey: o.passkey, authenticatorData: o.authenticatorData as string, clientDataJSON: o.clientDataJSON as string, signature: o.signature as string };
}

/** Checks the shape of a session delegation. Throws ChargeError. */
export function parseDelegation(d: unknown): SessionDelegation {
  const o = (d ?? {}) as Record<string, unknown>;
  if (typeof o.sessionKey !== "string" || !/^04[0-9a-f]{128}$/.test(o.sessionKey)) throw new ChargeError("session key: malformed");
  if (typeof o.expiresAt !== "number" || !Number.isSafeInteger(o.expiresAt)) throw new ChargeError("expiresAt: unix seconds");
  if (typeof o.nonce !== "string") throw new ChargeError("nonce: missing");
  b64(o.message, "delegation message");
  return { sessionKey: o.sessionKey, expiresAt: o.expiresAt, nonce: o.nonce, message: o.message as string, proof: parsePasskey((o.proof ?? {}) as Record<string, unknown>) };
}

/** Checks the shape of a proof. Throws ChargeError. */
export function parseProof(p: unknown): WriteProof {
  const o = (p ?? {}) as Record<string, unknown>;
  if (o.kind === "passkey") return parsePasskey(o);
  if (o.kind === "session") {
    if (b64(o.signature, "signature").length !== 64) throw new ChargeError("signature: 64 bytes (r || s)");
    return { kind: "session", delegation: parseDelegation(o.delegation), signature: o.signature as string };
  }
  if (o.kind === "agent") {
    parseKey(o.agent, "agent");
    if (b64(o.signature, "signature").length !== 64) throw new ChargeError("signature: 64 bytes");
    return { kind: "agent", agent: o.agent as string, signature: o.signature as string };
  }
  throw new ChargeError("proof: passkey, session or agent");
}

/** The wallet's device keys, read from its on-chain account. */
export async function deviceKeys(chain: AccountReader, wallet: PublicKey): Promise<Uint8Array[]> {
  const info = await chain.getAccountInfo(wallet, "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.wallet)) throw new ChargeError("not a Niara wallet");
  try {
    return decodeWallet(info.data).passkeys.map((p) => p.pubkey);
  } catch {
    throw new ChargeError("not a Niara wallet");
  }
}

/** A passkey assertion over sha256(message) by `passkey` (hex), a device of `wallet`. Throws ChargeError. */
export async function verifyPasskey(
  chain: AccountReader,
  wallet: PublicKey,
  challengeOf: Uint8Array,
  proof: { passkey: string; authenticatorData: string; clientDataJSON: string; signature: string },
): Promise<void> {
  const pubkey = fromHex(proof.passkey);
  if (!(await deviceKeys(chain, wallet)).some((k) => equalBytes(k, pubkey))) throw new ChargeError("this passkey is not a device of the wallet");
  const problem = await checkAssertion(
    { authenticatorData: b64(proof.authenticatorData, "authenticatorData"), clientDataJSON: b64(proof.clientDataJSON, "clientDataJSON"), signature: b64(proof.signature, "signature") },
    pubkey,
    base64url(await chargeChallenge(challengeOf)),
  );
  if (problem) throw new ChargeError(`passkey approval refused: ${problem}`);
}

/**
 * The passkey's delegation to a session key: the message recomputed from its fields, and the
 * assertion by a device key of the wallet. Returns the device key (hex). Throws ChargeError.
 */
export async function verifyDelegation(chain: AccountReader, wallet: PublicKey, d: SessionDelegation, chainTag: string = DEVNET_CHAIN_TAG): Promise<string> {
  const expected = delegationMessage({ chainTag, wallet, sessionKey: fromHex(d.sessionKey), expiresAt: d.expiresAt, nonce: d.nonce });
  if (d.message !== toBase64Url(expected)) throw new ChargeError("the session delegation does not match what was signed");
  await verifyPasskey(chain, wallet, expected, d.proof);
  return d.proof.passkey;
}

/** True when `at` is inside the delegation's validity: the 12 hours ending at its expiry. */
export function withinDelegation(d: Pick<SessionDelegation, "expiresAt">, at: number): boolean {
  return at <= d.expiresAt && at >= d.expiresAt - CHARGE_SESSION_TTL_SEC;
}

/** An ECDSA P-256 / SHA-256 signature (r || s, as WebCrypto returns it) by an uncompressed key. */
export async function verifySessionSignature(sessionKeyHex: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    return signature.length === 64 && p256.verify(signature, await sha256(message), fromHex(sessionKeyHex), { prehash: false, lowS: false });
  } catch {
    return false;
  }
}

/**
 * Checks `proof` over `message` for `wallet` against the chain. Returns who signed, or throws
 * ChargeError (an RPC failure is rethrown as is: callers fail closed). `allowAgent` is false for
 * actions only the owner may take; an agent must have been active at `activeAt`.
 */
export async function verifyWriteProof(
  chain: AccountReader,
  wallet: PublicKey,
  message: Uint8Array,
  proof: WriteProof,
  opts: { allowAgent: boolean; allowSession: boolean; activeAt: number },
): Promise<ChargeCreator> {
  if (proof.kind === "passkey") {
    await verifyPasskey(chain, wallet, message, proof);
    return { kind: "owner", passkey: proof.passkey };
  }
  if (proof.kind === "session") {
    if (!opts.allowSession) throw new ChargeError("this needs a fresh passkey approval");
    // passkey -> delegation -> this write, with the write's time inside the delegation's validity.
    if (!withinDelegation(proof.delegation, opts.activeAt)) throw new ChargeError("the session key was not valid at this time (the 12-hour session had ended)");
    if (!(await verifySessionSignature(proof.delegation.sessionKey, message, b64(proof.signature, "signature")))) throw new ChargeError("the session key's signature is not valid");
    const passkey = await verifyDelegation(chain, wallet, proof.delegation);
    return { kind: "owner", passkey };
  }
  if (proof.kind !== "agent") throw new ChargeError("proof: unknown kind");
  if (!opts.allowAgent) throw new ChargeError("only the wallet's owner can do this");
  const agent = parseKey(proof.agent, "agent");
  if (!ed25519.verify(b64(proof.signature, "signature"), message, agent.toBytes())) throw new ChargeError("the agent's signature is not valid");
  const info = await chain.getAccountInfo(agentPda(wallet, agent), "confirmed");
  let policy = null;
  try {
    policy = info && info.owner.equals(PROGRAM_ID) ? decodeAgentPolicy(info.data) : null;
  } catch {
    policy = null;
  }
  if (policy && !policy.wallet.equals(wallet)) throw new ChargeError("this agent is not registered on the wallet");
  const status = agentStatusOf(policy, opts.activeAt);
  if (status !== "registered") throw new ChargeError(`this agent is ${status === "unknown" ? "not registered on the wallet" : status}`, `agent-${status}`);
  return { kind: "agent", agent: agent.toBase58() };
}

/**
 * "unsigned": a record written before proofs were stored (v1, no proof to check). It is never
 * payable: anyone holding the store's token could write one, so honouring it would let them
 * downgrade a charge to "unsigned but payable". "none": nothing to check.
 */
export type WriteCheck = "verified" | "unsigned" | "invalid" | "none";

export interface RecordCheck {
  create: "verified" | "unsigned" | "invalid";
  /** Why the creation did not verify. */
  problem: string | null;
  /** The same, as a code a screen can act on: "agent-revoked", "agent-expired", "agent-unknown", or null. */
  problemCode: string | null;
  revocation: WriteCheck;
  deletion: WriteCheck;
}

async function checkWrite(
  chain: AccountReader,
  wallet: PublicKey,
  w: SignedWrite,
  expected: Uint8Array,
  at: number,
  opts: { allowAgent: boolean; allowSession: boolean },
): Promise<ChargeCreator> {
  if (typeof w !== "object" || w === null) throw new ChargeError("no proof");
  if (w.at !== at) throw new ChargeError("the record's time is not the signed time");
  if (w.message !== toBase64Url(expected)) throw new ChargeError("the record does not match what was signed");
  return verifyWriteProof(chain, wallet, expected, parseProof(w.proof), { ...opts, activeAt: at });
}

const sameCreator = (a: ChargeCreator, b: ChargeCreator) =>
  a.kind === b.kind && (a.kind === "owner" ? a.passkey === (b as { passkey: string }).passkey : a.agent === (b as { agent: string }).agent);

/** Only a ChargeError means "does not verify"; anything else (RPC) is rethrown. */
async function verdict(fn: () => Promise<unknown>): Promise<{ message: string; code: string | null } | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    if (e instanceof ChargeError) return { message: e.message, code: e.code };
    throw e;
  }
}

/**
 * Recomputes every signed message of a record from the fields it shows (recipient = the signing
 * wallet, amount, mint, decimals, reference, label, message, time) and checks each proof against
 * the chain. Throws only when the chain cannot be read (fail closed).
 */
export async function checkRecord(chain: AccountReader, r: ChargeRecord | PublicCharge, chainTag: string = DEVNET_CHAIN_TAG): Promise<RecordCheck> {
  const unsigned = r.v === 1 && !r.created;
  let wallet: PublicKey;
  try {
    wallet = parseKey(r.wallet, "wallet");
  } catch {
    return { create: "invalid", problem: "wallet: not an address", problemCode: null, revocation: "none", deletion: "none" };
  }

  let create: RecordCheck["create"] = "unsigned";
  let problem: { message: string; code: string | null } | null = null;
  if (!unsigned) {
    problem = await verdict(async () => {
      if (!r.created) throw new ChargeError("no proof");
      // A re-signed record: the signed message holds the original createdAt AND the re-signing time.
      const resigned = r.resignedAt ?? null;
      if (resigned !== null && (typeof resigned !== "number" || resigned < r.createdAt)) throw new ChargeError("the re-signing time is before the creation");
      const expected =
        resigned === null
          ? chargeMessage({ chainTag, wallet, action: "create", fields: r, nonce: r.created.nonce, at: r.created.at })
          : chargeMessage({ chainTag, wallet, action: "reissue", fields: r, createdAt: r.createdAt, nonce: r.created.nonce, at: r.created.at });
      const by = await checkWrite(chain, wallet, r.created, expected, resigned ?? r.createdAt, { allowAgent: resigned === null, allowSession: true });
      if ("createdBy" in r && !sameCreator(by, r.createdBy)) throw new ChargeError("the record names another signer");
    });
    create = problem ? "invalid" : "verified";
  }

  const owner = async (action: "revoke" | "delete", at: number | null, w: SignedWrite | null | undefined): Promise<WriteCheck> => {
    if (at === null) return "none";
    if (unsigned) return "unsigned";
    const bad = await verdict(async () => {
      if (!w) throw new ChargeError("no proof");
      const expected = chargeMessage({ chainTag, wallet, action, reference: r.reference, nonce: w.nonce, at: w.at });
      await checkWrite(chain, wallet, w, expected, at, { allowAgent: false, allowSession: false });
    });
    return bad ? "invalid" : "verified";
  };
  const revocation = await owner("revoke", r.revokedAt, r.revocation);
  const deletion = "deletedAt" in r ? await owner("delete", r.deletedAt, r.deletion) : "none";
  return { create, problem: problem?.message ?? null, problemCode: problem?.code ?? null, revocation, deletion };
}

/**
 * Why a registered charge must not be paid, from its record alone: "invalid" (the creation does
 * not verify) or "unsigned" (no proof at all: "This charge must be created again"). null: the
 * creation verifies. Every reader uses it: /c, Pay, /api/pay, the Charges screen and check_payment.
 */
export function recordBlock(c: Pick<RecordCheck, "create">): "invalid" | "unsigned" | null {
  return c.create === "verified" ? null : c.create;
}

/** The status a reader may act on: a revocation whose proof does not verify is ignored. */
export function verifiedStatus(status: ChargeStatus, c: RecordCheck): ChargeStatus {
  if (c.revocation !== "invalid") return status;
  return status === "revoked" ? "open" : status === "paid-after-revocation" ? "paid" : status;
}

/** The part of web3.js `Connection` the cached-Paid check needs (tests pass a fake). */
export interface TransactionReader {
  getTransaction(signature: string, options: { maxSupportedTransactionVersion: 0; commitment: "confirmed" }): Promise<VersionedTransactionResponse | null>;
}

/**
 * Checks a cached final state (Paid, Paid after revocation) against the transaction it names,
 * with the shared paid rule (payment-proof.ts, validPayment): successful, lists the reference,
 * credits exactly the charge's amount of its mint to the charging wallet, and lands after the
 * owner's revocation exactly when the state says so. The cache is written by the server and kept
 * in the store unsigned, so it is only shown as Paid once this passes.
 *   "verified"   the transaction proves the cached state;
 *   "unverified" no signature, no such transaction, or it does not prove the state ("Paid (not verified)").
 * `tokenProgram` is the mint's program (null for SOL). Throws when the chain cannot be read.
 */
export async function verifyCachedFinal(source: TransactionReader, r: Pick<ChargeRecord, "reference" | "wallet" | "amount" | "mint" | "revokedAt" | "final">, tokenProgram: PublicKey | null): Promise<"verified" | "unverified"> {
  const f = r.final;
  if (!f || typeof f.signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(f.signature)) return "unverified";
  if (r.mint !== null && !tokenProgram) throw new Error("the token program of the mint is required");
  let expected: ExpectedPayment;
  try {
    expected = {
      reference: parseKey(r.reference, "reference"),
      recipient: parseKey(r.wallet, "wallet"),
      asset: r.mint === null ? { kind: "sol" } : { kind: "token", mint: parseKey(r.mint, "mint"), tokenProgram: tokenProgram! },
      amount: BigInt(r.amount),
    };
  } catch {
    return "unverified";
  }
  const tx = await source.getTransaction(f.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  if (!tx) return "unverified";
  const paid = validPayment(tx, expected);
  if (!paid) return "unverified";
  const after = r.revokedAt !== null && paid.blockTime !== null && paid.blockTime > r.revokedAt;
  return (after ? "paid-after-revocation" : "paid") === f.state ? "verified" : "unverified";
}
