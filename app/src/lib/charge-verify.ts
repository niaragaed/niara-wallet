// Checks an owner-signed record of the app's store (contacts, agent names: lib/contacts.ts,
// lib/agent-names.ts) against the wallet's own on-chain keys. Charges no longer need this: they
// live on-chain (lib/charge-chain.ts).
//  - owner: a WebAuthn assertion over sha256(message) by ONE device key of the wallet AT THE
//    RECORD'S TIME: on the wallet now, or listed in its on-chain device history (spec §7) as added
//    before that time and removed after it. A record claiming a time at or after its device's
//    removal is refused. The time is the signer's own claim: the history keeps honest records
//    verifiable after a removal, it cannot stop a removed device from back-dating a new record
//    (spec §7, H2);
//  - agent: an ed25519 signature over the message by an agent whose on-chain policy for this
//    wallet exists, is not revoked and had not expired at the write's time;
//  - session: a P-256 signature by the owner's session key, plus the passkey's delegation to that
//    key (checked as an owner assertion), with the write's time inside the delegation's 12 hours.
//    The delegation is the execute that registered the key on-chain (v2), or the older off-chain
//    one (v1).
// What this protects against: a leaked or misused store token (Upstash). It cannot protect against
// a compromised Niara server, which also serves this code and the /api/rpc proxy it reads through.
import { ed25519 } from "@noble/curves/ed25519";
import { p256 } from "@noble/curves/nist";
import type { PublicKey } from "@solana/web3.js";
import { decodeAgentPolicy, decodeDeviceHistory, decodeWallet, deviceAt, DISC, type DeviceHistoryEntry } from "./accounts.ts";
import { agentStatusOf } from "./approval-gate.ts";
import { equalBytes, fromBase64Url, fromHex, toBase64Url } from "./bytes.ts";
import {
  CHARGE_SESSION_TTL_SEC,
  ChargeError,
  chargeChallenge,
  delegationMessage,
  parseKey,
  type ChargeCreator,
  type PasskeyProof,
  type SessionDelegation,
  type WriteProof,
} from "./charges.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, agentPda, base64url, compressP256, deviceHistoryPda, executePayloadPreimage, sha256 } from "./niara.ts";
import { checkAssertion } from "./webauthn-check.ts";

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

/** Checks the shape of a session delegation (v1 or v2). Throws ChargeError. */
export function parseDelegation(d: unknown): SessionDelegation {
  const o = (d ?? {}) as Record<string, unknown>;
  if (typeof o.sessionKey !== "string" || !/^04[0-9a-f]{128}$/.test(o.sessionKey)) throw new ChargeError("session key: malformed");
  if (typeof o.expiresAt !== "number" || !Number.isSafeInteger(o.expiresAt)) throw new ChargeError("expiresAt: unix seconds");
  const proof = parsePasskey((o.proof ?? {}) as Record<string, unknown>);
  if (o.v === 2) {
    if (typeof o.walletNonce !== "string" || !/^\d{1,20}$/.test(o.walletNonce)) throw new ChargeError("walletNonce: a u64");
    if (typeof o.txExpiresAt !== "number" || !Number.isSafeInteger(o.txExpiresAt)) throw new ChargeError("txExpiresAt: unix seconds");
    return { v: 2, sessionKey: o.sessionKey, expiresAt: o.expiresAt, walletNonce: o.walletNonce, txExpiresAt: o.txExpiresAt, proof };
  }
  if (typeof o.nonce !== "string") throw new ChargeError("nonce: missing");
  b64(o.message, "delegation message");
  return { sessionKey: o.sessionKey, expiresAt: o.expiresAt, nonce: o.nonce, message: o.message as string, proof };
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
  return (await activeDevices(chain, wallet)).map((p) => p.pubkey);
}

/** A device on the wallet now: its passkey's public key and the hash of its credential id, as on-chain. */
export interface ActiveDevice {
  pubkey: Uint8Array;
  credentialIdHash: Uint8Array;
}

