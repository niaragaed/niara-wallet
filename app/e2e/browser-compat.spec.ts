// W7 task E: what the encrypted contacts and the rest of the app need from the browser, checked in
// each engine the config runs (Chromium, Firefox, WebKit; docs/compatibility.md). Needs only the app
// (for a secure-context page on http://localhost:3000), no chain and no passkey.
//
// Required (the test fails without them): WebCrypto (ECDH P-256, HKDF, AES-GCM), IndexedDB that
// stores NON-EXTRACTABLE CryptoKeys and gives them back usable (contacts-local.ts keeps the device
// key and the cache key this way), BigInt with DataView 64-bit, and Intl.Collator ignoring accents
// and case (sortContacts). Recorded only (the app has a fallback): WebAuthn, PRF as the browser
// reports it, and Web Share with files.
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { ml_kem768_x25519 as xwing } from "../node_modules/@noble/post-quantum/hybrid.js";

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

// W7c: the contacts device keys are X-Wing (MLKEM768-X25519, src/lib/contacts-kem.ts). Required in
// every engine: the app's pure-JS X-Wing (the exact pinned @noble/post-quantum the app ships, loaded
// here through an import map) gives the known answers Node computes. Where the browser says it has
// native MLKEM768-X25519 (SubtleCrypto.supports, the WICG Modern Algorithms draft), the native key
// must give the same answers and be non-extractable. Whether it survives IndexedDB is recorded
// (nativeIdbPersist), not required: Chromium 159 gives it back as null, and then contacts-local.ts
// (nativeKemKeysPersist) keeps device keys on the JS path, sealed under a non-extractable AES key.
// Native support itself is recorded, not required: without it the app uses the JS path.

const NM = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "@noble");
const PQ_ROOTS: Record<string, string> = {
  pq: join(NM, "post-quantum"),
  hashes: join(NM, "post-quantum", "node_modules", "@noble", "hashes"),
  curves: join(NM, "post-quantum", "node_modules", "@noble", "curves"),
  ciphers: join(NM, "post-quantum", "node_modules", "@noble", "ciphers"),
};

/** Serves the app's pinned @noble/post-quantum to the page (an import map over route-served files): window.__xwing. */
async function loadNoble(page: Page) {
  await page.route("**/__pq/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice("/__pq/".length);
    const [pkg, ...rest] = path.split("/");
    const root = PQ_ROOTS[pkg!];
    const file = root ? normalize(join(root, ...rest)) : "";
    if (!root || !file.startsWith(root) || !file.endsWith(".js")) return route.fulfill({ status: 404, body: "" });
    await route.fulfill({ status: 200, contentType: "text/javascript", body: readFileSync(file) });
  });
  await page.route("**/__xwing.html", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<!doctype html><script type="importmap">${JSON.stringify({ imports: { "@noble/post-quantum/": "/__pq/pq/", "@noble/hashes/": "/__pq/hashes/", "@noble/curves/": "/__pq/curves/", "@noble/ciphers/": "/__pq/ciphers/" } })}</script>
<script type="module">import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js"; window.__xwing = ml_kem768_x25519; document.title = "ready";</script>`,
    }),
  );
  await page.goto("/__xwing.html");
  await expect(page).toHaveTitle("ready");
}

