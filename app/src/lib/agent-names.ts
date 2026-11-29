// Names the owner gives their agents (Agents screen), kept in the app's Upstash store keyed by
// wallet + agent public key. A name is a LABEL SET BY THE OWNER, never proof of who the agent is:
// the agent's identity is its public key. It is signed by the owner, so the browser shows a name
// only when its signature verifies against the wallet's on-chain keys (lib/charge-verify.ts), and
// the short key otherwise. The signed message is
//   "niara-wallet:agent-name:v1" | u32 len | chain tag | wallet (32) | agent (32) | u32 len | name | i64 at | nonce (32)
// signed by the owner's session key (with its delegation) or by one passkey assertion over its
// sha256. An empty name clears it.
import type { PublicKey } from "@solana/web3.js";
import { concat, toBase64Url } from "./bytes.ts";
import { ChargeError, parseKey, parseNonce, type WriteProof } from "./charges.ts";
import { parseProof, verifyWriteProof, type AccountReader } from "./charge-verify.ts";
import { DEVNET_CHAIN_TAG } from "./niara.ts";

export const AGENT_NAME_DOMAIN = "niara-wallet:agent-name:v1";
export const MAX_AGENT_NAME_LEN = 32;

export interface AgentName {
  wallet: string;
  agent: string;
  name: string;
  at: number;
  nonce: string;
  /** The exact signed message (base64url). */
  message: string;
  proof: WriteProof;
}

const enc = new TextEncoder();
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const str = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};
const i64 = (n: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return b;
};

/** At most 32 characters, no control characters, trimmed. Throws ChargeError. */
export function validateAgentName(s: unknown): string {
  if (typeof s !== "string") throw new ChargeError("name: missing");
  const name = s.trim();
  if ([...name].length > MAX_AGENT_NAME_LEN || /[\u0000-\u001f\u007f]/.test(name)) throw new ChargeError(`name: at most ${MAX_AGENT_NAME_LEN} characters, no control characters`);
  return name;
}

export function agentNameMessage(p: { chainTag: string; wallet: PublicKey; agent: PublicKey; name: string; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(AGENT_NAME_DOMAIN), str(p.chainTag), p.wallet.toBytes(), p.agent.toBytes(), str(p.name), i64(p.at), parseNonce(p.nonce));
}

/**
 * Throws ChargeError when the name's signature does not verify (an RPC failure is rethrown as is).
 * Only the owner signs names: a passkey, or the session key inside its delegation.
 */
export async function verifyAgentName(chain: AccountReader, n: AgentName, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(n.wallet, "wallet");
  const expected = agentNameMessage({ chainTag, wallet, agent: parseKey(n.agent, "agent"), name: validateAgentName(n.name), at: n.at, nonce: n.nonce });
  if (n.message !== toBase64Url(expected)) throw new ChargeError("the name does not match what was signed");
  await verifyWriteProof(chain, wallet, expected, parseProof(n.proof), { allowAgent: false, allowSession: true, activeAt: n.at });
}

/** The verified names of a wallet's agents, by agent key; a name that does not verify is left out. */
export async function verifiedAgentNames(chain: AccountReader, wallet: string, names: readonly AgentName[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const n of names) {
    if (n.wallet !== wallet || !n.name) continue;
    try {
      await verifyAgentName(chain, n);
      out.set(n.agent, n.name);
    } catch (e) {
      if (!(e instanceof ChargeError)) throw e;
    }
  }
  return out;
}
