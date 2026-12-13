// W7d task D: the upgrade of W7 encrypted contacts (vault v1, ECDH P-256 device keys) to the current
// format (vault v2, X-Wing wraps; X-Wing + P-256 for local devices), in Chromium, Firefox and WebKit.
//
// Nothing is hand-built: the W7 app itself (commit 6f16a2b, built in its own tree) creates every W7
// vault, wrap and enrollment through its UI, in this browser. The spec then stops it, starts the
// current app on the same store and the same chain, and the same browser contexts (same IndexedDB,
// same passkeys) open their contacts:
//   1. one device unlocks, upgrades (new data key, epoch + 1), and its list is identical;
//   2. two devices: the first upgrades; the second, not yet enrolled with a v3 key, unlocks, waits,
//      and gets the key back through the automatic grant of the first;
//   3. two devices upgrade at the same time: one write wins, the other gets the server's 409, starts
//      again from the winner's vault (its epoch) and loses nothing;
//   4. after the upgrade, a copy of the old W7 key (taken before, as a script in the page could have
//      kept it) still opens the old v1 wrap and box (the control) but nothing current: no v1 vault
//      nor P-256 enrollment remains, the old data key fails on the v2 box, and the old key fails on
//      every current wrap.
//
// Passkeys: Playwright's cross-browser virtual authenticator (context.credentials). It answers
// navigator.credentials in every engine and has no PRF, so every device here has a local key, the
// case the upgrade must carry (W7 local keys were P-256 ECDH, W7d local keys need P-256 AND X-Wing).
//
// Needs (e2e/README.md): the local validator, E2E_HELPERS (a directory with app-up.sh and
// app-down.sh: start/stop `next start` on :3000 for a given app directory, on the fake store),
// E2E_W7_APP (the built W7 app), E2E_APP (this app, built) and E2E_STORE_URL (the fake store).
// WebKit drops cookies marked Secure on http://localhost (the charges session cookie is Secure on
// localhost, since Chromium and Firefox accept it there): for WebKit only, the spec moves that cookie
// into the jar without the Secure flag (keepSessionCookie). Production is HTTPS; nothing else changes.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Keypair, PublicKey } from "@solana/web3.js";

const HELPERS = process.env.E2E_HELPERS;
const W7_APP = process.env.E2E_W7_APP;
const APP = process.env.E2E_APP;
const STORE = process.env.E2E_STORE_URL;
const CHAIN_TAG = "solana:devnet"; // the local validator runs the devnet config
const run = Date.now().toString(36).slice(-6);