test("X-Wing: the JS path gives the known answers in this engine; native MLKEM768-X25519 matches it where offered", async ({ page, browserName }, testInfo) => {
  const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 1) & 0xff);
  const rand = Uint8Array.from({ length: 64 }, (_, i) => (i * 17 + 9) & 0xff);
  const kp = xwing.keygen(seed);
  const e = xwing.encapsulate(kp.publicKey, rand);
  const kat = { seed: [...seed], rand: [...rand], pk: [...kp.publicKey], ct: [...e.cipherText], ss: [...e.sharedSecret] };

  await loadNoble(page);

  const r = await page.evaluate(async (k) => {
    const X = (window as unknown as { __xwing: { keygen(s: Uint8Array): { publicKey: Uint8Array }; encapsulate(p: Uint8Array, m?: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array }; decapsulate(c: Uint8Array, s: Uint8Array): Uint8Array } }).__xwing;
    const eq = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
    const seed = new Uint8Array(k.seed);
    const out: Record<string, unknown> = {};
    // JS path (required).
    const t0 = performance.now();
    out.jsPk = eq(X.keygen(seed).publicKey, k.pk);
    out.jsEncap = eq(X.encapsulate(new Uint8Array(k.pk), new Uint8Array(k.rand)).cipherText, k.ct);
    out.jsDecap = eq(X.decapsulate(new Uint8Array(k.ct), seed), k.ss);
    const fresh = X.encapsulate(new Uint8Array(k.pk));
    out.jsRoundTrip = eq(X.decapsulate(fresh.cipherText, seed), fresh.sharedSecret);
    out.jsMs = Math.round(performance.now() - t0);

    // Native path (recorded; checked when offered).
    const alg = { name: "MLKEM768-X25519" };
    const S = (globalThis as unknown as { SubtleCrypto?: { supports?: (op: string, a: unknown) => boolean } }).SubtleCrypto;
    out.supportsFn = typeof S?.supports === "function";
    out.native = !!S?.supports && ["generateKey", "importKey", "encapsulateBits", "decapsulateBits"].every((op) => S.supports!(op, alg));
    if (out.native) {
      const s = crypto.subtle as unknown as {
        importKey(f: string, d: unknown, a: unknown, e: boolean, u: string[]): Promise<CryptoKey>;
        getPublicKey(k: CryptoKey, u: string[]): Promise<CryptoKey>;
        exportKey(f: string, k: CryptoKey): Promise<{ pub?: string }>;
        decapsulateBits(a: unknown, k: CryptoKey, c: Uint8Array): Promise<ArrayBuffer>;
        generateKey(a: unknown, e: boolean, u: string[]): Promise<CryptoKeyPair>;
      };
      const unb64 = (t: string) => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      try {
        const priv = await s.importKey("raw-seed", seed, alg, false, ["decapsulateBits"]);
        out.nativeExtractable = priv.extractable;
        out.nativePk = eq(unb64((await s.exportKey("jwk", await s.getPublicKey(priv, ["encapsulateBits"]))).pub!), k.pk);
        out.nativeDecap = eq(new Uint8Array(await s.decapsulateBits(alg, priv, new Uint8Array(k.ct))), k.ss);
        const gen = await s.generateKey(alg, false, ["encapsulateBits", "decapsulateBits"]);
        out.nativeGenExtractable = gen.privateKey.extractable;
        // IndexedDB: the native private key stored, read back after reopening (recorded).
        const name = `niara-pq-${Math.random().toString(36).slice(2)}`;
        const open = () => new Promise<IDBDatabase>((res, rej) => {
          const q = indexedDB.open(name, 1);
          q.onupgradeneeded = () => q.result.createObjectStore("device");
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
        const tx = (db: IDBDatabase, mode: IDBTransactionMode, fn: (st: IDBObjectStore) => IDBRequest) => new Promise<unknown>((res, rej) => {
          const t = db.transaction("device", mode);
          const q = fn(t.objectStore("device"));
          t.oncomplete = () => res(q.result);
          t.onerror = () => rej(t.error);
          t.onabort = () => rej(t.error);
        });
        try {
          const db1 = await open();
          await tx(db1, "readwrite", (st) => st.put({ v: 3, secret: { kind: "native", key: priv } }, "w"));
          db1.close();
          const db2 = await open();
          const back = (await tx(db2, "readonly", (st) => st.get("w"))) as { secret?: { key?: unknown } } | null | undefined;
          db2.close();
          const key = back?.secret?.key;
          out.nativeIdbPersist = key instanceof CryptoKey;
          if (key instanceof CryptoKey) {
            out.nativeIdbExtractable = key.extractable;
            out.nativeIdbDecap = eq(new Uint8Array(await s.decapsulateBits(alg, key, new Uint8Array(k.ct))), k.ss);
          } else {
            out.nativeIdbReadBack = back === null ? "null" : back === undefined ? "undefined" : `secret.key=${String(key)}`;
          }
        } finally {
          indexedDB.deleteDatabase(name);
        }
      } catch (err) {
        out.nativeError = `${(err as Error)?.name}: ${(err as Error)?.message}`;
      }
    }
    return out;
  }, kat);

  testInfo.annotations.push({ type: `xwing:${browserName}`, description: JSON.stringify(r) });
  console.log(`xwing ${browserName}: ${JSON.stringify(r)}`);
  expect(r.jsPk).toBe(true);
  expect(r.jsEncap).toBe(true);
  expect(r.jsDecap).toBe(true);
  expect(r.jsRoundTrip).toBe(true);
  if (r.native) {
    expect(r.nativeError).toBeUndefined();
    expect(r.nativeExtractable).toBe(false);
    expect(r.nativeGenExtractable).toBe(false);
    expect(r.nativePk).toBe(true);
    expect(r.nativeDecap).toBe(true);
    // When the engine keeps the key, it must stay non-extractable and usable.
    if (r.nativeIdbPersist) {
      expect(r.nativeIdbExtractable).toBe(false);
      expect(r.nativeIdbDecap).toBe(true);
    }
  }
});

