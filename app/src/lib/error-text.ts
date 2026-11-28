// One readable sentence for any error the UI can hit.
import type { Dictionary } from "./i18n/en.ts";
import { RelayError } from "./chain.ts";
import { PasskeyError } from "./passkey.ts";

export function errorText(e: unknown, t: Dictionary): string {
  if (e instanceof PasskeyError) return e.code === "cancelled" ? t.errors.cancelled : e.message;
  if (e instanceof RelayError) {
    if (e.code === "not-configured") return t.errors.noRelayer;
    if (e.code === "network") return t.errors.network;
    if (e.code === "rate-limited") return t.errors.rateLimited;
    return e.message;
  }
  if (e instanceof Error && e.message) return e.message;
  return t.errors.generic;
}