/** Runs a helper script (asynchronously: the browsers stay served while the app restarts). */
const helper = (args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const p = spawn("bash", args, { stdio: ["ignore", "inherit", "inherit"], timeout: 15 * 60_000 });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${args[0]} exited with ${code}`))));
  });

/**
 * Restarts `next start` on :3000 with the app in `dir` (the store and the chain keep their state unless
 * `fresh`). The server's log (and the store's, `<name>-store.log`) goes to this attempt's output folder,
 * so it is kept next to the trace and video of a failed attempt and never overwritten by a later one.
 */
async function serve(dir: string, name: string, fresh = false) {
  await helper([`${HELPERS}/app-down.sh`]);
  await helper([`${HELPERS}/app-up.sh`, dir, test.info().outputPath(`${name}.log`), ...(fresh ? ["store"] : [])]);
}

async function store(command: string[]): Promise<unknown> {
  const res = await fetch(STORE!, { method: "POST", headers: { Authorization: "Bearer e2e", "Content-Type": "application/json" }, body: JSON.stringify(command) });
  return ((await res.json()) as { result: unknown }).result;
}
const vaultOf = async (wallet: string) => JSON.parse((await store(["GET", `niara-wallet:contacts-vault:${wallet}`])) as string) as Record<string, unknown> & { v: number; epoch: number; seq: number; wraps: Record<string, string>[]; box: Record<string, string> };
async function enrollmentsOf(wallet: string): Promise<{ field: string; alg: string | null }[]> {
  const flat = (await store(["HGETALL", `niara-wallet:contacts-recipients:${wallet}`])) as string[];
  const out: { field: string; alg: string | null }[] = [];
  for (let i = 0; i < flat.length; i += 2) out.push({ field: flat[i]!, alg: (JSON.parse(flat[i + 1]!) as { alg?: string }).alg ?? null });
  return out;
}

/** WebKit only: keeps the charges session cookie that WebKit would drop on http://localhost (see the header). */
async function keepSessionCookie(ctx: BrowserContext) {
  await ctx.route("**/api/charges/**", async (route) => {
    const res = await route.fetch();
    const all = res.headersArray();
    const cookies = all.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
    if (cookies.length === 0) return route.fulfill({ response: res });
    for (const c of cookies) {
      const [pair, ...attrs] = c.split(";").map((s) => s.trim());
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      const attr = (k: string) => attrs.find((a) => a.toLowerCase().startsWith(`${k.toLowerCase()}=`))?.split("=")[1];
      const maxAge = Number(attr("Max-Age") ?? "0");
      if (!value || maxAge <= 0) await ctx.clearCookies({ name });
      else await ctx.addCookies([{ name, value, domain: "localhost", path: attr("Path") ?? "/", httpOnly: true, secure: false, sameSite: "Strict", expires: Math.floor(Date.now() / 1000) + maxAge }]);
    }
    const headers: Record<string, string> = {};
    for (const h of all) if (h.name.toLowerCase() !== "set-cookie") headers[h.name] = h.value;
    return route.fulfill({ response: res, headers });
  });
}

interface Dev {
  ctx: BrowserContext;
  page: Page;
}

let devices = 0;
/** Every device of the test, closed by afterEach so that its video is complete even when a step failed. */
const opened: (Dev & { label: string })[] = [];

/**
 * Failure evidence (W7f): the config's `video` option covers only Playwright's own `context` fixture,
 * not contexts made with browser.newContext, so each device records its own video. afterEach closes
 * every device (a video is written when its context closes), keeps one video per device next to the
 * trace when the attempt failed, and deletes them when it passed.
 */
test.afterEach(async ({}, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  const devs = opened.splice(0);
  await Promise.all(devs.map((d) => d.ctx.close().catch(() => undefined)));
  if (failed) {
    for (const d of devs) {
      const path = testInfo.outputPath(`video-${d.label.replace(" ", "-")}.webm`);
      try {
        await d.page.video()?.saveAs(path);
        testInfo.attachments.push({ name: `video ${d.label}`, path, contentType: "video/webm" });
      } catch {
        // a context that never drew a frame has no video
      }
    }
  }
  await rm(testInfo.outputPath("videos-raw"), { recursive: true, force: true });
});

/**
 * A device: its own browser context (IndexedDB, passkey) and its own client address. The app limits
 * some requests per IP (240 chain reads a minute; high per-IP ceilings elsewhere). Five devices behind
 * one local IP would share those budgets, so each sends its own documentation-range address
 * (198.51.100.x) in `x-real-ip`, which only a server off Vercel reads: on Vercel the app reads
 * `x-forwarded-for`, which Vercel overwrites, so this header cannot pick an address in production.
 */
async function newDevice(browser: Browser, webkit: boolean): Promise<Dev> {
  const ctx = await browser.newContext({
    extraHTTPHeaders: { "x-real-ip": `198.51.100.${++devices}` },
    recordVideo: { dir: test.info().outputPath("videos-raw") },
  });
  await ctx.credentials.install();
  if (webkit) await keepSessionCookie(ctx);
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  // Uncaught page errors and console errors in the run's log, with the device they came from (the
  // message only: no stack, no page data; the trace keeps the console for a failed attempt). An
  // error caught by the app's error boundary (error.tsx, which shows no detail) is not a page error:
  // React reports it on the console.
  const label = `device ${devices}`;
  page.on("pageerror", (e) => console.log(`${label}: page error: ${e.name}: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() === "error") console.log(`${label}: console error: ${m.text().slice(0, 300)}`);
  });
  opened.push({ ctx, page, label });
  return { ctx, page };
}

/** A device not in use closes the app (its page goes to about:blank; IndexedDB and the passkey stay in its context). */
const park = (...devices: Dev[]) => Promise.all(devices.map((d) => d.page.goto("about:blank")));

async function onboard(page: Page, alias: string): Promise<string> {
  await page.goto("/");
  await page.getByTestId("start-create").click();
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-input").fill(alias);
  await page.getByTestId("alias-register").click();
  await page.getByTestId("go-home").click();
  return new PublicKey((await page.getByTestId("wallet-address").textContent())!.trim()).toBase58();
}

