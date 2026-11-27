import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  agentTransferIx,
  aliasPda,
  createWalletIx,
  encodeAction,
  executeIx,
  executePayloadHash,
  initConfigIx,
  normalizeHandle,
  PLANNED_RELYING_PARTIES,
  relyingParty,
  validateChainTag,
  updateConfigIx,
  walletPda,
  type WalletAction,
} from "../src/program.ts";
import { assertionMessage, secp256r1Instruction } from "../src/webauthn.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));

// Shared with programs/niara_wallet/tests/test_config_wallet.rs
// (`payload_vectors_match_client`) and scripts/payload_vectors.py: same
// inputs, same hashes.
const VECTOR_WALLET = key(7);
const VECTOR_TRANSFER: WalletAction = {
  kind: "transferToken",
  mint: key(1),
  recipient: key(2),
  amount: 1_234_567n,
  decimals: 6,
  reference: key(3),
};
const VECTOR_AGENT: WalletAction = {
  kind: "addAgent",
  agent: key(4),
  limits: {
    mints: [{ mint: key(1), maxPerPayment: 100n, dailyCap: 250n }],
    recipients: [key(2)],
    expiresAt: 1_796_000_000n,
  },
};
const VECTOR_EXPIRES = 1_795_781_100n;
const VECTOR_TRANSFER_HASH = "db992b5396eb60e305d0d82fe6c02eb36a9109621d2cd7bd5b5ca5bad464779d";
const VECTOR_AGENT_HASH = "7a7de30763fab2e843e3e239f0f3ad2264e414456d765ad7b33731cc5f7b7858";
const VECTOR_TRANSFER_MAINNET_HASH = "f5485271f0382ec2f211e47f9428a437ad1bb859c7ba95d875b897aef186afe7";

test("payload hash vectors match the Rust program", async () => {
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_TRANSFER, 5n, VECTOR_EXPIRES)), VECTOR_TRANSFER_HASH);
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_AGENT, 0n, VECTOR_EXPIRES)), VECTOR_AGENT_HASH);
  assert.equal(hex(await executePayloadHash("solana:mainnet", VECTOR_WALLET, VECTOR_TRANSFER, 5n, VECTOR_EXPIRES)), VECTOR_TRANSFER_MAINNET_HASH);
});

test("chain tags are validated like the program does", () => {
  assert.equal(validateChainTag("solana:devnet"), "solana:devnet");
  assert.equal(validateChainTag("s".repeat(32)), "s".repeat(32));
  for (const bad of ["", "s".repeat(33), "solana devnet", "solana:dévnet", "solana:\ndevnet"]) {
    assert.throws(() => validateChainTag(bad));
  }
});

test("handles are lowercased and validated", async () => {
  assert.equal(normalizeHandle("MaRiA.s"), "maria.s");
  for (const bad of ["ab", "a".repeat(33), "a b", "ação", "a@b"]) assert.throws(() => normalizeHandle(bad));
  assert.ok((await aliasPda("Maria")).equals(await aliasPda("maria")));
});

test("precompile layout: one inline signature", async () => {
  const pk = new Uint8Array(33).fill(2);
  const sig = new Uint8Array(64).fill(1);
  const msg = await assertionMessage(new Uint8Array(37), new TextEncoder().encode("{}"));
  const ix = secp256r1Instruction(pk, sig, msg);
  const d = new Uint8Array(ix.data);
  const u16 = (i: number) => d[i]! | (d[i + 1]! << 8);
  assert.equal(d[0], 1);
  assert.deepEqual([u16(2), u16(4), u16(6), u16(8), u16(10), u16(12), u16(14)], [49, 0xffff, 16, 0xffff, 113, 69, 0xffff]);
  assert.equal(d.length, 113 + 69);
  assert.equal(ix.keys.length, 0);
  // High-S is refused before it reaches the chain.
  const high = new Uint8Array(64).fill(0xff);
  assert.throws(() => secp256r1Instruction(pk, high, msg));
});

