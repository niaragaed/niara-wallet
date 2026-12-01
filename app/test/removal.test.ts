// Phase week 1, item 1: a device can never remove itself; every removal re-signs the device's charges first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { OwnerActionError, prepareRemoval } from "../src/lib/owner.ts";
import type { Session } from "../src/lib/session.ts";

const me = new Uint8Array(33).fill(7);
me[0] = 2;
const session = { wallet: Keypair.generate().publicKey, passkeyPubkey: me, credentialId: new Uint8Array(16), rpId: "localhost" } as unknown as Session;

test("a device cannot remove itself, before anything is signed or fetched", async () => {
  const fetched: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (...a: unknown[]) => {
    fetched.push(a);
    throw new Error("no request expected");
  }) as typeof fetch;
  try {
    await assert.rejects(() => prepareRemoval(session, Uint8Array.from(me)), (e: unknown) => e instanceof OwnerActionError && e.code === "self-removal");
    assert.equal(fetched.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("every removal path goes through prepareRemoval: runOwnerAction and cosign both call it for removePasskey", () => {
  const src = readFileSync(new URL("../src/lib/owner.ts", import.meta.url), "utf8");
  // runOwnerAction: a removal without a matching prepared device re-signs first.
  assert.match(src, /action\.kind === "removePasskey" && opts\.removal\?\.device !== hex\(action\.pubkey\)\) await prepareRemoval/);
  // cosign: never the device being removed, and it re-signs before adding its approval.
  assert.match(src, /req\.action\.kind === "removePasskey"\) \{\s*if \(equalBytes\(req\.action\.pubkey, session\.passkeyPubkey\)\) throw new CosignError/);
  assert.match(src, /await prepareRemoval\(session, req\.action\.pubkey\);\s*\}\s*const next: CosignRequest/);
  // Settings shows no remove button for the device in use.
  const settings = readFileSync(new URL("../src/components/SettingsScreen.tsx", import.meta.url), "utf8");
  assert.match(settings, /wallet\.passkeys\.length > 1 && me \?/);
});
