// W7j task A: which refused requests earn a retry turn (owner-turn.ts). Only the owner's own request
// that lost the nonce race: every precompile key is a passkey of the wallet, every signature
// verifies, each clientDataJSON signs this request's own action, nonce and expiry; not expired; nonce
// below the wallet's; and each signed request earns at most one turn, never after the relayer sent it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { p256 } from "@noble/curves/nist";
import { Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { concat, toBase64Url } from "../src/lib/bytes.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, executePayloadHash, ownerInstructions, sha256, type WalletAction } from "../src/lib/niara.ts";
import { behindMinContextSlot, firstTurnOf, ownersRefusedRequest, parseOwnerRequest, rememberSent } from "../src/lib/server/owner-turn.ts";

const ORIGINS = ["https://wallet.niaraglobal.com", "http://localhost:3000"];
const wallet = Keypair.generate().publicKey;
const payer = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const action: WalletAction = { kind: "transferToken", mint, recipient: payer, amount: 3_000_000n, decimals: 6, reference: null };
const accounts = { source: mint, destination: mint, tokenProgram: mint, mint };

function device() {
  const sk = p256.utils.randomPrivateKey();
  return { sk, pubkey: p256.getPublicKey(sk, true) };
}

async function assertion(d: ReturnType<typeof device>, a: WalletAction, nonce: bigint, expiresAt: bigint, opts: { origin?: string; flags?: number; extra?: string; agent?: PublicKey } = {}) {
  const challenge = toBase64Url(await executePayloadHash(DEVNET_CHAIN_TAG, wallet, a, nonce, expiresAt, PROGRAM_ID, opts.agent ?? null));
  const json = `{"type":"webauthn.get","challenge":"${challenge}","origin":"${opts.origin ?? ORIGINS[1]}","crossOrigin":false${opts.extra ?? ""}}`;
  const clientDataJSON = new TextEncoder().encode(json);
  const authenticatorData = concat(await sha256(new TextEncoder().encode("localhost")), Uint8Array.of(opts.flags ?? 0x05, 0, 0, 0, 1));
  const digest = await sha256(concat(authenticatorData, await sha256(clientDataJSON)));
  const signature = p256.sign(digest, d.sk, { prehash: false }).toDERRawBytes();
  return { passkeyPubkey: d.pubkey, assertion: { authenticatorData, clientDataJSON, signature } };
}

async function request(signers: Awaited<ReturnType<typeof assertion>>[], over: { nonce?: bigint; expiresAt?: bigint; origins?: string[]; agent?: PublicKey } = {}): Promise<TransactionInstruction[]> {
  return ownerInstructions({ payer, wallet, action, nonce: over.nonce ?? 4n, expiresAt: over.expiresAt ?? 2_000_000_000n, approvals: signers, origins: over.origins ?? ORIGINS, accounts, origin: over.agent ?? null });
}

const NOW = 1_900_000_000;

test("the owner's own refused request earns a turn: compact and raw clientDataJSON, one and two passkeys", async () => {
  const a = device();
  const b = device();
  for (const origins of [ORIGINS, []]) {
    const ixs = await request([await assertion(a, action, 4n, 2_000_000_000n)], { origins });
    const req = await parseOwnerRequest(ixs, ORIGINS);
    assert.ok(req, "parsed");
    assert.equal(req!.nonce, 4n);
    assert.equal(req!.expiresAt, 2_000_000_000n);
    assert.ok(req!.wallet.equals(wallet));
    assert.equal(await ownersRefusedRequest(req!, [a.pubkey, b.pubkey], 5n, NOW), true);
  }
  // Two devices, the second clientDataJSON identical to the first (encoded as Same(0)).
  const two = await request([await assertion(a, action, 4n, 2_000_000_000n), await assertion(b, action, 4n, 2_000_000_000n)]);
  const req2 = await parseOwnerRequest(two, ORIGINS);
  assert.equal(req2?.signers.length, 2);
  assert.equal(await ownersRefusedRequest(req2!, [a.pubkey, b.pubkey], 5n, NOW), true);
});

test("an agent's proposal the owner approved (execute_proposal, W7j) earns a turn the same way, checked with the agent in the challenge", async () => {
  const a = device();
  const agent = Keypair.generate().publicKey;
  const ixs = await request([await assertion(a, action, 4n, 2_000_000_000n, { agent })], { agent });
  const req = await parseOwnerRequest(ixs, ORIGINS);
  assert.ok(req, "parsed");
  assert.equal(await ownersRefusedRequest(req!, [a.pubkey], 5n, NOW), true);
  // Signed as a plain owner request but sent as a proposal (or for another agent): the signature does not verify.
  const plainSig = await request([await assertion(a, action, 4n, 2_000_000_000n)], { agent });
  assert.equal(await ownersRefusedRequest((await parseOwnerRequest(plainSig, ORIGINS))!, [a.pubkey], 5n, NOW), false);
  const otherAgent = await request([await assertion(a, action, 4n, 2_000_000_000n, { agent: Keypair.generate().publicKey })], { agent });
  assert.equal(await ownersRefusedRequest((await parseOwnerRequest(otherAgent, ORIGINS))!, [a.pubkey], 5n, NOW), false);
});

test("no turn: a key not on the wallet, a nonce not below the wallet's, an expired request, no user verification", async () => {
  const a = device();
  const stranger = device();
  const req = (await parseOwnerRequest(await request([await assertion(a, action, 4n, 2_000_000_000n)]), ORIGINS))!;
  assert.equal(await ownersRefusedRequest(req, [stranger.pubkey], 5n, NOW), false, "not a passkey of the wallet");
  assert.equal(await ownersRefusedRequest(req, [a.pubkey], 4n, NOW), false, "not stale: the nonce is the wallet's");
  assert.equal(await ownersRefusedRequest(req, [a.pubkey], 5n, 2_000_000_001), false, "expired");
  const noUv = (await parseOwnerRequest(await request([await assertion(a, action, 4n, 2_000_000_000n, { flags: 0x01 })]), ORIGINS))!;
  assert.equal(await ownersRefusedRequest(noUv, [a.pubkey], 5n, NOW), false, "user not verified");
});

test("no turn for a signature moved onto other terms: another expiry, another nonce, another action, a forged signature", async () => {
  const a = device();
  const signed = await assertion(a, action, 4n, 2_000_000_000n);
  // A copy of a real signature (e.g. from the chain) on an execute with a fresh expiry or another nonce.
  for (const over of [{ expiresAt: 2_100_000_000n }, { nonce: 3n }]) {
    const req = (await parseOwnerRequest(await request([signed], over), ORIGINS))!;
    assert.equal(await ownersRefusedRequest(req, [a.pubkey], 5n, NOW), false, JSON.stringify(over, (_, v) => (typeof v === "bigint" ? String(v) : v)));
  }
  const other = await ownerInstructions({ payer, wallet, action: { ...action, amount: 1n }, nonce: 4n, expiresAt: 2_000_000_000n, approvals: [signed], origins: ORIGINS, accounts });
  assert.equal(await ownersRefusedRequest((await parseOwnerRequest(other, ORIGINS))!, [a.pubkey], 5n, NOW), false, "another action");
  // A signature byte flipped in the precompile.
  const ixs = await request([signed], { origins: [] });
  const pre = ixs[0]!;
  const data = Uint8Array.from(pre.data);
  data[2 + 14 + 33 + 5]! ^= 1; // inside the signature (after the offsets and the key)
  (pre as { data: Buffer }).data = Buffer.from(data);
  const forged = (await parseOwnerRequest(ixs, ORIGINS))!;
  assert.equal(await ownersRefusedRequest(forged, [a.pubkey], 5n, NOW), false, "bad signature");
});

test("malformed or missing owner requests parse to null", async () => {
  const a = device();
  const ixs = await request([await assertion(a, action, 4n, 2_000_000_000n)]);
  assert.equal(await parseOwnerRequest([ixs[1]!], ORIGINS), null, "no precompile");
  assert.equal(await parseOwnerRequest([ixs[0]!], ORIGINS), null, "no execute");
  const exec = ixs[1]!;
  (exec as { data: Buffer }).data = Buffer.concat([exec.data, Buffer.from([0])]);
  assert.equal(await parseOwnerRequest(ixs, ORIGINS), null, "trailing bytes");
  const compact = await request([await assertion(a, action, 4n, 2_000_000_000n)]);
  assert.equal(await parseOwnerRequest(compact, []), null, "a compact origin the config does not have");
});

test("each signed request earns at most one turn, and none once the relayer sent it", async () => {
  const a = device();
  const r1 = (await parseOwnerRequest(await request([await assertion(a, action, 4n, 2_000_000_000n)]), ORIGINS))!;
  assert.equal(await firstTurnOf(r1), true);
  assert.equal(await firstTurnOf(r1), false, "a second refusal of the same signed request");
  const r2 = (await parseOwnerRequest(await request([await assertion(a, action, 6n, 2_000_000_000n)], { nonce: 6n }), ORIGINS))!;
  assert.equal(await rememberSent(r2), true);
  assert.equal(await firstTurnOf(r2), false, "a request the relayer sent (a copy from the chain)");
});

test("an RPC node behind the slot asked for is recognised (the read is asked again)", () => {
  assert.equal(behindMinContextSlot({ code: -32016, message: "Minimum context slot has not been reached" }), true);
  assert.equal(behindMinContextSlot(new Error("failed to get info about account: Minimum context slot has not been reached")), true);
  assert.equal(behindMinContextSlot(new Error("429 Too Many Requests")), false);
});
