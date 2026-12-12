// Build -> simulate -> sign -> send, with the payer's own spend bounded by the
// simulation (fee + any rent it pays). Nothing is sent if the simulation fails.
import "server-only";
import {
  TransactionMessage,
  VersionedTransaction,
  type Keypair,
  type TransactionInstruction,
} from "@solana/web3.js";
import { describeTxError } from "../program-errors.ts";
import { serverConnection } from "./env.ts";
import { RelayRejected } from "./relay-policy.ts";

/** Solana's packet limit for a serialized transaction. */
export const MAX_TX_BYTES = 1232;

export async function simulateAndSend(
  payer: Keypair,
  instructions: TransactionInstruction[],
  maxSpendLamports: number,
  /** Runs once the simulation passed, before the send (the per-wallet limit, counted on requests the program accepted); may throw. */
  beforeSend?: () => Promise<void>,
): Promise<{ signature: string; blockhash: string; lastValidBlockHeight: number }> {
  const connection = serverConnection();
  // The balance and the simulation read "processed", the newest state the node has: an owner action
  // whose nonce a transaction that just landed already used is refused here, before it is sent
  // (owner-order.ts). The blockhash stays "confirmed", so it is never one of a dropped fork.
  const [{ blockhash, lastValidBlockHeight }, balance] = await Promise.all([
    connection.getLatestBlockhash("confirmed"),
    connection.getBalance(payer.publicKey, "processed"),
  ]);
  const message = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([payer]);

  let size: number;
  try {
    size = tx.serialize().length;
  } catch {
    size = Infinity;
  }
  if (size > MAX_TX_BYTES) {
    throw new RelayRejected("too-large", `transaction is ${Number.isFinite(size) ? size : "over"} bytes (limit ${MAX_TX_BYTES}); try again`, 413);
  }

  const sim = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: false,
    commitment: "processed",
    accounts: { encoding: "base64", addresses: [payer.publicKey.toBase58()] },
  });
  if (sim.value.err) {
    const logs = sim.value.logs ?? [];
    const { code, message: msg } = describeTxError(sim.value.err, logs);
    const e = new RelayRejected(code, msg, 422);
    e.logs = logs.slice(-30);
    throw e;
  }
  const after = sim.value.accounts?.[0]?.lamports;
  if (typeof after !== "number") throw new RelayRejected("simulation", "simulation returned no payer balance", 502);
  if (balance - after > maxSpendLamports) {
    throw new RelayRejected("too-expensive", "this transaction would cost the payer more than allowed", 422);
  }

  await beforeSend?.();
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  return { signature, blockhash, lastValidBlockHeight };
}
