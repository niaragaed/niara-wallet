// One WebAuthn assertion checked off-chain, the way the program checks it on-chain: type
// webauthn.get, the expected challenge, an accepted origin with that origin's rpId hash, no
// cross-origin, user present AND verified, and a valid P-256 signature by `pubkey` over
// authenticatorData || sha256(clientDataJSON). Used by /cosign (browser) and by the charges
// routes (server), which read the device public keys from the wallet's on-chain account.
import { p256 } from "@noble/curves/nist";
import { CONFIGURED_ORIGINS, candidateRpIds } from "./config.ts";
import { concat, equalBytes } from "./bytes.ts";
import { derToCompactLowS, sha256, type RawAssertion } from "./niara.ts";

export type AssertionProblem = "malformed" | "other-request" | "other-site" | "not-verified" | "bad-signature";

/**
 * The rpIds an assertion made on `origin` may carry: on https://wallet.niaraglobal.com both the
 * legacy "niaraglobal.com" (wallets made before T1) and "wallet.niaraglobal.com" (T1); the
 * program's config decides which one it accepts on-chain.
 */
export function rpIdsOf(origin: string): string[] {
  const host = new URL(origin).hostname;
  const ids = candidateRpIds(host);
  return ids.length ? ids : [host];
}

/** null when the assertion is valid for `challenge` (base64url), else what is wrong. */
export async function checkAssertion(
  a: RawAssertion,
  pubkey: Uint8Array,
  challenge: string,
  origins: readonly string[] = CONFIGURED_ORIGINS,
): Promise<AssertionProblem | null> {
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown; topOrigin?: unknown };
  try {
    client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.clientDataJSON));
  } catch {
    return "malformed";
  }
  if (client.type !== "webauthn.get" || client.challenge !== challenge) return "other-request";
  if (typeof client.origin !== "string" || !origins.includes(client.origin)) return "other-site";
  if (client.crossOrigin === true || client.topOrigin !== undefined) return "other-site";
  const auth = a.authenticatorData;
  if (auth.length < 37 || (auth[32]! & 0x05) !== 0x05) return "not-verified";
  let rpOk = false;
  for (const id of rpIdsOf(client.origin)) if (equalBytes(auth.subarray(0, 32), await sha256(new TextEncoder().encode(id)))) rpOk = true;
  if (!rpOk) return "other-site";
  try {
    const digest = await sha256(concat(auth, await sha256(a.clientDataJSON)));
    return p256.verify(derToCompactLowS(a.signature), digest, pubkey, { prehash: false, lowS: false }) ? null : "bad-signature";
  } catch {
    return "bad-signature";
  }
}
