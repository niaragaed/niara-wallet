// /sign with a passkey on another device (W5 task B). TESTNET ONLY.
//
// The wallet's passkeys are discoverable (residentKey "required" at creation), so the browser can
// find one with allowCredentials empty: on this device, or on a phone through its cross-device
// prompt (QR code or a nearby device). That passkey can belong to anyone, so nothing is returned
// to the site until the chain says it is an active device of the requested wallet: the SHA-256 of
// the returned credential id must be the credential id hash of one of the wallet's passkeys, read
// on-chain after the assertion, and the signature must verify under THAT passkey's on-chain public
// key. Otherwise the request is refused.
import { equalBytes, toBase64Url } from "./bytes.ts";
import { sha256, type RawAssertion } from "./niara.ts";
import { checkAssertion, type AssertionProblem } from "./webauthn-check.ts";

/** One passkey of a wallet as the program stores it. */
export interface WalletDevice {
  pubkey: Uint8Array;
  credentialIdHash: Uint8Array;
}

/** An assertion and the id of the credential that made it. */
export interface CredentialAssertion extends RawAssertion {
  credentialId: Uint8Array;
}

export type CrossDeviceOutcome =
  | { ok: true; device: WalletDevice; assertion: CredentialAssertion; rpId: string }
  | { ok: false; error: "unknown_device" }
  | { ok: false; error: "failed"; why: AssertionProblem };

/**
 * The rpIds to ask, in order, without repeats: this device's own rpId first when it holds the
 * wallet (a wallet's devices share the rpId of the device that invited them), then each rpId the
 * program config accepts on this origin.
 */
export function crossDeviceRpIds(sessionRpId: string | null, accepted: readonly string[]): string[] {
  return [...new Set([...(sessionRpId ? [sessionRpId] : []), ...accepted])];
}

/** The device of `devices` whose credential id hash is SHA-256(`credentialId`), or null. */
export async function deviceOfCredential(devices: readonly WalletDevice[], credentialId: Uint8Array): Promise<WalletDevice | null> {
  const hash = await sha256(credentialId);
  return devices.find((d) => equalBytes(d.credentialIdHash, hash)) ?? null;
}

/**
 * Asks for any passkey (`ask` passes allowCredentials empty) under each rpId in turn; a dismissed
 * prompt moves to the next rpId, and the last one's dismissal is thrown. The answer counts only if
 * its credential is an active device of the wallet (`devices`, read on-chain after the assertion;
 * null when the wallet account does not exist) and the assertion checks out under that device's
 * public key for `challenge`.
 */
export async function signWithAnyDevice(deps: {
  rpIds: readonly string[];
  challenge: Uint8Array;
  ask: (rpId: string, challenge: Uint8Array) => Promise<CredentialAssertion>;
  isCancel: (e: unknown) => boolean;
  devices: () => Promise<readonly WalletDevice[] | null>;
  check?: (a: RawAssertion, pubkey: Uint8Array, challenge: string) => Promise<AssertionProblem | null>;
}): Promise<CrossDeviceOutcome> {
  if (deps.rpIds.length === 0) throw new Error("no rpId accepted on this origin");
  const check = deps.check ?? ((a, pubkey, c) => checkAssertion(a, pubkey, c));
  for (const [i, rpId] of deps.rpIds.entries()) {
    let assertion: CredentialAssertion;
    try {
      assertion = await deps.ask(rpId, deps.challenge);
    } catch (e) {
      if (deps.isCancel(e) && i < deps.rpIds.length - 1) continue;
      throw e;
    }
    const device = await deviceOfCredential((await deps.devices()) ?? [], assertion.credentialId);
    if (!device) return { ok: false, error: "unknown_device" };
    const problem = await check(assertion, device.pubkey, toBase64Url(deps.challenge));
    if (problem) return { ok: false, error: "failed", why: problem };
    return { ok: true, device, assertion, rpId };
  }
  throw new Error("unreachable");
}
