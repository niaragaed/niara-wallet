// secp256r1 precompile instruction and the owner-path transaction pair.
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { derToCompactLowS, isLowS } from "./p256.ts";
import {
  executeIx,
  executePayloadHash,
  MAX_ASSERTIONS,
  SECP256R1_PROGRAM_ID,
  sha256,
  type ActionAccounts,
  type ClientDataArg,
  type WalletAction,
} from "./program.ts";

const OFFSETS_START = 2;
const OFFSETS_SIZE = 14;

/** One signature for the secp256r1 precompile. */
export interface PrecompileSignature {
  /** 33-byte compressed P-256 key. */
  pubkey: Uint8Array;
  /** 64-byte r || s, low-S. */
  signature: Uint8Array;
  /** authenticatorData || sha256(clientDataJSON). */
  message: Uint8Array;
}

/**
 * One secp256r1 precompile instruction with 1..=4 self-contained signatures
 * (every instruction index u16::MAX), laid out as
 *   header | offsets x N | (pubkey(33) | signature(64)) x N | messages.
 * Identical messages are stored once and shared (saves transaction space
 * when two passkeys produced the same authenticatorData and clientDataJSON).
 */
export function secp256r1Instruction(sigs: readonly PrecompileSignature[]): TransactionInstruction {
  if (sigs.length < 1 || sigs.length > MAX_ASSERTIONS) throw new Error(`1 to ${MAX_ASSERTIONS} signatures`);
  for (const s of sigs) {
    if (s.pubkey.length !== 33) throw new Error("pubkey must be 33-byte compressed P-256");
    if (s.signature.length !== 64) throw new Error("signature must be 64-byte r || s");
    if (!isLowS(s.signature)) throw new Error("signature must be low-S (use derToCompactLowS)");
    if (s.message.length > 0xffff) throw new Error("message too long");
  }
  const keysStart = OFFSETS_START + OFFSETS_SIZE * sigs.length;
  let end = keysStart + 97 * sigs.length;
  const messageOffsets: number[] = [];
  const unique: Uint8Array[] = [];
  const seen = new Map<string, number>();
  for (const s of sigs) {
    const k = Buffer.from(s.message).toString("hex");
    let at = seen.get(k);
    if (at === undefined) {
      at = end;
      seen.set(k, at);
      unique.push(s.message);
      end += s.message.length;
    }
    messageOffsets.push(at);
  }
  if (end > 0xffff) throw new Error("precompile data too long");
  const data = new Uint8Array(end);
  const view = new DataView(data.buffer);
  data[0] = sigs.length; // num_signatures
  data[1] = 0; // padding
  sigs.forEach((s, i) => {
    const pkOff = keysStart + 97 * i;
    const sigOff = pkOff + 33;
    const fields = [sigOff, 0xffff, pkOff, 0xffff, messageOffsets[i]!, s.message.length, 0xffff];
    fields.forEach((v, j) => view.setUint16(OFFSETS_START + OFFSETS_SIZE * i + 2 * j, v, true));
    data.set(s.pubkey, pkOff);
    data.set(s.signature, sigOff);
  });
  let o = keysStart + 97 * sigs.length;
  for (const m of unique) {
    data.set(m, o);
    o += m.length;
  }
  return new TransactionInstruction({ programId: SECP256R1_PROGRAM_ID, keys: [], data: Buffer.from(data) });
}

const enc = new TextEncoder();
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const CLIENT_DATA_PREFIX = enc.encode('{"type":"webauthn.get","challenge":"');
const CHALLENGE_LEN = 43;

/**
 * The clientDataJSON argument for `execute`: compact when the browser used
 * the common serialization and `origins` (the config's relying party
 * origins, in on-chain order) contains its origin, raw otherwise. The
 * program rebuilds the exact same bytes, so this is only an encoding.
 */
export function clientDataArg(clientDataJSON: Uint8Array, origins: readonly string[] = []): ClientDataArg {
  const starts = (at: number, part: Uint8Array) =>
    clientDataJSON.length >= at + part.length && part.every((b, i) => clientDataJSON[at + i] === b);
  if (starts(0, CLIENT_DATA_PREFIX)) {
    const afterChallenge = CLIENT_DATA_PREFIX.length + CHALLENGE_LEN;
    const challenge = new TextDecoder().decode(clientDataJSON.subarray(CLIENT_DATA_PREFIX.length, afterChallenge));
    if (/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      for (const [i, origin] of origins.entries()) {
        const middle = enc.encode(`","origin":"${origin}","crossOrigin":false`);
        if (starts(afterChallenge, middle)) {
          return { compact: { origin: i, rest: Uint8Array.from(clientDataJSON.subarray(afterChallenge + middle.length)) } };
        }
      }
    }
  }
  return { raw: Uint8Array.from(clientDataJSON) };
}

