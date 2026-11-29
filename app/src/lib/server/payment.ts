// Server side of the shared paid rule (lib/payment-proof.ts), against the server's private RPC.
import "server-only";
import type { Connection, PublicKey } from "@solana/web3.js";
import { isTokenProgram } from "../spl.ts";

/** The program that owns `mint` (SPL Token or Token-2022). Throws if it is not a mint of either. */
export async function tokenProgramOf(connection: Connection, mint: PublicKey): Promise<PublicKey> {
  const info = await connection.getAccountInfo(mint, "confirmed");
  if (!info || !isTokenProgram(info.owner)) throw new Error(`${mint.toBase58()} is not a token mint on this cluster`);
  return info.owner;
}