/** The wallet's devices now (on-chain). Throws ChargeError if it is not a Niara wallet. */
export async function activeDevices(chain: AccountReader, wallet: PublicKey): Promise<ActiveDevice[]> {
  const info = await chain.getAccountInfo(wallet, "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.wallet)) throw new ChargeError("not a Niara wallet");
  try {
    return decodeWallet(info.data).passkeys.map((p) => ({ pubkey: p.pubkey, credentialIdHash: p.credentialIdHash }));
  } catch {
    throw new ChargeError("not a Niara wallet");
  }
}

/** The wallet's on-chain device history, or null if it has none yet. Throws ChargeError if malformed. */
export async function deviceHistory(chain: AccountReader, wallet: PublicKey): Promise<DeviceHistoryEntry[] | null> {
  const info = await chain.getAccountInfo(deviceHistoryPda(wallet), "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  try {
    const h = decodeDeviceHistory(info.data);
    if (!h.wallet.equals(wallet)) throw new Error("other wallet");
    return h.devices;
  } catch {
    throw new ChargeError("the wallet's device history is malformed");
  }
}

/** Was `pubkey` a device of `wallet` at `at` (current keys plus the on-chain history)? Throws ChargeError. */
export async function checkDeviceAt(chain: AccountReader, wallet: PublicKey, pubkey: Uint8Array, at: number): Promise<void> {
  const [current, history] = await Promise.all([deviceKeys(chain, wallet), deviceHistory(chain, wallet)]);
  const why = deviceAt(current, history, pubkey, at);
  if (why === "removed") throw new ChargeError("this record claims a time after its device was removed from the wallet", "device-removed");
  if (why === "not-yet-added") throw new ChargeError("this record claims a time before its device was added to the wallet", "device-not-yet-added");
  if (why) throw new ChargeError("this passkey is not a device of the wallet");
}

/**
 * A passkey assertion over sha256(message) by `passkey` (hex), a device of `wallet` at `at` (the
 * record's time). Throws ChargeError.
 */
export async function verifyPasskey(
  chain: AccountReader,
  wallet: PublicKey,
  challengeOf: Uint8Array,
  proof: { passkey: string; authenticatorData: string; clientDataJSON: string; signature: string },
  at: number,
): Promise<void> {
  const pubkey = fromHex(proof.passkey);
  await checkDeviceAt(chain, wallet, pubkey, at);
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
export async function verifyDelegation(chain: AccountReader, wallet: PublicKey, d: SessionDelegation, at: number, chainTag: string = DEVNET_CHAIN_TAG): Promise<string> {
  if (d.v === 2) {
    // The execute that registered the session key on-chain: its payload preimage, whose sha256 the passkey signed.
    const action = { kind: "openChargeSession" as const, sessionKey: compressP256(fromHex(d.sessionKey)), expiresAt: BigInt(d.expiresAt) };
    const preimage = executePayloadPreimage(chainTag, wallet, action, BigInt(d.walletNonce), BigInt(d.txExpiresAt));
    await verifyPasskey(chain, wallet, preimage, d.proof, at);
    return d.proof.passkey;
  }
  const expected = delegationMessage({ chainTag, wallet, sessionKey: fromHex(d.sessionKey), expiresAt: d.expiresAt, nonce: d.nonce });
  if (d.message !== toBase64Url(expected)) throw new ChargeError("the session delegation does not match what was signed");
  await verifyPasskey(chain, wallet, expected, d.proof, at);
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
    await verifyPasskey(chain, wallet, message, proof, opts.activeAt);
    return { kind: "owner", passkey: proof.passkey };
  }
  if (proof.kind === "session") {
    if (!opts.allowSession) throw new ChargeError("this needs a fresh passkey approval");
    // passkey -> delegation -> this write, with the write's time inside the delegation's validity.
    if (!withinDelegation(proof.delegation, opts.activeAt)) throw new ChargeError("the session key was not valid at this time (the 12-hour session had ended)");
    if (!(await verifySessionSignature(proof.delegation.sessionKey, message, b64(proof.signature, "signature")))) throw new ChargeError("the session key's signature is not valid");
    const passkey = await verifyDelegation(chain, wallet, proof.delegation, opts.activeAt);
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
