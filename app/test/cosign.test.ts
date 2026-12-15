import { test } from "node:test";
import assert from "node:assert/strict";
import { p256 } from "@noble/curves/nist";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { concat, toBase64Url } from "../src/lib/bytes.ts";
import { CosignError, cosignUrl, decodeAction, decodeCosign, encodeCosign, verifyCosign, whatsappShareUrl, type CosignRequest } from "../src/lib/cosign.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, encodeAction, executePayloadHash, sha256, type WalletAction } from "../src/lib/niara.ts";

const ORIGIN = "http://localhost:3000";
const wallet = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

function device() {
  const sk = p256.utils.randomPrivateKey();
  return { sk, pubkey: p256.getPublicKey(sk, true) };
}

/** A browser-shaped assertion by `d` over the request's payload. */
async function sign(d: ReturnType<typeof device>, req: CosignRequest, over: { origin?: string; flags?: number; action?: WalletAction; agent?: PublicKey | null } = {}) {
  const agent = over.agent !== undefined ? over.agent : (req.origin ?? null);
  const challenge = toBase64Url(await executePayloadHash(DEVNET_CHAIN_TAG, req.wallet, over.action ?? req.action, req.nonce, req.expiresAt, PROGRAM_ID, agent));
  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({ type: "webauthn.get", challenge, origin: over.origin ?? ORIGIN, crossOrigin: false }),
  );
  const authenticatorData = concat(await sha256(new TextEncoder().encode("localhost")), Uint8Array.of(over.flags ?? 0x05, 0, 0, 0, 0));
  const digest = await sha256(concat(authenticatorData, await sha256(clientDataJSON)));
  const signature = p256.sign(digest, d.sk, { prehash: false }).toDERRawBytes();
  return { pubkey: d.pubkey, assertion: { authenticatorData, clientDataJSON, signature } };
}

const actions: WalletAction[] = [
  { kind: "transferToken", mint, recipient: wallet, amount: 5_000_000n, decimals: 6, reference: mint },
  { kind: "transferSol", recipient: wallet, lamports: 1n, reference: null },
  { kind: "addPasskey", passkey: { pubkey: new Uint8Array(33).fill(2), credentialIdHash: new Uint8Array(32).fill(1) } },
  { kind: "removePasskey", pubkey: new Uint8Array(33).fill(3) },
  { kind: "approve", tokenAccount: mint, delegate: wallet, amount: 9n, decimals: 6 },
  { kind: "revoke", tokenAccount: mint },
  { kind: "addAgent", agent: mint, limits: { mints: [{ mint, maxPerPayment: 1n, dailyCap: 2n }], recipients: [wallet], expiresAt: 99n } },
  { kind: "updateAgentLimits", agent: mint, limits: { mints: [{ mint, maxPerPayment: 1n, dailyCap: 2n }], recipients: [], expiresAt: 99n } },
  { kind: "revokeAgent", agent: mint },
  { kind: "registerAlias", handle: "maria" },
  { kind: "releaseAlias", handle: "maria" },
  { kind: "setPolicy", threshold: 2, solDailyAllowance: 7n, allowances: [{ mint, amount: 3n }] },
  { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [] },
];

test("every action survives the borsh round trip", () => {
  for (const a of actions) assert.deepEqual(encodeAction(decodeAction(encodeAction(a))), encodeAction(a), a.kind);
  assert.throws(() => decodeAction(Uint8Array.of(12)));
  assert.throws(() => decodeAction(concat(encodeAction(actions[5]!), Uint8Array.of(0))));
});