/**
 * The multi-device link on `p` once the app has settled on one: the short link, or the full link
 * when /api/short did not answer in time. Only the W7 app (commit 6f16a2b) builds the starting state
 * here, and it gives up on the short link after 4 s counted from when the page asks; on a starved
 * page that passes before the request even leaves (W7e and W7f WebKit traces: the request
 * cancelled with no navigation, the link "pending" then "full"). Both links carry the same request,
 * and the short link is not what this spec tests (multi-device.spec.ts does, on the current app).
 */
async function cosignLink(p: Page): Promise<string> {
  const box = p.getByTestId("cosign-link");
  await expect(box).toHaveAttribute("data-link", /^(short|full)$/, { timeout: 60_000 });
  if ((await box.getAttribute("data-link")) === "full") console.log("cosign link: the W7 app fell back to the full link (/api/short too slow)");
  return (await p.getByTestId("cosign-link-url").textContent())!.trim();
}

/** W7 UI: device `b` joins the 1-device wallet of `a` (Settings, add a device; `a` approves alone). */
async function addDevice(a: Page, b: Page) {
  await a.goto("/settings");
  await a.getByTestId("add-device").click();
  const joinUrl = (await a.getByTestId("join-link-url").textContent())!.trim();
  await b.goto(joinUrl);
  await b.getByTestId("join-create").click();
  await a.goto(await cosignLink(b));
  await a.getByTestId("cosign-approve").click();
  await expect(a.getByTestId("cosign-sent")).toBeVisible({ timeout: 60_000 });
  await expect(b.getByTestId("join-ready")).toBeVisible({ timeout: 90_000 });
  await b.goto("/");
}

async function openContacts(p: Page) {
  await p.goto("/pay?tab=contacts");
  await expect(p.getByTestId("contacts-status")).toBeVisible({ timeout: 120_000 });
}

/** W7 UI: adds a contact by address, starred or not. */
async function addContact(p: Page, name: string, address: string, star = false) {
  await p.getByTestId("contact-add-open").click();
  await p.getByTestId("contact-name").fill(name);
  await p.getByTestId("contact-target").fill(address);
  await p.getByTestId("contact-save").click();
  await expect(p.getByTestId("contacts-notice")).toHaveText("Contact saved", { timeout: 60_000 });
  if (star) {
    const row = p.locator('[data-testid="contact-row"]', { has: p.locator('[data-testid="contact-row-name"]', { hasText: name }) });
    await row.getByTestId("contact-star").click();
    await expect(row).toHaveAttribute("data-fav", "1", { timeout: 60_000 });
  }
}

/** The list as the page shows it: [id, name, favourite], sorted by id (the order on screen may differ between versions). */
async function rows(p: Page): Promise<string[][]> {
  const out = await p.getByTestId("contact-row").evaluateAll((els) =>
    els.map((e) => [e.getAttribute("data-id") ?? "", e.querySelector('[data-testid="contact-row-name"]')?.textContent?.trim() ?? "", e.getAttribute("data-fav") ?? ""]),
  );
  return out.sort((x, y) => (x[0]! < y[0]! ? -1 : 1));
}

/** What this browser holds for its contacts key: "w7:<kind>:<extractable>" for a W7 record, else the v3 form, and whether a W7 key is still kept. */
async function keyState(p: Page): Promise<string[]> {
  return p.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const req = indexedDB.open("niara-wallet-contacts");
        req.onsuccess = () => {
          const get = req.result.transaction("device").objectStore("device").getAll();
          get.onsuccess = () =>
            resolve(
              get.result.map((r: { v?: number; kind: string; secret?: { kind: string; key?: CryptoKey }; ec?: { key: CryptoKey }; privateKey?: CryptoKey; legacy?: unknown; previous?: unknown }) =>
                r.v === 3
                  ? `${r.kind}:${r.secret!.kind}:${r.secret!.kind === "native" ? r.secret!.key!.extractable : "sealed"}${r.ec ? `:ec:${r.ec.key.extractable}` : ""}${r.legacy ? ":w7-kept" : ""}${r.previous ? ":previous-kept" : ""}`
                  : `w7:${r.kind}:${r.privateKey?.extractable}`,
              ),
            );
        };
      }),
  );
}

