// JSON wire format for instructions sent from the browser to /api/relay.
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { fromBase64, toBase64 } from "./bytes.ts";

export interface WireInstruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  /** base64 */
  data: string;
}

export function toWire(ix: TransactionInstruction): WireInstruction {
  return {
    programId: ix.programId.toBase58(),
    keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: toBase64(Uint8Array.from(ix.data)),
  };
}

export function fromWire(w: unknown): TransactionInstruction {
  const o = w as WireInstruction;
  if (!o || typeof o.programId !== "string" || !Array.isArray(o.keys) || typeof o.data !== "string") {
    throw new Error("malformed instruction");
  }
  if (o.keys.length > 32 || o.data.length > 2000) throw new Error("instruction too large");
  return new TransactionInstruction({
    programId: new PublicKey(o.programId),
    keys: o.keys.map((k) => {
      if (typeof k?.pubkey !== "string" || typeof k.isSigner !== "boolean" || typeof k.isWritable !== "boolean") {
        throw new Error("malformed account");
      }
      return { pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable };
    }),
    data: Buffer.from(fromBase64(o.data)),
  });
}

/** Response of POST /api/relay and POST /api/faucet. */
export type RelayResponse =
  | { ok: true; signature: string; blockhash: string; lastValidBlockHeight: number }
  | {
      ok: false;
      error: string;
      code: string;
      logs?: string[];
      /** stale-nonce only (owner-order.ts): the wallet's nonce once the winning action settled, as a decimal string. */
      nonce?: string;
      /** stale-nonce only: the slot of that read (read the wallet no older than it). */
      slot?: number;
      /** stale-nonce only: the wallet's next owner action is reserved for this device's retry for `turnSec`. */
      turn?: string;
      turnSec?: number;
    };
