// The agent's own ed25519 key, generated on first run and kept on this machine.
//
//   ~/.niara-agent/key.json   (directory 0700, file 0600; NIARA_AGENT_HOME overrides the directory)
//
// The file is a standard Solana keypair (JSON array of 64 bytes), so
// `solana-keygen pubkey` and app/scripts/approval-link.ts read it too.
// Nothing in this package prints, logs or returns the secret: only the public key leaves this module.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Keypair } from "@solana/web3.js";

export function agentHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NIARA_AGENT_HOME?.trim();
  return override ? path.resolve(override) : path.join(homedir(), ".niara-agent");
}

export function keyPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(agentHome(env), "key.json");
}

function parseKeypair(raw: string, file: string): Keypair {
  let bytes: unknown;
  try {
    bytes = JSON.parse(raw);
  } catch {
    throw new Error(`${file} is not valid JSON (expected a Solana keypair: an array of 64 bytes)`);
  }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every((b) => Number.isInteger(b) && b >= 0 && b < 256)) {
    throw new Error(`${file} is not a Solana keypair (expected an array of 64 bytes)`);
  }
  try {
    // fromSecretKey checks that the public half matches the seed.
    return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
  } catch {
    throw new Error(`${file} is not a valid Solana keypair (the public key does not match the secret key)`);
  }
}

/**
 * Loads the agent key, creating it on first run. Returns whether it was just created.
 * An existing file readable by group or others is tightened to 0600 (reported through `warn`).
 */
export function loadOrCreateAgentKey(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = (m) => console.error(m),
): { keypair: Keypair; created: boolean; file: string } {
  const file = keyPath(env);
  if (existsSync(file)) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) {
      chmodSync(file, 0o600);
      warn(`niara-agent: ${file} was accessible to other users (mode ${mode.toString(8)}); set it to 600`);
    }
    return { keypair: parseKeypair(readFileSync(file, "utf8"), file), created: false, file };
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const keypair = Keypair.generate();
  // "wx": never overwrite a key that appeared in the meantime. The mode applies at creation, so the
  // secret is never on disk with wider permissions.
  writeFileSync(file, JSON.stringify(Array.from(keypair.secretKey)), { flag: "wx", mode: 0o600 });
  return { keypair, created: true, file };
}