/** Scenario 4, before the upgrade: a copy of the W7 key handle (what a script in the page could keep) in a database of its own. */
async function copyW7Key(p: Page, wallet: string) {
  await p.evaluate(
    (wallet) =>
      new Promise<void>((resolve, reject) => {
        const src = indexedDB.open("niara-wallet-contacts");
        src.onsuccess = () => {
          const get = src.result.transaction("device").objectStore("device").get(wallet);
          get.onsuccess = () => {
            const r = get.result as { pub: Uint8Array; privateKey: CryptoKey };
            const dst = indexedDB.open("w7d-e2e-copy", 1);
            dst.onupgradeneeded = () => dst.result.createObjectStore("k");
            dst.onsuccess = () => {
              const tx = dst.result.transaction("k", "readwrite");
              tx.objectStore("k").put({ pub: r.pub, privateKey: r.privateKey }, "w7");
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(tx.error);
            };
          };
          get.onerror = () => reject(get.error);
        };
      }),
    wallet,
  );
}

/** Scenario 4, after: what the copied W7 key and the old data key still open. Returns booleans only (no secret, no contact leaves the page). */
async function oldKeyOpens(p: Page, v1: unknown, v2: unknown, wallet: number[], tag: string) {
  return p.evaluate(
    async ({ v1, v2, wallet, tag }) => {
      type W = Record<string, string>;
      type V = { epoch: number; seq: number; wraps: W[]; box: W };
      const enc = new TextEncoder();
      const b64 = (s: string) => {
        const t = s.replace(/-/g, "+").replace(/_/g, "/");
        return Uint8Array.from(atob(t + "===".slice((t.length + 3) % 4)), (c) => c.charCodeAt(0));
      };
      const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
      const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      const cat = (...a: Uint8Array[]) => {
        const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
        let i = 0;
        for (const x of a) {
          o.set(x, i);
          i += x.length;
        }
        return o;
      };
      const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
      const str = (s: string) => {
        const b = enc.encode(s);
        return cat(u32(b.length), b);
      };
      const w = Uint8Array.from(wallet);
      const copy = await new Promise<{ pub: Uint8Array; privateKey: CryptoKey }>((resolve, reject) => {
        const r = indexedDB.open("w7d-e2e-copy");
        r.onsuccess = () => {
          const g = r.result.transaction("k").objectStore("k").get("w7");
          g.onsuccess = () => resolve(g.result);
          g.onerror = () => reject(g.error);
        };
        r.onerror = () => reject(r.error);
      });
      // The W7 unwrap: ECDH(old key, eph) -> HKDF(salt eph || pub, info v1) -> AES-GCM.
      async function unwrapV1(eph: Uint8Array, iv: Uint8Array, ct: Uint8Array, epoch: number): Promise<Uint8Array | null> {
        try {
          const ephKey = await crypto.subtle.importKey("raw", eph as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
          const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: ephKey }, copy.privateKey, 256);
          const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
          const info = cat(enc.encode("niara-wallet:contacts-wrap:v1"), str(tag), w, u32(epoch));
          const kek = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: cat(eph, copy.pub) as BufferSource, info: info as BufferSource }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
          return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: info as BufferSource }, kek, ct as BufferSource));
        } catch {
          return null;
        }
      }
      async function openBox(dk: Uint8Array, box: W, aad: Uint8Array): Promise<boolean> {
        try {
          const k = await crypto.subtle.importKey("raw", dk as BufferSource, "AES-GCM", false, ["decrypt"]);
          await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(box.iv!) as BufferSource, additionalData: aad as BufferSource }, k, b64(box.ct!) as BufferSource);
          return true;
        } catch {
          return false;
        }
      }
      const old = v1 as V;
      const now = v2 as V;
      const mine = old.wraps.find((x) => x.to === toHex(copy.pub));
      const oldDk = mine ? await unwrapV1(fromHex(mine.eph!), b64(mine.iv!), b64(mine.ct!), old.epoch) : null;
      const v1Aad = cat(enc.encode("niara-wallet:contacts-box:v1"), str(tag), w, u32(old.epoch), u32(old.seq));
      const v2Aad = cat(enc.encode("niara-wallet:contacts-box:v2"), str("A256GCM"), str(tag), w, u32(now.epoch), u32(now.seq));
      // Every current wrap, tried with the old key as if it were a W7 wrap (local wraps carry a P-256 ephemeral key).
      let wrapOpened = false;
      for (const x of now.wraps) {
        if (!x.eph) continue;
        if (await unwrapV1(b64(x.eph), b64(x.iv!), b64(x.ct!), now.epoch)) wrapOpened = true;
      }
      return {
        controlOldWrapOpens: oldDk !== null,
        controlOldBoxOpens: oldDk ? await openBox(oldDk, old.box, v1Aad) : false,
        oldDkOpensCurrentBox: oldDk ? await openBox(oldDk, now.box, v2Aad) : false,
        oldDkOpensCurrentBoxAsV1: oldDk ? await openBox(oldDk, now.box, cat(enc.encode("niara-wallet:contacts-box:v1"), str(tag), w, u32(now.epoch), u32(now.seq))) : false,
        oldKeyOpensACurrentWrap: wrapOpened,
        currentWrapsWithEph: now.wraps.filter((x) => x.eph).length,
      };
    },
    { v1, v2, wallet, tag },
  );
}