/** What the precompile verifies: authenticatorData || sha256(clientDataJSON). */
export async function assertionMessage(authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Promise<Uint8Array> {
  const h = await sha256(clientDataJSON);
  const m = new Uint8Array(authenticatorData.length + 32);
  m.set(authenticatorData, 0);
  m.set(h, authenticatorData.length);
  return m;
}

/** The raw fields of an AuthenticatorAssertionResponse. */
export interface RawAssertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** DER, as returned by the authenticator. */
  signature: Uint8Array;
}

/** One passkey's approval: its public key and what the browser returned. */
export interface Approval {
  /** 33-byte compressed key of the passkey that signed. */
  passkeyPubkey: Uint8Array;
  assertion: RawAssertion;
}

/**
 * [precompile, execute] for one owner action approved by 1..=4 distinct
 * passkeys, all over the same (action, nonce, expiresAt). Put them in this
 * order in a transaction with no other secp256r1 or execute instruction.
 * `origins`: the config's relying party origins in on-chain order, used to
 * send clientDataJSON compactly (optional; raw otherwise).
 */
export async function ownerInstructions(p: {
  payer: PublicKey;
  wallet: PublicKey;
  action: WalletAction;
  nonce: bigint;
  expiresAt: bigint;
  approvals: readonly Approval[];
  origins?: readonly string[];
  accounts?: ActionAccounts;
  programId?: PublicKey;
  /** The agent that proposed the action (approval link): `execute_proposal` (executeIx). */
  origin?: PublicKey | null;
}): Promise<[TransactionInstruction, TransactionInstruction]> {
  const sigs: PrecompileSignature[] = [];
  for (const a of p.approvals) {
    sigs.push({
      pubkey: a.passkeyPubkey,
      signature: derToCompactLowS(a.assertion.signature),
      message: await assertionMessage(a.assertion.authenticatorData, a.assertion.clientDataJSON),
    });
  }
  const pre = secp256r1Instruction(sigs);
  const exec = await executeIx({
    payer: p.payer,
    wallet: p.wallet,
    action: p.action,
    nonce: p.nonce,
    expiresAt: p.expiresAt,
    clientData: p.approvals.map((a, i): ClientDataArg => {
      const json = a.assertion.clientDataJSON;
      const same = p.approvals.findIndex((b) => equal(b.assertion.clientDataJSON, json));
      return same < i ? { same } : clientDataArg(json, p.origins);
    }),
    accounts: p.accounts,
    programId: p.programId,
    origin: p.origin,
  });
  return [pre, exec];
}

/**
 * Browser only: asks the user's passkey to sign one owner action.
 * userVerification is required (the program checks the UV flag).
 */
export async function signOwnerAction(p: {
  rpId: string;
  /** Chain tag stored in the program's Config, e.g. DEVNET_CHAIN_TAG. */
  chainTag: string;
  wallet: PublicKey;
  action: WalletAction;
  nonce: bigint;
  expiresAt: bigint;
  /** Credential ids registered on the wallet (optional: discoverable credentials work without). */
  credentialIds?: Uint8Array[];
  programId?: PublicKey;
  /** The agent that proposed the action (approval link). */
  origin?: PublicKey | null;
}): Promise<RawAssertion> {
  const challenge = await executePayloadHash(p.chainTag, p.wallet, p.action, p.nonce, p.expiresAt, p.programId, p.origin ?? null);
  const cred = (await navigator.credentials.get({
    publicKey: {
      rpId: p.rpId,
      challenge: challenge as BufferSource,
      userVerification: "required",
      allowCredentials: p.credentialIds?.map((id) => ({ type: "public-key", id: id as BufferSource })),
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("no credential returned");
  const res = cred.response as AuthenticatorAssertionResponse;
  return {
    authenticatorData: new Uint8Array(res.authenticatorData),
    clientDataJSON: new Uint8Array(res.clientDataJSON),
    signature: new Uint8Array(res.signature),
  };
}
