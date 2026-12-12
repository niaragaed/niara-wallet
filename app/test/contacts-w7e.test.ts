// W7e task C: a "Delete all" tombstone counts only when a device's passkey signed it. A W7c
// tombstone signed by the charges session key is refused by readers and is not served as a deletion
// by the server; devices keep and write back their list after it, so no wallet is stuck.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEVNET_CHAIN_TAG } from "../src/lib/niara.ts";
import { toBase64Url } from "../src/lib/bytes.ts";
import { ContactsCryptoError, deleteAllMessage, passkeySigned, verifyTombstone, type Tombstone, type Vault } from "../src/lib/contacts-crypto.ts";
import { deleteAll, mutate, sync, unlock } from "../src/lib/contacts-engine.ts";
import { nonceFor } from "../src/lib/server/charges-api.ts";
import { vaultFor } from "../src/lib/server/contacts-vault-api.ts";
import { getVaultRaw, putVaultIf } from "../src/lib/server/contacts-vault-store.ts";
import { World, engine, entry, memLocal, newDevice, passkeyProof, serverApi, sessionProver, stored, type Device } from "./helpers/contacts-world.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

async function tombstoneBy(w: World, prev: { seq: number; epoch: number }, sign: (m: Uint8Array) => Promise<Tombstone["proof"]>): Promise<Tombstone> {
  const wallet = w.wallet.toBase58();
  const nonce = (await nonceFor({ wallet })).body.nonce as string;
  const seq = prev.seq + 1;
  const m = deleteAllMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq, epoch: prev.epoch, at: w.clock, nonce });
  return { v: "deleted", wallet, seq, epoch: prev.epoch, at: w.clock, nonce, message: toBase64Url(m), proof: await sign(m) };
}

/** What W7c did: the server stored a tombstone signed by the session key in the vault's place. */
async function plantW7cTombstone(w: World, a: Device): Promise<Tombstone> {
  const cur = await stored(w);
  const t = await tombstoneBy(w, cur, await sessionProver(w, a));
  assert.equal(await putVaultIf(w.wallet.toBase58(), cur.seq, JSON.stringify(t), (raw) => (JSON.parse(raw) as { seq: number }).seq), "ok");
  return t;
}

async function walletWithList(names: string[]) {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, ...names.map((n) => entry(n))]);
  return { a, w, la };
}

test("readers: verifyTombstone refuses a session-signed deletion and accepts a passkey-signed one", async () => {
  const { a, w } = await walletWithList(["Ana"]);
  const cur = await stored(w);
  const bySession = await tombstoneBy(w, cur, await sessionProver(w, a));
  assert.equal(passkeySigned(bySession), false);
  await assert.rejects(verifyTombstone(w.chain, bySession), (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-signature" && /passkey/.test(e.message));
  const byPasskey = await tombstoneBy(w, cur, (m) => passkeyProof(a, m));
  assert.equal(passkeySigned(byPasskey), true);
  await verifyTombstone(w.chain, byPasskey);
});

test("server: a stored W7c session-signed tombstone is served as refusedDeletion (seq, epoch only), never as deleted", async () => {
  const { a, w } = await walletWithList(["Ana"]);
  const t = await plantW7cTombstone(w, a);
  const body = (await vaultFor(w.wallet.toBase58())).body as Record<string, unknown>;
  assert.equal(body.deleted, null);
  assert.deepEqual(body.refusedDeletion, { seq: t.seq, epoch: t.epoch });
  assert.ok(!JSON.stringify(body).includes(t.nonce), "no nonce or proof of the refused tombstone is served");
});

test("a device with a cached list does not clear it for a session-signed tombstone: it writes the list back after it", async () => {
  const { a, w, la } = await walletWithList(["Ana", "Bia"]);
  const before = await stored(w);
  const t = await plantW7cTombstone(w, a);
  const out = await sync(engine(w, a, la));
  assert.equal(out.status, "ready");
  assert.deepEqual(out.status === "ready" && out.contacts.map((c) => c.name).sort(), ["Ana", "Bia"]);
  assert.ok(out.notes.some((n) => n.kind === "restored"));
  assert.ok(!out.notes.some((n) => n.kind === "cleared"), "nothing is cleared");
  const now = await stored(w);
  assert.equal(now.v, 2);
  assert.equal(now.seq, t.seq + 1, "written right after the refused tombstone");
  assert.ok(now.epoch > t.epoch && now.epoch > before.epoch, "a new data key above both epochs");
  // A second device of the wallet reads the list again (granted like any device).
  const b = newDevice();
  w.devices.push(b);
  const lb = memLocal();
  assert.equal((await unlock(engine(w, b, lb), null)).status, "pending");
  await sync(engine(w, a, la)); // A grants B
  const rb = await sync(engine(w, b, lb));
  assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name).sort(), ["Ana", "Bia"]);
});

test("a server that serves the session-signed tombstone as `deleted` is refused just the same", async () => {
  const { a, w, la } = await walletWithList(["Ana"]);
  const t = await plantW7cTombstone(w, a);
  const honest = serverApi(w);
  const lying = serverApi(w, { read: async () => ({ ...(await honest.read()), deleted: t, refusedDeletion: null }) });
  const out = await sync(engine(w, a, la, lying));
  assert.equal(out.status, "ready");
  assert.deepEqual(out.status === "ready" && out.contacts.map((c) => c.name), ["Ana"]);
  assert.deepEqual(la.cached!.contacts.map((c) => c.name), ["Ana"], "this browser's copy is kept");
  assert.equal(((await stored(w)) as Vault).v, 2);
});

test("a device with no cached list writes an empty vault after the refused tombstone (not stuck)", async () => {
  const { a, w } = await walletWithList(["Ana"]);
  const t = await plantW7cTombstone(w, a);
  // Another browser of the same device's passkey: no cached list, a fresh device key.
  const out = await unlock(engine(w, a, memLocal()), null);
  assert.equal(out.status, "ready");
  assert.deepEqual(out.status === "ready" && out.contacts, []);
  assert.equal((await stored(w)).seq, t.seq + 1);
});

test("a refused tombstone older than what this device saw is a rollback", async () => {
  const { a, w, la } = await walletWithList(["Ana"]);
  const t = await plantW7cTombstone(w, a);
  la.cached = { ...la.cached!, seq: t.seq + 5 };
  await assert.rejects(sync(engine(w, a, la)), (e: unknown) => e instanceof ContactsCryptoError && e.code === "rollback");
});

test("delete all over a refused tombstone: the passkey deletion goes after it and every device obeys it", async () => {
  const { a, w, la } = await walletWithList(["Ana"]);
  const t = await plantW7cTombstone(w, a);
  await deleteAll(engine(w, a, la));
  const raw = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Tombstone;
  assert.equal(raw.v, "deleted");
  assert.equal(raw.proof.kind, "passkey");
  assert.equal(raw.seq, t.seq + 1);
  const body = (await vaultFor(w.wallet.toBase58())).body as Record<string, unknown>;
  assert.equal(body.refusedDeletion, null);
  assert.equal((body.deleted as Tombstone).seq, t.seq + 1);
  assert.equal(la.cached!.contacts.length, 0);
});
