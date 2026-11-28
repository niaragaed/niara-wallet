// Parses a Solana secret key from an environment variable: either the JSON
// array written by `solana-keygen` or a base58 string (as wallets export it).
import { base58Decode } from "../bytes.ts";

export function parseSecretKey(raw: string): Uint8Array {
  const s = raw.trim();
  let bytes: Uint8Array;
  if (s.startsWith("[")) {
    const arr: unknown = JSON.parse(s);
    if (!Array.isArray(arr) || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) {
      throw new Error("secret key JSON must be an array of bytes");
    }
    bytes = Uint8Array.from(arr as number[]);
  } else {
    bytes = base58Decode(s);
  }
  if (bytes.length !== 64) throw new Error("secret key must be 64 bytes");
  return bytes;
}
