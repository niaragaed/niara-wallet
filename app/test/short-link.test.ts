import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { encodeProposal, type Proposal } from "../src/lib/approval.ts";
import { encodeCosign } from "../src/lib/cosign.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";
const USDT_MINT = defaultCurrency().mint;
import {
  SHORT_ID_RE,
  SHORT_LINK_BROWSER_TIMEOUT_MS,
  SHORT_LINK_TIMEOUT_MS,
  SHORT_MAX_TTL_SEC,
  ShortLinkError,
  fullPath,
  isShortLink,
  newShortId,
  parseFullLink,
  requestShortLink,
  shortLinkTtl,
} from "../src/lib/short-link.ts";

const ORIGIN = "https://wallet.niaraglobal.com";
const agent = Keypair.generate();
const wallet = Keypair.generate().publicKey;
const now = 1_795_800_000;

const proposal = (expiresIn: number): Proposal => ({
  wallet,
  agent: agent.publicKey,
  action: { kind: "transferToken", mint: USDT_MINT, recipient: Keypair.generate().publicKey, amount: 25_000_000n, decimals: 6, reference: null },
  expiresAt: BigInt(now + expiresIn),
  note: "",
});
const approveLink = (expiresIn = 3600) => `${ORIGIN}/approve#a=${encodeProposal(proposal(expiresIn), agent.secretKey)}`;
const cosign = (expiresIn: number) =>
  encodeCosign({
    wallet,
    action: { kind: "revokeAgent", agent: agent.publicKey },
    nonce: 3n,
    expiresAt: BigInt(now + expiresIn),
    accounts: {},
    approvals: [],
    note: "",
  });

test("an approval link: kept as is, lives at most 30 minutes", () => {
  const t = parseFullLink(approveLink());
  assert.equal(t.kind, "approve");
  assert.equal(shortLinkTtl(t, now), SHORT_MAX_TTL_SEC);
  assert.equal(fullPath(t), `/approve#a=${t.fragment}`);
});

test("a request that expires sooner gives a shorter link; an expired one none", () => {
  assert.equal(shortLinkTtl(parseFullLink(approveLink(120)), now), 120);
  assert.throws(() => shortLinkTtl(parseFullLink(approveLink(-1)), now), ShortLinkError);
});

test("the agent's signature is checked before storing an approval", () => {
  const t = parseFullLink(approveLink());
  const tampered = { ...t, fragment: t.fragment.slice(0, -4) + (t.fragment.endsWith("AAAA") ? "BBBB" : "AAAA") };
  assert.throws(() => shortLinkTtl(tampered, now), ShortLinkError);
});

test("a multi-device link", () => {
  const f = cosign(600);
  const t = parseFullLink(`${ORIGIN}/cosign#${f}`);
  assert.deepEqual(t, { kind: "cosign", fragment: f });
  assert.equal(fullPath(t), `/cosign#${f}`);
  assert.equal(shortLinkTtl(t, now), 600);
  assert.throws(() => shortLinkTtl(parseFullLink(`${ORIGIN}/cosign#${cosign(-5)}`), now), /expired/);
});

test("other links and malformed requests are refused", () => {
  for (const l of [`${ORIGIN}/pay#a=abc`, `${ORIGIN}/approve`, `${ORIGIN}/approve#a=a"b`, `${ORIGIN}/cosign#`, "not a url"]) {
    assert.throws(() => parseFullLink(l), ShortLinkError, l);
  }
  assert.throws(() => shortLinkTtl({ kind: "cosign", fragment: "AAAA" }, now), ShortLinkError);
});

test("ids: 8 base62 characters, all different", () => {
  const ids = new Set(Array.from({ length: 2000 }, newShortId));
  assert.equal(ids.size, 2000);
  for (const id of ids) assert.match(id, SHORT_ID_RE);
});

test("isShortLink accepts only <origin>/a/<id>", () => {
  assert.ok(isShortLink(`${ORIGIN}/a/Ab3dE6gH`, ORIGIN));
  assert.ok(!isShortLink(`https://evil.example/a/Ab3dE6gH`, ORIGIN));
  assert.ok(!isShortLink(`${ORIGIN}/a/Ab3dE6g`, ORIGIN));
  assert.ok(!isShortLink(`${ORIGIN}/a/Ab3dE6gH?x=1`, ORIGIN));
  assert.ok(!isShortLink(`${ORIGIN}/approve#a=x`, ORIGIN));
});

test("requestShortLink: the server's answer, or null on any failure", async () => {
  let sent: { url: string; body: unknown } | null = null;
  const ok = (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)) };
    return new Response(JSON.stringify({ ok: true, url: `${ORIGIN}/a/Ab3dE6gH`, expiresAt: "2026-11-28T12:30:00.000Z" }));
  }) as typeof fetch;
  const link = approveLink();
  assert.deepEqual(await requestShortLink(`${ORIGIN}/`, link, { fetch: ok }), {
    url: `${ORIGIN}/a/Ab3dE6gH`,
    expiresAt: "2026-11-28T12:30:00.000Z",
  });
  assert.deepEqual(sent, { url: `${ORIGIN}/api/short`, body: { link } });

  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  assert.equal(await requestShortLink(ORIGIN, approveLink(), { fetch: answer(429, { ok: false }) }), null);
  assert.equal(await requestShortLink(ORIGIN, approveLink(), { fetch: answer(200, { url: "https://evil.example/a/Ab3dE6gH" }) }), null);
  assert.equal(await requestShortLink(ORIGIN, approveLink(), { fetch: (async () => { throw new Error("offline"); }) as typeof fetch }), null);
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_, reject) => {
      const alive = setTimeout(() => {}, 5000); // AbortSignal.timeout alone does not keep the test running
      init.signal!.addEventListener("abort", () => {
        clearTimeout(alive);
        reject(new Error("aborted"));
      });
    })) as typeof fetch;
  assert.equal(await requestShortLink(ORIGIN, approveLink(), { fetch: hang, timeoutMs: 50 }), null);
});

test("W7f: the timeout also covers the time before the request leaves a busy page, so it has room for both", async () => {
  // Scaled 1:100 from the e2e failure: the request reached the network 3.6 s after the page asked and
  // the server needed a little longer than the 0.4 s that was left of the old 4 s budget.
  const busyThenAnswer = ((_u: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const left = setTimeout(() => resolve(new Response(JSON.stringify({ url: `${ORIGIN}/a/Ab3dE6gH`, expiresAt: "" }), { status: 200 })), 36 + 10);
      init.signal!.addEventListener("abort", () => {
        clearTimeout(left);
        reject(new Error("aborted"));
      });
    })) as typeof fetch;
  assert.equal(await requestShortLink(ORIGIN, approveLink(), { fetch: busyThenAnswer, timeoutMs: 40 }), null, "the old budget gives up although the server answers");
  assert.equal((await requestShortLink(ORIGIN, approveLink(), { fetch: busyThenAnswer, timeoutMs: 150 }))?.url, `${ORIGIN}/a/Ab3dE6gH`);
  assert.equal(SHORT_LINK_TIMEOUT_MS, 15_000);
  assert.ok(SHORT_LINK_BROWSER_TIMEOUT_MS >= 2 * SHORT_LINK_TIMEOUT_MS, "the browser shows the full link while it waits, so it waits longer");
  const share = readFileSync(new URL("../src/components/share.tsx", import.meta.url), "utf8");
  assert.match(share, /requestShortLink\(window\.location\.origin, full, \{ timeoutMs: SHORT_LINK_BROWSER_TIMEOUT_MS \}\)/);
});