// W7d task C: the official test vectors of draft-connolly-cfrg-xwing-kem-11, Appendix C (identical
// to draft-10's), in every engine: keygen from the seed, encapsulation with the vector's fixed
// randomness (eseed) and decapsulation on the JS path (required); where the engine offers native
// MLKEM768-X25519, the public key of the imported seed and the decapsulation (required then).
// WebCrypto has no derandomized encapsulation, so native encapsulation cannot be checked against a
// vector; its output is checked by decapsulating it on the JS path instead.
test("X-Wing draft-11 vectors: the JS path in this engine, and native MLKEM768-X25519 where offered", async ({ page, browserName }, testInfo) => {
  const { vectors } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "xwing-draft-11-vectors.json"), "utf8")) as { vectors: Record<"seed" | "sk" | "pk" | "eseed" | "ct" | "ss", string>[] };
  await loadNoble(page);
  const r = await page.evaluate(async (vs) => {
    const X = (window as unknown as { __xwing: { keygen(s: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array }; encapsulate(p: Uint8Array, m?: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array }; decapsulate(c: Uint8Array, s: Uint8Array): Uint8Array } }).__xwing;
    const h = (t: string) => Uint8Array.from(t.match(/../g)!, (b) => parseInt(b, 16));
    const eq = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
    const alg = { name: "MLKEM768-X25519" };
    const S = (globalThis as unknown as { SubtleCrypto?: { supports?: (op: string, a: unknown) => boolean } }).SubtleCrypto;
    const native = !!S?.supports && ["importKey", "encapsulateBits", "decapsulateBits"].every((op) => S.supports!(op, alg));
    const s = crypto.subtle as unknown as {
      importKey(f: string, d: unknown, a: unknown, e: boolean, u: string[]): Promise<CryptoKey>;
      getPublicKey(k: CryptoKey, u: string[]): Promise<CryptoKey>;
      exportKey(f: string, k: CryptoKey): Promise<{ pub?: string }>;
      encapsulateBits(a: unknown, k: CryptoKey): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
      decapsulateBits(a: unknown, k: CryptoKey, c: Uint8Array): Promise<ArrayBuffer>;
    };
    const unb64 = (t: string) => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const out: { native: boolean; js: boolean[][]; nat: (boolean | string)[][] } = { native, js: [], nat: [] };
    for (const v of vs) {
      const kp = X.keygen(h(v.seed));
      const e = X.encapsulate(h(v.pk), h(v.eseed));
      out.js.push([eq(kp.publicKey, h(v.pk)), eq(kp.secretKey, h(v.sk)), eq(e.cipherText, h(v.ct)), eq(e.sharedSecret, h(v.ss)), eq(X.decapsulate(h(v.ct), h(v.sk)), h(v.ss))]);
      if (!native) continue;
      try {
        const priv = await s.importKey("raw-seed", h(v.seed), alg, false, ["decapsulateBits"]);
        const pk = unb64((await s.exportKey("jwk", await s.getPublicKey(priv, ["encapsulateBits"]))).pub!);
        const dec = new Uint8Array(await s.decapsulateBits(alg, priv, h(v.ct)));
        const pub = await s.importKey("jwk", { kty: "AKP", alg: "MLKEM768-X25519", pub: b64(h(v.pk)), key_ops: ["encapsulateBits"], ext: true }, alg, true, ["encapsulateBits"]);
        const ne = await s.encapsulateBits(alg, pub);
        out.nat.push([eq(pk, h(v.pk)), eq(dec, h(v.ss)), eq(X.decapsulate(new Uint8Array(ne.ciphertext), h(v.sk)), new Uint8Array(ne.sharedKey))]);
      } catch (err) {
        out.nat.push([`${(err as Error)?.name}: ${(err as Error)?.message}`]);
      }
    }
    return out;
  }, vectors);
  testInfo.annotations.push({ type: `xwing-vectors:${browserName}`, description: JSON.stringify(r) });
  console.log(`xwing draft-11 vectors ${browserName}: ${JSON.stringify(r)}`);
  expect(r.js).toEqual(vectors.map(() => [true, true, true, true, true]));
  if (r.native) expect(r.nat).toEqual(vectors.map(() => [true, true, true]));
});