test("a request round-trips through the URL fragment and verifies", async () => {
  const a = device();
  const b = device();
  const base: CosignRequest = { wallet, action: actions[0]!, nonce: 4n, expiresAt: 2_000_000_000n, accounts: { source: mint }, approvals: [], note: "rent" };
  const req = { ...base, approvals: [await sign(a, base)] };
  const url = cosignUrl("https://wallet.niaraglobal.com", req);
  assert.ok(url.startsWith("https://wallet.niaraglobal.com/cosign#"));
  assert.ok(!url.includes("?"), "nothing in the query string");
  const back = decodeCosign(new URL(url).hash);
  assert.equal(encodeCosign(back), encodeCosign(req));
  assert.ok(back.accounts.source!.equals(mint));
  const view = { passkeys: [{ pubkey: a.pubkey }, { pubkey: b.pubkey }], nonce: 4n };
  await verifyCosign(back, view, { chainTag: DEVNET_CHAIN_TAG, nowSec: 1_900_000_000 });

  const bad = async (r: CosignRequest, v = view, now = 1_900_000_000) =>
    assert.rejects(verifyCosign(r, v, { chainTag: DEVNET_CHAIN_TAG, nowSec: now }), CosignError);
  await bad(back, view, 2_000_000_001); // expired
  await bad(back, { ...view, nonce: 5n }); // stale nonce
  await bad(back, { ...view, passkeys: [{ pubkey: b.pubkey }] }); // not a member
  await bad({ ...back, approvals: [back.approvals[0]!, back.approvals[0]!] }); // same device twice
  await bad({ ...back, action: actions[1]! }); // action swapped after signing
  await bad({ ...base, approvals: [await sign(a, base, { origin: "https://evil.example" })] });
  await bad({ ...base, approvals: [await sign(a, base, { flags: 0x01 })] });
  await bad({ ...base, approvals: [await sign(a, base, { action: actions[1]! })] });
  const forged = await sign(a, base);
  forged.assertion.signature = (await sign(b, base)).assertion.signature;
  await bad({ ...base, approvals: [forged] });
});

test("an agent's proposal keeps its origin through the link: every device signs it, and it cannot be dropped or swapped (W7j)", async () => {
  const a = device();
  const b = device();
  const agent = Keypair.generate().publicKey;
  const base: CosignRequest = { wallet, action: actions[0]!, nonce: 4n, expiresAt: 2_000_000_000n, accounts: { source: mint }, approvals: [], note: "", origin: agent };
  const req = { ...base, approvals: [await sign(a, base)] };
  const back = decodeCosign(new URL(cosignUrl("https://wallet.niaraglobal.com", req)).hash);
  assert.ok(back.origin?.equals(agent), "the origin travels in the link");
  const view = { passkeys: [{ pubkey: a.pubkey }, { pubkey: b.pubkey }], nonce: 4n };
  await verifyCosign(back, view, { chainTag: DEVNET_CHAIN_TAG, nowSec: 1_900_000_000 });
  const bad = (r: CosignRequest) => assert.rejects(verifyCosign(r, view, { chainTag: DEVNET_CHAIN_TAG, nowSec: 1_900_000_000 }), CosignError);
  await bad({ ...back, origin: null }); // the origin removed after signing
  await bad({ ...back, origin: Keypair.generate().publicKey }); // another agent named
  await bad({ ...base, approvals: [await sign(a, base, { agent: null })] }); // signed as a plain owner request
  // A plain owner request has no origin field in its link.
  const plain: CosignRequest = { ...base, origin: null };
  const p = decodeCosign(new URL(cosignUrl("https://wallet.niaraglobal.com", { ...plain, approvals: [await sign(a, plain)] })).hash);
  assert.equal(p.origin ?? null, null);
  await verifyCosign(p, view, { chainTag: DEVNET_CHAIN_TAG, nowSec: 1_900_000_000 });
});

test("malformed links are refused", () => {
  for (const f of ["", "#", "#%%%", `#${toBase64Url(new TextEncoder().encode('{"v":2}'))}`, "#" + "A".repeat(7000)]) {
    assert.throws(() => decodeCosign(f), CosignError);
  }
});

test("WhatsApp share link uses the official wa.me text URL", () => {
  const u = whatsappShareUrl("Approve: https://x.test/cosign#abc");
  assert.equal(u, "https://wa.me/?text=Approve%3A%20https%3A%2F%2Fx.test%2Fcosign%23abc");
});
