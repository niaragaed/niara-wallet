// W7 task E: what the encrypted contacts and the rest of the app need from the browser, checked in
// each engine the config runs (Chromium, Firefox, WebKit; docs/compatibility.md). Needs only the app
// (for a secure-context page on http://localhost:3000), no chain and no passkey.
//
// Required (the test fails without them): WebCrypto (ECDH P-256, HKDF, AES-GCM), IndexedDB that
// stores NON-EXTRACTABLE CryptoKeys and gives them back usable (contacts-local.ts keeps the device
// key and the cache key this way), BigInt with DataView 64-bit, and Intl.Collator ignoring accents
// and case (sortContacts). Recorded only (the app has a fallback): WebAuthn, PRF as the browser
// reports it, and Web Share with files.
import { test, expect } from "@playwright/test";

test("the browser has what contacts need, and the app renders", async ({ page, browserName }, testInfo) => {
  await page.goto("/");
  await expect(page.getByTestId("start-create")).toBeVisible();

  const r = await page.evaluate(async () => {
    const out: Record<string, unknown> = { secure: window.isSecureContext, subtle: !!globalThis.crypto?.subtle };
    const subtle = crypto.subtle;

    // ECDH device key (non-extractable) + an ephemeral sender, as wrapKey/unwrapKey do.
    const device = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const eph = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const shared = await subtle.deriveBits({ name: "ECDH", public: device.publicKey }, eph.privateKey, 256);
    const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const kek = await subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode("compat") },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: new Uint8Array([1]) }, kek, new TextEncoder().encode("ok"));
    out.aesGcm = new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: new Uint8Array([1]) }, kek, ct));

    // IndexedDB: store the non-extractable keys like contacts-local.ts, close, reopen, read, use.
    const lk = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const pub = new Uint8Array(await subtle.exportKey("raw", device.publicKey));
    const name = `niara-compat-${Math.random().toString(36).slice(2)}`;
    const openDb = () =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("device");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const tx = (db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest) =>
      new Promise<unknown>((resolve, reject) => {
        const t = db.transaction("device", mode);
        const req = fn(t.objectStore("device"));
        t.oncomplete = () => resolve(req.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    try {
      const db1 = await openDb();
      await tx(db1, "readwrite", (s) => s.put({ kind: "local", pub, privateKey: device.privateKey, lk }, "w"));
      db1.close();
      const db2 = await openDb();
      const back = (await tx(db2, "readonly", (s) => s.get("w"))) as { privateKey: CryptoKey; lk: CryptoKey; pub: Uint8Array };
      db2.close();
      out.idbKeyIsCryptoKey = back.privateKey instanceof CryptoKey && back.lk instanceof CryptoKey;
      out.idbKeyExtractable = back.privateKey.extractable || back.lk.extractable;
      out.idbPubIsBytes = back.pub instanceof Uint8Array;
      const again = await subtle.deriveBits({ name: "ECDH", public: eph.publicKey }, back.privateKey, 256);
      const a = new Uint8Array(shared);
      const b = new Uint8Array(again);
      out.idbKeyUsable = a.length === b.length && a.every((x, i) => x === b[i]);
      const c2 = await subtle.encrypt({ name: "AES-GCM", iv }, back.lk, new Uint8Array([7]));
      out.idbLkUsable = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv }, back.lk, c2))[0] === 7;
    } catch (e) {
      out.idbError = `${(e as Error)?.name}: ${(e as Error)?.message}`;
    } finally {
      indexedDB.deleteDatabase(name);
    }

    // BigInt amounts and the 64-bit DataView used to encode them.
    const dv = new DataView(new ArrayBuffer(8));
    dv.setBigUint64(0, 18_446_744_073_709_551_615n, true);
    out.bigint = dv.getBigUint64(0, true) === 18_446_744_073_709_551_615n;

    // sortContacts: accents and case ignored, numbers in order.
    const col = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
    out.collator = col.compare("Álvaro", "alvaro") === 0 && col.compare("item 2", "item 10") < 0;

    // Recorded only.
    out.webauthn = !!window.PublicKeyCredential && !!navigator.credentials;
    try {
      const caps = await (window.PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })?.getClientCapabilities?.();
      out.prfReported = caps ? (caps["extension:prf"] ?? "absent") : "no getClientCapabilities";
    } catch {
      out.prfReported = "error";
    }
    const file = new File([new Uint8Array([137, 80, 78, 71])], "r.png", { type: "image/png" });
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
    out.shareFiles = !!nav.share && !!nav.canShare?.({ files: [file] });
    return out;
  });

  testInfo.annotations.push({ type: `compat:${browserName}`, description: JSON.stringify(r) });
  console.log(`compat ${browserName}: ${JSON.stringify(r)}`);

  expect(r.secure).toBe(true);
  expect(r.subtle).toBe(true);
  expect(r.aesGcm).toBe("ok");
  expect(r.idbError).toBeUndefined();
  expect(r.idbKeyIsCryptoKey).toBe(true);
  expect(r.idbKeyExtractable).toBe(false);
  expect(r.idbPubIsBytes).toBe(true);
  expect(r.idbKeyUsable).toBe(true);
  expect(r.idbLkUsable).toBe(true);
  expect(r.bigint).toBe(true);
  expect(r.collator).toBe(true);
});
