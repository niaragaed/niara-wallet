// T1 (E4b task D): new wallets use rpId "wallet.niaraglobal.com", existing wallets keep
// "niaraglobal.com"; the app gives the new rpId only once the program config accepts it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LEGACY_RP_ID, WALLET_RP_ID, acceptedRpIds, candidateRpIds, rpIdForHost, rpIdForJoin, type ConfigRelyingParty } from "../src/lib/config.ts";
import { rpIdsOf } from "../src/lib/webauthn-check.ts";

const sha = async (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const pair = (rpId: string, origin: string): ConfigRelyingParty => ({ rpIdHash: new Uint8Array(createHash("sha256").update(rpId).digest()), origin });
const WALLET = "https://wallet.niaraglobal.com";
const LOCAL = "http://localhost:3000";
/** The devnet config as read on 2026-12-06 (scripts/t1-config-update.ts). */
const DEVNET_TODAY = [pair("localhost", LOCAL), pair(LEGACY_RP_ID, WALLET)];

test("candidates: the T1 rpId only on its own host; localhost; nothing elsewhere", () => {
  assert.deepEqual(candidateRpIds("wallet.niaraglobal.com"), [WALLET_RP_ID, LEGACY_RP_ID]);
  assert.deepEqual(candidateRpIds("niaraglobal.com"), [LEGACY_RP_ID]);
  assert.deepEqual(candidateRpIds("pay.niaraglobal.com"), [LEGACY_RP_ID]);
  assert.deepEqual(candidateRpIds("localhost"), ["localhost"]);
  assert.deepEqual(candidateRpIds("evil.example"), []);
  assert.deepEqual(candidateRpIds("wallet.niaraglobal.com.evil.example"), []);
  assert.equal(rpIdForHost("wallet.niaraglobal.com"), LEGACY_RP_ID, "the fallback stays the legacy rpId");
});

test("today's devnet config: new wallets keep the legacy rpId (the T1 pair is not configured)", async () => {
  assert.deepEqual(await acceptedRpIds(WALLET, DEVNET_TODAY, sha), [LEGACY_RP_ID]);
  assert.deepEqual(await acceptedRpIds(LOCAL, DEVNET_TODAY, sha), ["localhost"]);
  assert.deepEqual(await acceptedRpIds("https://evil.example", DEVNET_TODAY, sha), []);
});

test("with the T1 pair configured, a new wallet gets wallet.niaraglobal.com and sign-in tries it first", async () => {
  assert.deepEqual(await acceptedRpIds(WALLET, [pair("localhost", LOCAL), pair(WALLET_RP_ID, WALLET)], sha), [WALLET_RP_ID]);
  // If both were ever accepted on the origin (needs a program change: one pair per origin today).
  assert.deepEqual(await acceptedRpIds(WALLET, [pair(LEGACY_RP_ID, WALLET), pair(WALLET_RP_ID, WALLET)], sha), [WALLET_RP_ID, LEGACY_RP_ID]);
  // A pair for another origin does not count.
  assert.deepEqual(await acceptedRpIds(WALLET, [pair(WALLET_RP_ID, "https://other.niaraglobal.com")], sha), []);
});

test("config unreadable: the legacy rpId (what every existing wallet uses)", async () => {
  assert.deepEqual(await acceptedRpIds(WALLET, null, sha), [LEGACY_RP_ID]);
  assert.deepEqual(await acceptedRpIds(LOCAL, null, sha), ["localhost"]);
  assert.deepEqual(await acceptedRpIds("not a url", null, sha), []);
});

test("join: the inviting device's rpId when accepted; a link from before T1 means the legacy rpId", () => {
  assert.equal(rpIdForJoin(LEGACY_RP_ID, [WALLET_RP_ID, LEGACY_RP_ID]), LEGACY_RP_ID, "an existing wallet keeps niaraglobal.com");
  assert.equal(rpIdForJoin(WALLET_RP_ID, [WALLET_RP_ID, LEGACY_RP_ID]), WALLET_RP_ID);
  assert.equal(rpIdForJoin(null, [WALLET_RP_ID, LEGACY_RP_ID]), LEGACY_RP_ID);
  assert.equal(rpIdForJoin(null, [WALLET_RP_ID]), WALLET_RP_ID);
  assert.equal(rpIdForJoin(WALLET_RP_ID, [LEGACY_RP_ID]), null, "an rpId the program refuses here is never used");
  assert.equal(rpIdForJoin("evil.example", [LEGACY_RP_ID]), null);
});

test("off-chain assertion checks accept both rpIds on the wallet origin, as the engine does", () => {
  assert.deepEqual(rpIdsOf(WALLET), [WALLET_RP_ID, LEGACY_RP_ID]);
  assert.deepEqual(rpIdsOf(LOCAL), ["localhost"]);
});
