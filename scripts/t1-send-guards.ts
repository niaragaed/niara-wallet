// Pure guards for `scripts/t1-config-update.ts --send`. Nothing here touches the network or a key:
// the script hands in what it observed in the same run and signs only when `failures` is empty.
import { Keypair, PublicKey } from "@solana/web3.js";

export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** The config admin the update must be signed by (read from the config, and pinned here as well). */
export const CONFIG_ADMIN = "J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K";

export interface SendObservation {
  /** Genesis hash the RPC returned in this run. */
  genesis: string;
  /** ProgramData holds the W5 binary (length and sha256, or --expect-binary), checked in this run. */
  binaryLive: boolean;
  /** Public key of the keypair given with --admin. */
  signer: PublicKey;
  /** Admin stored in the on-chain config, read in this run. */
  configAdmin: PublicKey;
  /** `err` of the simulation of the exact transaction about to be signed; undefined = not simulated. */
  simulationErr: unknown;
  simulated: boolean;
}

/** Every reason NOT to sign; an empty list means all four conditions hold. */
export function sendFailures(o: SendObservation): string[] {
  const failures: string[] = [];
  if (o.genesis !== DEVNET_GENESIS_HASH) failures.push(`genesis is ${o.genesis}, not devnet's ${DEVNET_GENESIS_HASH}`);
  if (!o.binaryLive) failures.push("ProgramData does not hold the W5 binary");
  if (!o.signer.equals(o.configAdmin)) {
    failures.push(`the --admin keypair's public key ${o.signer.toBase58()} is not the config admin ${o.configAdmin.toBase58()}`);
  }
  if (o.configAdmin.toBase58() !== CONFIG_ADMIN) {
    failures.push(`the config admin ${o.configAdmin.toBase58()} is not the expected ${CONFIG_ADMIN}`);
  }
  if (!o.simulated) failures.push("no simulation was run");
  else if (o.simulationErr !== null) failures.push(`the simulation failed: ${JSON.stringify(o.simulationErr)}`);
  return failures;
}

/**
 * Parses a Solana CLI keypair file (JSON array of 64 bytes). The error never quotes the file's
 * content: a parse failure or a wrong shape only says which of those it was.
 */
export function parseKeypair(text: string): Keypair {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("the --admin file is not valid JSON (a Solana CLI keypair is a JSON array of 64 numbers)");
  }
  if (!Array.isArray(raw) || raw.length !== 64 || !raw.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    throw new Error("the --admin file is not a 64-byte keypair JSON array");
  }
  try {
    return Keypair.fromSecretKey(Uint8Array.from(raw as number[]));
  } catch {
    throw new Error("the --admin file's secret key does not match its public key");
  }
}
