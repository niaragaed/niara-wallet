// WebAuthn in the browser: create the wallet's passkey and ask it to sign.
// userVerification is always "required" (the program checks the UV flag).
import { p256 } from "@noble/curves/nist";
import { concat } from "./bytes.ts";
import { compressSpkiP256, derToCompactLowS, sha256 } from "./niara.ts";

export class PasskeyError extends Error {
  readonly code: "unsupported-host" | "unsupported-browser" | "cancelled" | "no-public-key" | "failed";
  constructor(code: PasskeyError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface NewPasskey {
  credentialId: Uint8Array;
  /** 33-byte compressed P-256 public key. */
  pubkey: Uint8Array;
  credentialIdHash: Uint8Array;
}

export interface Assertion {
  credentialId: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** DER signature as returned by the authenticator. */
  signature: Uint8Array;
}

/**
 * Ask the passkey for its WebAuthn PRF output over `salt` during an assertion (W3C WebAuthn L3, prf
 * extension). `onResult` gets the 32 bytes, or null when the browser or authenticator returned none
 * (never assume PRF: feature-detected on every call). The output is a secret: never log or send it.
 */
export interface PrfRequest {
  salt: Uint8Array;
  onResult: (prf: Uint8Array | null) => void;
}

function wrap(e: unknown): PasskeyError {
  if (e instanceof PasskeyError) return e;
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") return new PasskeyError("cancelled", "The passkey request was cancelled or timed out");
  return new PasskeyError("failed", e instanceof Error ? e.message : "Passkey request failed");
}

function ensureSupport() {
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    throw new PasskeyError("unsupported-browser", "This browser does not support passkeys");
  }
}

export async function createPasskey(rpId: string, label: string): Promise<NewPasskey> {
  ensureSupport();
  try {
    const cred = (await navigator.credentials.create({
      publicKey: {
        rp: { id: rpId, name: "Niara Wallet" },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: label },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        // ES256 (P-256) only: that is what the secp256r1 precompile verifies.
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
        attestation: "none",
        timeout: 120_000,
        // Security keys enable PRF (hmac-secret) only when asked at creation; others ignore it.
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new PasskeyError("cancelled", "No passkey was created");
    const res = cred.response as AuthenticatorAttestationResponse;
    const spki = res.getPublicKey?.();
    if (!spki) throw new PasskeyError("no-public-key", "This browser did not return the passkey's public key");
    if (res.getPublicKeyAlgorithm?.() !== -7) throw new PasskeyError("no-public-key", "The passkey is not a P-256 (ES256) key");
    const credentialId = new Uint8Array(cred.rawId);
    return { credentialId, pubkey: compressSpkiP256(new Uint8Array(spki)), credentialIdHash: await sha256(credentialId) };
  } catch (e) {
    throw wrap(e);
  }
}

/** Asks a passkey to sign `challenge` (32 bytes). Without `credentialId`, the user picks one. */
export async function getAssertion(rpId: string, challenge: Uint8Array, credentialId?: Uint8Array, prf?: PrfRequest): Promise<Assertion> {
  ensureSupport();
  try {
    const cred = (await navigator.credentials.get({
      publicKey: {
        rpId,
        challenge: challenge as BufferSource,
        userVerification: "required",
        allowCredentials: credentialId ? [{ type: "public-key", id: credentialId as BufferSource }] : [],
        timeout: 120_000,
        ...(prf ? { extensions: { prf: { eval: { first: prf.salt as BufferSource } } } as AuthenticationExtensionsClientInputs } : {}),
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new PasskeyError("cancelled", "No passkey answered");
    const res = cred.response as AuthenticatorAssertionResponse;
    if (prf) prf.onResult(prfFirst(cred));
    return {
      credentialId: new Uint8Array(cred.rawId),
      authenticatorData: new Uint8Array(res.authenticatorData),
      clientDataJSON: new Uint8Array(res.clientDataJSON),
      signature: new Uint8Array(res.signature),
    };
  } catch (e) {
    throw wrap(e);
  }
}

/** The PRF output of an assertion, or null when none came back. */
function prfFirst(cred: PublicKeyCredential): Uint8Array | null {
  try {
    const ext = cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer | ArrayBufferView } } };
    const first = ext.prf?.results?.first;
    if (!first) return null;
    const out = first instanceof ArrayBuffer ? new Uint8Array(first.slice(0)) : new Uint8Array(first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength));
    return out.length === 32 ? out : null;
  } catch {
    return null;
  }
}

/** A hint only (a supporting client may sit in front of an authenticator without PRF): false when the browser says it has no PRF. */
export async function prfMaybeSupported(): Promise<boolean> {
  try {
    const caps = await (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities?.();
    return caps?.["extension:prf"] !== false;
  } catch {
    return true;
  }
}

/** Asks this device's passkey only for its PRF output (one prompt). null: none came back. */
export async function evaluatePrf(rpId: string, credentialId: Uint8Array, salt: Uint8Array): Promise<Uint8Array | null> {
  let out: Uint8Array | null = null;
  await getAssertion(rpId, crypto.getRandomValues(new Uint8Array(32)), credentialId, { salt, onResult: (r) => (out = r) });
  return out;
}

/**
 * The two public keys that could have produced this assertion (ECDSA public
 * key recovery). Used to find an existing wallet on a new device: the wallet
 * address is derived from its first passkey.
 */
export async function recoverPasskeyCandidates(a: Assertion): Promise<Uint8Array[]> {
  const message = concat(a.authenticatorData, await sha256(a.clientDataJSON));
  const digest = await sha256(message);
  const compact = derToCompactLowS(a.signature);
  const out: Uint8Array[] = [];
  for (const bit of [0, 1]) {
    try {
      const point = p256.Signature.fromCompact(compact).addRecoveryBit(bit).recoverPublicKey(digest);
      // Low-S normalization flips the parity of the recovered key, so try both bits.
      out.push(point.toRawBytes(true));
    } catch {
      // not a valid recovery for this bit
    }
  }
  return out;
}
