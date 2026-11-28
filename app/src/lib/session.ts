// The wallet this browser uses, kept in localStorage. Only public data: the
// wallet address, the passkey's public key and its credential id. The private
// key never leaves the user's authenticator.
import { PublicKey } from "@solana/web3.js";
import { fromBase64Url, fromHex, hex, toBase64Url } from "./bytes.ts";

const KEY = "niara-wallet:session:v1";

export interface Session {
  wallet: PublicKey;
  passkeyPubkey: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
}

interface Stored {
  wallet: string;
  passkey: string;
  credentialId: string;
  rpId: string;
}

/** The stored JSON ("" when there is none or storage is unavailable). */
export function readSessionRaw(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function parseSession(raw: string): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Stored;
    return {
      wallet: new PublicKey(s.wallet),
      passkeyPubkey: fromHex(s.passkey),
      credentialId: fromBase64Url(s.credentialId),
      rpId: s.rpId,
    };
  } catch {
    return null;
  }
}

export function loadSession(): Session | null {
  return parseSession(readSessionRaw());
}

export function saveSession(s: Session): void {
  const stored: Stored = {
    wallet: s.wallet.toBase58(),
    passkey: hex(s.passkeyPubkey),
    credentialId: toBase64Url(s.credentialId),
    rpId: s.rpId,
  };
  localStorage.setItem(KEY, JSON.stringify(stored));
}

export function clearSession(): void {
  localStorage.removeItem(KEY);
}