/** The current app's export (built in the page, never sent): name, kind, target, address, favourite per contact, sorted by name. */
async function exported(p: Page): Promise<{ name: string; kind: string; target: string; address: string; favourite: boolean }[]> {
  const [file] = await Promise.all([p.waitForEvent("download"), p.getByTestId("contacts-export").click()]);
  const doc = JSON.parse(readFileSync((await file.path())!, "utf8")) as { contacts: { name: string; kind: string; target: string; address: string; favourite: boolean }[] };
  return doc.contacts.map(({ name, kind, target, address, favourite }) => ({ name, kind, target, address, favourite })).sort((x, y) => (x.name < y.name ? -1 : 1));
}
const expected = (list: { name: string; address: string; fav: boolean }[]) =>
  list.map((c) => ({ name: c.name, kind: "address", target: c.address, address: c.address, favourite: c.fav })).sort((x, y) => (x.name < y.name ? -1 : 1));

/** After the upgrade, what the store holds for a wallet: a v2 vault only, every wrap and enrollment addressed to a v3 key id. */
async function expectUpgradedStore(wallet: string, epochBefore: number) {
  const v = await vaultOf(wallet);
  expect(v.v).toBe(2);
  expect(v.epoch).toBeGreaterThan(epochBefore);
  expect(v.wraps.length).toBeGreaterThan(0);
  for (const x of v.wraps) {
    expect(x.to).toMatch(/^[0-9a-f]{64}$/); // a SHA-256 key id, never a 65-byte P-256 key (130 hex)
    expect(x.alg).toBe("XWING768+ECDHP256-HKDF256-A256GCM");
  }
  const enrolled = await enrollmentsOf(wallet);
  expect(enrolled.length).toBeGreaterThan(0);
  for (const e of enrolled) {
    expect(e.field).toMatch(/^[0-9a-f]{64}$/);
    expect(e.alg).toBe("MLKEM768-X25519+ECDH-P256");
  }
  return v;
}

