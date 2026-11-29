// Proof that a charge write comes from the wallet's own keys (lib/charges.ts). Niara holds none.
//  - owner: a WebAuthn assertion over sha256(message) by ONE passkey listed in the wallet's
//    on-chain account (whatever the wallet's threshold: a charge moves no funds);
//  - agent: an ed25519 signature over the message by an agent whose on-chain policy for this
//    wallet exists, is not revoked and has not expired.
import "server-only";
import { ed25519 } from "@noble/curves/ed25519";
import type { Connection, PublicKey } from "@solana/web3.js";
import { decodeAgentPolicy, decodeWallet, DISC } from "../accounts.ts";
import { agentStatusOf } from "../approval-gate.ts";
import { equalBytes, fromBase64Url, fromHex } from "../bytes.ts";
import { ChargeError, chargeChallenge, parseKey, type ChargeCreator } from "../charges.ts";
import { PROGRAM_ID, agentPda, base64url } from "../niara.ts";
import { checkAssertion } from "../webauthn-check.ts";

export type ChargeProof =
  | { kind: "passkey"; passkey: string; authenticatorData: string; clientDataJSON: string; signature: string }
  | { kind: "agent"; agent: string; signature: string };

const b64 = (s: unknown, what: string) => {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{1,4096}$/.test(s)) throw new ChargeError(`${what}: malformed`);
  return fromBase64Url(s);
};

export function parseProof(p: unknown): ChargeProof {
  const o = (p ?? {}) as Record<string, unknown>;
  if (o.kind === "passkey") {
    if (typeof o.passkey !== "string" || !/^0[23][0-9a-f]{64}$/.test(o.passkey)) throw new ChargeError("passkey: malformed");
    b64(o.authenticatorData, "authenticatorData");
    b64(o.clientDataJSON, "clientDataJSON");
    b64(o.signature, "signature");
    return o as ChargeProof;
  }
  if (o.kind === "agent") {
    parseKey(o.agent, "agent");
    if (b64(o.signature, "signature").length !== 64) throw new ChargeError("signature: 64 bytes");
    return o as ChargeProof;
  }
  throw new ChargeError("proof: passkey or agent");
}

/**
 * Checks `proof` over `message` for `wallet` against the chain. Returns who signed, or throws
 * ChargeError. `allowAgent` is false for actions only the owner may take.
 */
export async function verifyChargeProof(
  connection: Connection,
  wallet: PublicKey,
  message: Uint8Array,
  proof: ChargeProof,
  opts: { allowAgent: boolean; nowSec: number },
): Promise<ChargeCreator> {
  if (proof.kind === "passkey") {
    const info = await connection.getAccountInfo(wallet, "confirmed");
    if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.wallet)) throw new ChargeError("not a Niara wallet");
    const pubkey = fromHex(proof.passkey);
    if (!decodeWallet(info.data).passkeys.some((p) => equalBytes(p.pubkey, pubkey))) throw new ChargeError("this passkey is not a device of the wallet");
    const challenge = base64url(await chargeChallenge(message));
    const problem = await checkAssertion(
      { authenticatorData: fromBase64Url(proof.authenticatorData), clientDataJSON: fromBase64Url(proof.clientDataJSON), signature: fromBase64Url(proof.signature) },
      pubkey,
      challenge,
    );
    if (problem) throw new ChargeError(`passkey approval refused: ${problem}`);
    return { kind: "owner", passkey: proof.passkey };
  }
  if (!opts.allowAgent) throw new ChargeError("only the wallet's owner can do this");
  const agent = parseKey(proof.agent, "agent");
  if (!ed25519.verify(fromBase64Url(proof.signature), message, agent.toBytes())) throw new ChargeError("the agent's signature is not valid");
  const info = await connection.getAccountInfo(agentPda(wallet, agent), "confirmed");
  const policy = info && info.owner.equals(PROGRAM_ID) ? decodeAgentPolicy(info.data) : null;
  if (policy && !policy.wallet.equals(wallet)) throw new ChargeError("this agent is not registered on the wallet");
  const status = agentStatusOf(policy, opts.nowSec);
  if (status !== "registered") throw new ChargeError(`this agent is ${status === "unknown" ? "not registered on the wallet" : status}`);
  return { kind: "agent", agent: agent.toBase58() };
}