// Cross-check against Anchor's own coder when the IDL is available.
const IDL_PATH = new URL("../idl/niara_wallet.json", import.meta.url);
test("instruction data matches Anchor's IDL coder", { skip: !existsSync(IDL_PATH) && "no IDL" }, async () => {
  const anchor = await import("@anchor-lang/core");
  const idl = JSON.parse(readFileSync(IDL_PATH, "utf8"));
  const coder = new anchor.BorshCoder(idl);
  const BN = (await import("bn.js")).default;

  const toAnchor = (a: WalletAction): unknown => {
    switch (a.kind) {
      case "transferToken":
        return { TransferToken: { mint: a.mint, recipient: a.recipient, amount: new BN(a.amount.toString()), decimals: a.decimals, reference: a.reference ?? null } };
      case "addAgent":
        return {
          AddAgent: {
            agent: a.agent,
            limits: {
              mints: a.limits.mints.map((m) => ({ mint: m.mint, max_per_payment: new BN(m.maxPerPayment.toString()), daily_cap: new BN(m.dailyCap.toString()) })),
              recipients: a.limits.recipients,
              expires_at: new BN(a.limits.expiresAt.toString()),
            },
          },
        };
      case "registerAlias":
        return { RegisterAlias: { handle: a.handle } };
      case "removePasskey":
        return { RemovePasskey: { pubkey: Array.from(a.pubkey) } };
      default:
        throw new Error("not mapped");
    }
  };
  const actions: WalletAction[] = [
    VECTOR_TRANSFER,
    { ...VECTOR_TRANSFER, reference: null } as WalletAction,
    VECTOR_AGENT,
    { kind: "registerAlias", handle: "maria" },
    { kind: "removePasskey", pubkey: new Uint8Array(33).fill(3) },
  ];
  for (const a of actions) {
    const ours = await executeIx({
      payer: key(9),
      wallet: VECTOR_WALLET,
      action: a,
      nonce: 5n,
      expiresAt: VECTOR_EXPIRES,
      assertion: { authenticatorData: new Uint8Array([1, 2, 3]), clientDataJSON: new TextEncoder().encode("{}") },
      accounts: { source: key(10), destination: key(11), tokenProgram: key(12) },
    });
    const theirs = coder.instruction.encode("execute", {
      action: toAnchor(a),
      nonce: new BN(5),
      expires_at: new BN(VECTOR_EXPIRES.toString()),
      webauthn: { authenticator_data: Buffer.from([1, 2, 3]), client_data_json: Buffer.from("{}") },
    });
    assert.equal(hex(ours.data), hex(theirs), a.kind);
    assert.equal(hex(encodeAction(a)), hex(coder.types.encode("WalletAction", toAnchor(a))), a.kind);
  }

  const pk = new Uint8Array(33).fill(2);
  const cw = await createWalletIx({ payer: key(9), passkey: { pubkey: pk, credentialIdHash: new Uint8Array(32).fill(5) } });
  assert.equal(hex(cw.data), hex(coder.instruction.encode("create_wallet", { pubkey: Array.from(pk), credential_id_hash: Array(32).fill(5) })));
  assert.ok(cw.keys[1]!.pubkey.equals(await walletPda(pk)));

  const at = await agentTransferIx({
    agent: key(1), wallet: key(2), mint: key(3), source: key(4), destination: key(5),
    recipient: key(6), reference: key(7), tokenProgram: key(8), amount: 42n,
  });
  assert.equal(hex(at.data), hex(coder.instruction.encode("agent_transfer", { amount: new BN(42), recipient: key(6) })));
  const rps = await Promise.all(PLANNED_RELYING_PARTIES.map((p) => relyingParty(p.rpId, p.origin)));
  const idlRps = rps.map((rp) => ({ rp_id_hash: Array.from(rp.rpIdHash), origin: rp.origin }));
  assert.equal(hex(rps[0]!.rpIdHash), "49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d9763"); // sha256("localhost")
  const ic = await initConfigIx({ admin: key(1), chainTag: "solana:devnet", relyingParties: rps });
  assert.equal(hex(ic.data), hex(coder.instruction.encode("init_config", { chain_tag: "solana:devnet", relying_parties: idlRps })));
  const uc = await updateConfigIx({ admin: key(1), relyingParties: rps, newAdmin: key(2) });
  assert.equal(hex(uc.data), hex(coder.instruction.encode("update_config", { relying_parties: idlRps, new_admin: key(2) })));
  await assert.rejects(initConfigIx({ admin: key(1), chainTag: "solana:devnet", relyingParties: [rps[0]!, rps[0]!] }));
  const ex = await executeIx({
    payer: key(9), wallet: key(8), action: { kind: "addPasskey", passkey: { pubkey: pk, credentialIdHash: new Uint8Array(32) } },
    nonce: 0n, expiresAt: 0n, assertion: { authenticatorData: new Uint8Array(), clientDataJSON: new Uint8Array() },
  });

  // Account order, signer and writable flags match the IDL for every instruction.
  type IdlAcc = { name: string; writable?: boolean; signer?: boolean; address?: string };
  for (const [name, built] of [["agent_transfer", at], ["create_wallet", cw], ["init_config", ic], ["update_config", uc], ["execute", ex]] as const) {
    const accs: IdlAcc[] = idl.instructions.find((i: { name: string }) => i.name === name).accounts;
    assert.equal(built.keys.length, accs.length, name); // addPasskey has no remaining accounts
    accs.forEach((acc, i) => {
      assert.equal(built.keys[i]!.isWritable, !!acc.writable, `${name}.${acc.name} writable`);
      assert.equal(built.keys[i]!.isSigner, !!acc.signer, `${name}.${acc.name} signer`);
      if (acc.address) assert.equal(built.keys[i]!.pubkey.toBase58(), acc.address, `${name}.${acc.name} address`);
    });
  }
});