test("W7 contacts upgrade in this browser: one device, a device granted back, a concurrent upgrade, and the old key opening nothing current", async ({ browser, browserName }) => {
  test.skip(!HELPERS || !W7_APP || !APP || !STORE, "needs E2E_HELPERS, E2E_W7_APP, E2E_APP and E2E_STORE_URL (e2e/README.md)");
  test.setTimeout(60 * 60_000);
  const webkit = browserName === "webkit";
  const addr = () => Keypair.generate().publicKey.toBase58();

  // ---------------------------------------------------------------- W7: the state, made by the W7 app
  await serve(W7_APP!, "w7-app", true);

  // W1: one device, three contacts (one starred).
  const a1 = await newDevice(browser, webkit);
  const w1 = await onboard(a1.page, `e2e-u1-${run}`);
  const list1 = [
    { name: "Ana", address: addr(), fav: false },
    { name: "Bruno", address: addr(), fav: true },
    { name: "Carla", address: addr(), fav: false },
  ];
  await openContacts(a1.page);
  await a1.page.getByTestId("contacts-unlock").click();
  await expect(a1.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
  for (const c of list1) await addContact(a1.page, c.name, c.address, c.fav);
  const rows1 = await rows(a1.page);
  expect(rows1.map((r) => r[1]).sort()).toEqual(["Ana", "Bruno", "Carla"]);
  expect(await keyState(a1.page)).toEqual(["w7:local:false"]);
  // Scenario 4, before: the W7 key handle copied aside (as a script in the page could have done).
  await copyW7Key(a1.page, w1);
  await park(a1);

  // W2 and W3: two devices each, both holding the W7 key (the second granted automatically by W7).
  async function twoDevices(prefix: string, list: { name: string; address: string; fav: boolean }[]) {
    const a = await newDevice(browser, webkit);
    const b = await newDevice(browser, webkit);
    const wallet = await onboard(a.page, `e2e-${prefix}-${run}`);
    await addDevice(a.page, b.page);
    await openContacts(a.page);
    await a.page.getByTestId("contacts-unlock").click();
    await expect(a.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
    for (const c of list) await addContact(a.page, c.name, c.address, c.fav);
    await openContacts(b.page);
    await b.page.getByTestId("contacts-unlock").click();
    await expect(b.page.getByTestId("contacts-pending")).toBeVisible({ timeout: 120_000 });
    await a.page.reload();
    await expect(a.page.getByTestId("contacts-note-granted")).toBeVisible({ timeout: 120_000 });
    await b.page.reload();
    await expect(b.page.getByTestId("contact-row")).toHaveCount(list.length, { timeout: 120_000 });
    expect(await rows(b.page)).toEqual(await rows(a.page));
    expect(await keyState(a.page)).toEqual(["w7:local:false"]);
    expect(await keyState(b.page)).toEqual(["w7:local:false"]);
    const shown = await rows(a.page);
    await park(a, b);
    return { a, b, wallet, rows: shown };
  }
  const list2 = [
    { name: "Davi", address: addr(), fav: true },
    { name: "Elisa", address: addr(), fav: false },
  ];
  const list3 = [
    { name: "Fábio", address: addr(), fav: false },
    { name: "Gina", address: addr(), fav: true },
  ];
  const s2 = await twoDevices("u2", list2);
  const s3 = await twoDevices("u3", list3);

  // What the W7 app stored: v1 vaults, wraps addressed to P-256 keys, P-256 enrollments.
  const before: Record<string, Awaited<ReturnType<typeof vaultOf>>> = {};
  for (const [w, devices] of [[w1, 1], [s2.wallet, 2], [s3.wallet, 2]] as const) {
    const v = await vaultOf(w);
    expect(v.v).toBe(1);
    expect(v.wraps).toHaveLength(devices);
    for (const x of v.wraps) expect(x.to).toMatch(/^04[0-9a-f]{128}$/);
    const enrolled = await enrollmentsOf(w);
    expect(enrolled).toHaveLength(devices);
    for (const e of enrolled) expect(e.alg).toBeNull();
    before[w] = v;
  }
  console.log(`${browserName}: W7 state made by the W7 app: 3 wallets, v1 vaults at epochs ${[w1, s2.wallet, s3.wallet].map((w) => before[w]!.epoch).join(",")}, 5 W7 device keys`);

  // ---------------------------------------------------------------- the current app, same store, same browsers
  await serve(APP!, "app");

  // 1. One device: unlock, upgrade, identical list.
  await openContacts(a1.page);
  await expect(a1.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "locked", { timeout: 120_000 });
  await a1.page.getByTestId("contacts-unlock").click();
  await expect(a1.page.getByTestId("contacts-note-upgraded")).toBeVisible({ timeout: 120_000 });
  await expect(a1.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready");
  expect(await rows(a1.page)).toEqual(rows1);
  expect(await exported(a1.page)).toEqual(expected(list1));
  expect(await keyState(a1.page)).toEqual([expect.stringMatching(/^local:(native:false|js:sealed):ec:false$/)]);
  const v1after = await expectUpgradedStore(w1, before[w1]!.epoch);
  expect(v1after.epoch).toBe(before[w1]!.epoch + 1);
  expect(v1after.wraps).toHaveLength(1);
  console.log(`${browserName}: 1. one device upgraded: epoch ${before[w1]!.epoch} -> ${v1after.epoch}, ${list1.length} contacts identical (ids, names, favourites; export)`);

  // 4. The old W7 key and the old data key open nothing current.
  const opens = await oldKeyOpens(a1.page, before[w1], v1after, [...new PublicKey(w1).toBytes()], CHAIN_TAG);
  console.log(`${browserName}: 4. old key: ${JSON.stringify(opens)}`);
  expect(opens).toEqual({
    controlOldWrapOpens: true, // the copied key is the real W7 key: it opens its old wrap...
    controlOldBoxOpens: true, // ...and the old box
    oldDkOpensCurrentBox: false,
    oldDkOpensCurrentBoxAsV1: false,
    oldKeyOpensACurrentWrap: false,
    currentWrapsWithEph: 1,
  });
  await park(a1);

  // 2. Two devices: A upgrades (B has no v3 key yet: not wrapped for); B unlocks, waits, and is granted.
  await openContacts(s2.a.page);
  await s2.a.page.getByTestId("contacts-unlock").click();
  await expect(s2.a.page.getByTestId("contacts-note-upgraded")).toBeVisible({ timeout: 120_000 });
  expect(await rows(s2.a.page)).toEqual(s2.rows);
  const v2a = await expectUpgradedStore(s2.wallet, before[s2.wallet]!.epoch);
  expect(v2a.wraps).toHaveLength(1); // A only: B's W7 wrap is gone with the old data key
  await openContacts(s2.b.page);
  await expect(s2.b.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "locked", { timeout: 120_000 });
  await s2.b.page.getByTestId("contacts-unlock").click();
  await expect(s2.b.page.getByTestId("contacts-pending")).toBeVisible({ timeout: 120_000 });
  await s2.a.page.reload();
  await expect(s2.a.page.getByTestId("contacts-note-granted")).toBeVisible({ timeout: 120_000 });
  await s2.b.page.reload();
  await expect(s2.b.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
  expect(await rows(s2.b.page)).toEqual(s2.rows);
  expect(await exported(s2.b.page)).toEqual(expected(list2));
  expect(await keyState(s2.b.page)).toEqual([expect.stringMatching(/^local:(native:false|js:sealed):ec:false$/)]); // its W7 key dropped
  const v2b = await expectUpgradedStore(s2.wallet, before[s2.wallet]!.epoch);
  expect(v2b.wraps).toHaveLength(2);
  expect(v2b.epoch).toBe(v2a.epoch); // a grant: same data key
  await park(s2.a, s2.b);
  console.log(`${browserName}: 2. two devices: A upgraded (epoch ${v2a.epoch}, wrapped for A), B unlocked, pending, granted, ${list2.length} contacts identical`);

  // 3. Both devices upgrade at once: A's upgrade write is held until B's has gone through.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  const statuses: number[] = [];
  const isVaultWrite = (method: string, body: string | null) => method === "POST" && /"action":"vault"/.test(body ?? "");
  await s3.a.page.route("**/api/charges/contacts-vault", async (route) => {
    if (isVaultWrite(route.request().method(), route.request().postData()) && ++held === 1) await gate;
    await route.fallback();
  });
  s3.a.page.on("response", (r) => {
    if (r.url().endsWith("/api/charges/contacts-vault") && isVaultWrite(r.request().method(), r.request().postData())) statuses.push(r.status());
  });
  await openContacts(s3.a.page);
  await openContacts(s3.b.page);
  await s3.a.page.getByTestId("contacts-unlock").click();
  await expect.poll(() => held, { timeout: 120_000 }).toBe(1); // A enrolled, opened v1, and is writing its upgrade
  await s3.b.page.getByTestId("contacts-unlock").click();
  await expect(s3.b.page.getByTestId("contacts-note-upgraded")).toBeVisible({ timeout: 120_000 });
  const won = await vaultOf(s3.wallet);
  expect(won.v).toBe(2);
  expect(won.epoch).toBe(before[s3.wallet]!.epoch + 1);
  release();
  await expect(s3.a.page.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
  await expect.poll(() => statuses.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(statuses[0]).toBe(409); // A's upgrade lost the race...
  expect(statuses.filter((s) => s !== 409 && s !== 200)).toEqual([]);
  expect(await rows(s3.a.page)).toEqual(s3.rows); // ...and A opened B's vault: nothing lost
  expect(await rows(s3.b.page)).toEqual(s3.rows);
  expect(await exported(s3.a.page)).toEqual(expected(list3));
  expect(await keyState(s3.a.page)).toEqual([expect.stringMatching(/^local:(native:false|js:sealed):ec:false$/)]); // the loser dropped its W7 key too
  expect(await keyState(s3.b.page)).toEqual([expect.stringMatching(/^local:(native:false|js:sealed):ec:false$/)]);
  const v3 = await expectUpgradedStore(s3.wallet, before[s3.wallet]!.epoch);
  expect(v3.epoch).toBe(won.epoch); // A joined the winner's epoch
  expect(v3.wraps).toHaveLength(2);
  console.log(`${browserName}: 3. concurrent upgrade: B won (epoch ${won.epoch}), A got ${statuses.join(",")} and opened epoch ${v3.epoch}, ${list3.length} contacts identical on both`);

});
