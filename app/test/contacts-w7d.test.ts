// W7d: fixes from the external review of W7c (docs/contacts-e2e-design.md, docs/crypto-policy.md).
//   A  "Delete all contacts" needs a device's passkey: the charges session key is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toBase64Url } from "../src/lib/bytes.ts";
import { DEVNET_CHAIN_TAG } from "../src/lib/niara.ts";
import { deleteAllMessage, type Tombstone } from "../src/lib/contacts-crypto.ts";
import { deleteAll, mutate, sync, unlock } from "../src/lib/contacts-engine.ts";
import { guard, nonceFor } from "../src/lib/server/charges-api.ts";
import { vaultAction } from "../src/lib/server/contacts-vault-api.ts";
import { World, engine, entry, memLocal, newDevice, passkeyProof, sessionProver, stored } from "./helpers/contacts-world.ts";

// ------------------------------------------------------------------ A: delete-all needs the passkey

test("delete all: the server refuses a tombstone signed by the charges session key and accepts the device's passkey", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Fica")]);
  const cur = await stored(w);
  const wallet = w.wallet.toBase58();
  const session = await sessionProver(w, a);

  const tombstone = async (prevSeq: number, sign: (m: Uint8Array) => Promise<Tombstone["proof"]>): Promise<Tombstone> => {
    const nonce = (await nonceFor({ wallet })).body.nonce as string;
    const m = deleteAllMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq: prevSeq + 1, epoch: cur.epoch, at: w.clock, nonce });
    return { v: "deleted", wallet, seq: prevSeq + 1, epoch: cur.epoch, at: w.clock, nonce, message: toBase64Url(m), proof: await sign(m) };
  };

  // The same session key is a valid owner proof for an ordinary vault write (so the refusal below
  // is about delete-all, not a broken delegation).
  const viaSession = engine(w, a, la);
  await mutate({ ...viaSession, signer: { ...viaSession.signer, prove: session } }, (l) => [...l, entry("Sessao")]);
  const afterSessionWrite = await stored(w);
  assert.equal(afterSessionWrite.proof.kind, "session", "the session key may still sign an ordinary change");

  const prevSeq = afterSessionWrite.seq;
  const bySession = await tombstone(prevSeq, session);
  const refused = await guard(() => vaultAction(w.serverDeps(), { wallet, action: "delete-all", tombstone: bySession, prevSeq }));
  assert.equal(refused.status, 400);
  assert.match(String(refused.body.error), /passkey/);
  assert.equal((await stored(w)).v, 2, "the vault is still there after the refused deletion");

  // The engine signs the deletion with the passkey (signer.assert), never with prove (the session key).
  let asserted = 0;
  const d = engine(w, a, la);
  await deleteAll({ ...d, signer: { ...d.signer, prove: session, assert: async (m) => (asserted++, passkeyProof(a, m)) } });
  assert.equal(asserted, 1, "one passkey assertion");
  const t = (await stored(w)) as unknown as Tombstone;
  assert.equal(t.v, "deleted");
  assert.equal(t.proof.kind, "passkey");
  assert.equal(la.cached!.contacts.length, 0);
  // Other devices still believe a passkey-signed tombstone.
  assert.equal((await sync(engine(w, a, memLocal()))).status, "locked");
});

test("delete all: an engine whose passkey assertion is replaced by the session key is refused (no silent fallback)", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Fica")]);
  const session = await sessionProver(w, a);
  const d = engine(w, a, la);
  await assert.rejects(() => deleteAll({ ...d, signer: { ...d.signer, prove: session, assert: session } }), /HTTP 400.*passkey/);
  assert.equal((await stored(w)).v, 2);
  assert.deepEqual(la.cached!.contacts.map((c) => c.name), ["Fica"], "this device keeps its copy");
});
