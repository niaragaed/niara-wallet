import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { DISC, SIZE, decodeEvent, decodeWallet, isWalletSize } from "../src/lib/accounts.ts";
import { hex } from "../src/lib/bytes.ts";
import { markerAddress } from "../src/lib/server/markers.ts";

const idl = JSON.parse(readFileSync(new URL("../../client/idl/niara_wallet.json", import.meta.url), "utf8"));
const anchor = (s: string) => createHash("sha256").update(s).digest().subarray(0, 8).toString("hex");

test("discriminators match the IDL and Anchor's rule", () => {
  const byName = (list: { name: string; discriminator: number[] }[], n: string) =>
    hex(Uint8Array.from(list.find((x) => x.name === n)!.discriminator));
  assert.equal(hex(DISC.wallet), byName(idl.accounts, "Wallet"));
  assert.equal(hex(DISC.agentPolicy), byName(idl.accounts, "AgentPolicy"));
  assert.equal(hex(DISC.config), byName(idl.accounts, "Config"));
  assert.equal(hex(DISC.alias), anchor("account:Alias"));
  assert.equal(hex(DISC.ownerTransfer), byName(idl.events, "OwnerTransfer"));
  assert.equal(hex(DISC.agentTransfer), byName(idl.events, "AgentTransfer"));
  assert.equal(hex(DISC.walletCreated), byName(idl.events, "WalletCreated"));
  assert.equal(hex(DISC.ownerActionExecuted), byName(idl.events, "OwnerActionExecuted"));
  assert.equal(hex(DISC.policyUpdated), byName(idl.events, "PolicyUpdated"));
  assert.equal(hex(DISC.ixCreateWallet), byName(idl.instructions, "create_wallet"));
  assert.equal(hex(DISC.ixExecute), byName(idl.instructions, "execute"));
  assert.equal(hex(DISC.charge), anchor("account:Charge"));
  assert.equal(hex(DISC.chargeSession), anchor("account:ChargeSession"));
  assert.equal(hex(DISC.chargeCreated), byName(idl.events, "ChargeCreated"));
  assert.equal(hex(DISC.chargePaid), byName(idl.events, "ChargePaid"));
  assert.equal(hex(DISC.chargeRevoked), byName(idl.events, "ChargeRevoked"));
  assert.equal(hex(DISC.ixCreateCharge), byName(idl.instructions, "create_charge"));
  assert.equal(hex(DISC.ixRevokeCharge), byName(idl.instructions, "revoke_charge"));
  assert.equal(hex(DISC.ixPayCharge), byName(idl.instructions, "pay_charge"));
  // EVENT_IX_TAG = 0x1d9acb512ea545e4, little-endian.
  assert.equal(hex(DISC.eventIxTag), "e445a52e51cb9a1d");
});

test("decodes a Wallet account and an OwnerTransfer event", () => {
  const data = new Uint8Array(313);
  data.set(DISC.wallet, 0);
  data.set(new Uint8Array(32).fill(9), 8);
  new DataView(data.buffer).setUint32(40, 1, true);
  data.set(new Uint8Array(33).fill(2), 44);
  new DataView(data.buffer).setBigUint64(44 + 65, 7n, true);
  // Bytes after `bump` of a legacy wallet are never read (leftovers of a removed passkey).
  data.fill(0xab, 44 + 65 + 8 + 1);
  const w = decodeWallet(data);
  assert.equal(w.passkeys.length, 1);
  assert.equal(w.nonce, 7n);
  assert.deepEqual([w.legacy, w.approvalThreshold, w.solDailyAllowance, w.allowances.length], [true, 1, 0n, 0]);

  // Current layout: threshold u8, day i64, SOL allowance u64 + spent u64, Vec<(mint, amount, spent)>.
  const cur = new Uint8Array(SIZE.wallet);
  cur.set(data.subarray(0, 44 + 65 + 8 + 1), 0);
  const v = new DataView(cur.buffer);
  let o = 44 + 65 + 8 + 1;
  cur[o++] = 2;
  v.setBigInt64(o, 20_000n, true);
  o += 8;
  v.setBigUint64(o, 1_000_000_000n, true);
  o += 8;
  v.setBigUint64(o, 7n, true);
  o += 8;
  v.setUint32(o, 1, true);
  o += 4;
  const mint = Keypair.generate().publicKey;
  cur.set(mint.toBytes(), o);
  v.setBigUint64(o + 32, 500n, true);
  v.setBigUint64(o + 40, 30n, true);
  const c = decodeWallet(cur);
  assert.equal(c.legacy, false);
  assert.equal(c.approvalThreshold, 2);
  assert.equal(c.dayIndex, 20_000n);
  assert.equal(c.solDailyAllowance, 1_000_000_000n);
  assert.equal(c.solSpentToday, 7n);
  assert.ok(c.allowances[0]!.mint.equals(mint));
  assert.deepEqual([c.allowances[0]!.amount, c.allowances[0]!.spentToday], [500n, 30n]);
  assert.ok(isWalletSize(313) && isWalletSize(SIZE.wallet) && !isWalletSize(314));

  const a = Keypair.generate().publicKey;
  const b = Keypair.generate().publicKey;
  const ev = new Uint8Array(8 + 32 + 1 + 8 + 32 + 1);
  ev.set(DISC.ownerTransfer, 0);
  ev.set(a.toBytes(), 8);
  ev[40] = 0; // mint: None (SOL)
  new DataView(ev.buffer).setBigUint64(41, 5000n, true);
  ev.set(b.toBytes(), 49);
  ev[81] = 0;
  const d = decodeEvent(ev);
  assert.ok(d && d.name === "OwnerTransfer");
  if (d?.name === "OwnerTransfer") {
    assert.ok(d.wallet.equals(a) && d.recipient.equals(b));
    assert.equal(d.mint, null);
    assert.equal(d.amount, 5000n);
  }
});

test("daily markers are distinct per purpose, wallet, day and slot", async () => {
  const w = Keypair.generate().publicKey;
  const keys = await Promise.all([
    markerAddress("rent", w, 1, 0),
    markerAddress("rent", w, 1, 1),
    markerAddress("rent", w, 2, 0),
    markerAddress("faucet", w, 1, 0),
    markerAddress("rent", Keypair.generate().publicKey, 1, 0),
  ]);
  assert.equal(new Set(keys.map((k) => k.toBase58())).size, keys.length);
  assert.ok((await markerAddress("rent", w, 1, 0)).equals(keys[0]!));
});
