// A real Solana devnet transaction recorded as getTransaction returned it: the agent
// J9fgexv4e3C1fZzydzHA2z5AK1jhej8VV5W62AvbPpRR paid from wallet 6h5vR4TLKRkeWGrMPGFvouGjq26jhCMDs9z4eeLJ3gzw
// (agent_transfer). Used by the unit tests and the e2e specs: no network needed.
import { readFileSync } from "node:fs";
import { PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";

export const DEVNET_AGENT_WALLET = new PublicKey("6h5vR4TLKRkeWGrMPGFvouGjq26jhCMDs9z4eeLJ3gzw");
export const DEVNET_AGENT = new PublicKey("J9fgexv4e3C1fZzydzHA2z5AK1jhej8VV5W62AvbPpRR");

export function devnetAgentTransfer(): { signature: string; tx: VersionedTransactionResponse } {
  const raw = JSON.parse(readFileSync(new URL("../fixtures/devnet-agent-transfer.json", import.meta.url), "utf8")) as { signature: string; tx: { transaction: { message: { staticAccountKeys: string[] } } } };
  raw.tx.transaction.message.staticAccountKeys = raw.tx.transaction.message.staticAccountKeys.map((k) => new PublicKey(k)) as never;
  return { signature: raw.signature, tx: raw.tx as unknown as VersionedTransactionResponse };
}
