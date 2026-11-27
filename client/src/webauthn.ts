// secp256r1 precompile instruction and the owner-path transaction pair.
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { derToCompactLowS, isLowS } from "./p256.ts";
import {
  executeIx,
  executePayloadHash,
  SECP256R1_PROGRAM_ID,
  sha256,
  type ActionAccounts,
  type WalletAction,
} from "./program.ts";

const OFFSETS_START = 2;
const OFFSETS_SIZE = 14;

/**
 * One self-contained secp256r1 signature (all instruction indices
 * u16::MAX), laid out as: header | offsets | pubkey(33) | signature(64) | message.
 * The program only accepts exactly this shape: one signature, data inline.
 */
export function secp256r1Instruction(
  pubkey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): TransactionInstruction {
  if (pubkey.length !== 33) throw new Error("pubkey must be 33-byte compressed P-256");
  if (signature.length !== 64) throw new Error("signature must be 64-byte r || s");
  if (!isLowS(signature)) throw new Error("signature must be low-S (use derToCompactLowS)");
  if (message.length > 0xffff) throw new Error("message too long");
  const pkOff = OFFSETS_START + OFFSETS_SIZE;
  const sigOff = pkOff + 33;
  const msgOff = sigOff + 64;
  const data = new Uint8Array(msgOff + message.length);
  const view = new DataView(data.buffer);
  data[0] = 1; // num_signatures
  data[1] = 0; // padding
  const fields = [sigOff, 0xffff, pkOff, 0xffff, msgOff, message.length, 0xffff];
  fields.forEach((v, i) => view.setUint16(OFFSETS_START + 2 * i, v, true));
  data.set(pubkey, pkOff);
  data.set(signature, sigOff);
  data.set(message, msgOff);
  return new TransactionInstruction({ programId: SECP256R1_PROGRAM_ID, keys: [], data: Buffer.from(data) });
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

/**
 * [precompile, execute] for one owner action. Put them in this order in a
 * transaction with no other secp256r1 or execute instruction.
 */
export async function ownerInstructions(p: {
  payer: PublicKey;
  wallet: PublicKey;
  action: WalletAction;
  nonce: bigint;
  expiresAt: bigint;
  /** The passkey that signed (33-byte compressed). */
  passkeyPubkey: Uint8Array;
  assertion: RawAssertion;
  accounts?: ActionAccounts;
  programId?: PublicKey;
}): Promise<[TransactionInstruction, TransactionInstruction]> {
  const signature = derToCompactLowS(p.assertion.signature);
  const message = await assertionMessage(p.assertion.authenticatorData, p.assertion.clientDataJSON);
  const pre = secp256r1Instruction(p.passkeyPubkey, signature, message);
  const exec = await executeIx({
    payer: p.payer,
    wallet: p.wallet,
    action: p.action,
    nonce: p.nonce,
    expiresAt: p.expiresAt,
    assertion: { authenticatorData: p.assertion.authenticatorData, clientDataJSON: p.assertion.clientDataJSON },
    accounts: p.accounts,
    programId: p.programId,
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
}): Promise<RawAssertion> {
  const challenge = await executePayloadHash(p.chainTag, p.wallet, p.action, p.nonce, p.expiresAt, p.programId);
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
