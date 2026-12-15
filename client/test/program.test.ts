import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  agentPayChargeIx,
  agentTransferIx,
  aliasPda,
  anchorDiscriminator,
  chargePda,
  closeChargeSessionIx,
  createChargeIx,
  payChargeIx,
  revokeChargeIx,
  createWalletIx,
  encodeAction,
  executeIx,
  executePayloadHash,
  initConfigIx,
  normalizeHandle,
  PLANNED_RELYING_PARTIES,
  PROGRAM_ID,
  relyingParty,
  validateChainTag,
  updateConfigIx,
  walletPda,
  type WalletAction,
} from "../src/program.ts";
import { MAX_RELYING_PARTIES, allowanceLeft, configPda, validateRelyingParties, deviceHistoryPda, expireDelegationIx, requiredApprovals, validatePolicy, type ApprovalPolicy } from "../src/program.ts";
import { assertionMessage, clientDataArg, ownerInstructions, secp256r1Instruction } from "../src/webauthn.ts";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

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
const VECTOR_POLICY: WalletAction = {
  kind: "setPolicy",
  threshold: 2,
  solDailyAllowance: 1_000_000_000n,
  allowances: [{ mint: key(1), amount: 500_000_000n }],
};
const VECTOR_POLICY_HASH = "05d4f7d65df75229a8a9dce414c154f5ca7d795705d2343c18fd8434f1018480";
const VECTOR_EXPIRES = 1_795_781_100n;
const VECTOR_TRANSFER_HASH = "db992b5396eb60e305d0d82fe6c02eb36a9109621d2cd7bd5b5ca5bad464779d";
const VECTOR_AGENT_HASH = "7a7de30763fab2e843e3e239f0f3ad2264e414456d765ad7b33731cc5f7b7858";
const VECTOR_TRANSFER_MAINNET_HASH = "f5485271f0382ec2f211e47f9428a437ad1bb859c7ba95d875b897aef186afe7";
/** The transfer proposed by agent key(4) (execute_proposal, W7j): the agent is part of the challenge. */
const VECTOR_PROPOSAL_HASH = "e2be7b25582f103d250572cd7fa205016cbd58cde0e6f3c5b84a40ed9c282543";

test("payload hash vectors match the Rust program", async () => {
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_TRANSFER, 5n, VECTOR_EXPIRES)), VECTOR_TRANSFER_HASH);
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_AGENT, 0n, VECTOR_EXPIRES)), VECTOR_AGENT_HASH);
  assert.equal(hex(await executePayloadHash("solana:mainnet", VECTOR_WALLET, VECTOR_TRANSFER, 5n, VECTOR_EXPIRES)), VECTOR_TRANSFER_MAINNET_HASH);
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_POLICY, 3n, VECTOR_EXPIRES)), VECTOR_POLICY_HASH);
  assert.equal(hex(await executePayloadHash("solana:devnet", VECTOR_WALLET, VECTOR_TRANSFER, 5n, VECTOR_EXPIRES, PROGRAM_ID, key(4))), VECTOR_PROPOSAL_HASH);
});

test("required approvals follow the program's rules", () => {
  const mint = key(1);
  const now = 20_000 * 86_400 + 100;
  // Spent 100 seconds ago (single-approval spends count for 24 hours).
  const at = BigInt(now - 100);
  const p: ApprovalPolicy = {
    passkeys: 2,
    approvalThreshold: 2,
    solDailyAllowance: 1_000n,
    solWindow: [{ at, amount: 400n }],
    allowances: [{ mint, amount: 500n, window: [{ at, amount: 200n }] }],
  };
  const sol = (lamports: bigint): WalletAction => ({ kind: "transferSol", recipient: key(2), lamports });
  const tok = (m: PublicKey, amount: bigint): WalletAction => ({ kind: "transferToken", mint: m, recipient: key(2), amount, decimals: 6 });
  // What is left in the last 24 hours: 600 lamports, 300 tokens.
  assert.equal(requiredApprovals(p, sol(600n), now), 1);
  assert.equal(requiredApprovals(p, sol(601n), now), 2);
  assert.equal(requiredApprovals(p, tok(mint, 300n), now), 1);
  assert.equal(requiredApprovals(p, tok(mint, 301n), now), 2);
  // No allowance for this mint: every transfer needs the threshold.
  assert.equal(requiredApprovals(p, tok(key(9), 1n), now), 2);
  // Still counted one second before 24 hours have passed; released at 24 hours.
  assert.equal(requiredApprovals(p, tok(mint, 301n), Number(at) + 86_399), 2);
  assert.equal(requiredApprovals(p, tok(mint, 500n), Number(at) + 86_400), 1);
  assert.equal(requiredApprovals(p, tok(mint, 500n), now + 86_400), 1);
  // W7j: midnight resets nothing. A spend at 23:59 still counts at 00:01 (a UTC-day counter let the full
  // allowance be spent again there).
  const lastMinute = BigInt(20_000 * 86_400 + 86_340);
  const late: ApprovalPolicy = { ...p, solWindow: [], allowances: [{ mint, amount: 500n, window: [{ at: lastMinute, amount: 500n }] }] };
  assert.equal(requiredApprovals(late, tok(mint, 1n), 20_001 * 86_400 + 60), 2);
  assert.equal(allowanceLeft(late, mint, 20_001 * 86_400 + 60).nextRelease, Number(lastMinute) + 86_400);
  assert.equal(requiredApprovals(late, tok(mint, 500n), Number(lastMinute) + 86_400), 1);
  for (const a of [
    { kind: "addPasskey", passkey: { pubkey: new Uint8Array(33), credentialIdHash: new Uint8Array(32) } },
    { kind: "removePasskey", pubkey: new Uint8Array(33) },
    { kind: "approve", tokenAccount: key(3), delegate: key(4), amount: 1n, decimals: 6 },
    VECTOR_POLICY,
    VECTOR_AGENT,
  ] as WalletAction[]) {
    assert.equal(requiredApprovals(p, a, now), 2, a.kind);
  }
  for (const a of [{ kind: "revoke", tokenAccount: key(3) }, { kind: "revokeAgent", agent: key(3) }, { kind: "registerAlias", handle: "maria" }] as WalletAction[]) {
    assert.equal(requiredApprovals(p, a, now), 1, a.kind);
  }
  // Threshold 1: everything needs one.
  assert.equal(requiredApprovals({ ...p, approvalThreshold: 1 }, sol(10n ** 12n), now), 1);
  assert.throws(() => validatePolicy(1, VECTOR_POLICY as Extract<WalletAction, { kind: "setPolicy" }>));
  validatePolicy(2, VECTOR_POLICY as Extract<WalletAction, { kind: "setPolicy" }>);
  validatePolicy(2, { kind: "setPolicy", threshold: 2, solDailyAllowance: 0n, allowances: [] });
  assert.throws(() => validatePolicy(2, { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [{ mint, amount: 0n }] }));
  assert.throws(() =>
    validatePolicy(2, { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [{ mint, amount: 1n }, { mint, amount: 2n }] }),
  );
});

test("clientDataJSON is sent compactly only when the program can rebuild it", () => {
  const enc = new TextEncoder();
  const chal = "A".repeat(43);
  const origins = ["http://localhost:3000", "https://wallet.niaraglobal.com"];
  const chrome = enc.encode(`{"type":"webauthn.get","challenge":"${chal}","origin":"https://wallet.niaraglobal.com","crossOrigin":false}`);
  assert.deepEqual(clientDataArg(chrome, origins), { compact: { origin: 1, rest: enc.encode("}") } });
  const extra = enc.encode(`{"type":"webauthn.get","challenge":"${chal}","origin":"http://localhost:3000","crossOrigin":false,"other_keys_can_be_added_here":"x"}`);
  assert.deepEqual(clientDataArg(extra, origins), { compact: { origin: 0, rest: enc.encode(',"other_keys_can_be_added_here":"x"}') } });
  // Unknown origin, other member order, no crossOrigin: raw.
  for (const raw of [
    `{"type":"webauthn.get","challenge":"${chal}","origin":"https://other.example","crossOrigin":false}`,
    `{"challenge":"${chal}","type":"webauthn.get","origin":"http://localhost:3000","crossOrigin":false}`,
    `{"type":"webauthn.get","challenge":"${chal}","origin":"http://localhost:3000"}`,
  ]) {
    assert.deepEqual(clientDataArg(enc.encode(raw), origins), { raw: enc.encode(raw) });
  }
  assert.deepEqual(clientDataArg(chrome), { raw: chrome });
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
  const ix = secp256r1Instruction([{ pubkey: pk, signature: sig, message: msg }]);
  const d = new Uint8Array(ix.data);
  const u16 = (i: number) => d[i]! | (d[i + 1]! << 8);
  assert.equal(d[0], 1);
  assert.deepEqual([u16(2), u16(4), u16(6), u16(8), u16(10), u16(12), u16(14)], [49, 0xffff, 16, 0xffff, 113, 69, 0xffff]);
  assert.equal(d.length, 113 + 69);
  assert.equal(ix.keys.length, 0);
  // High-S is refused before it reaches the chain.
  const high = new Uint8Array(64).fill(0xff);
  assert.throws(() => secp256r1Instruction([{ pubkey: pk, signature: high, message: msg }]));
});

test("precompile layout: several signatures, identical messages stored once", async () => {
  const pk = (n: number) => new Uint8Array(33).fill(n);
  const sig = new Uint8Array(64).fill(1);
  const m1 = await assertionMessage(new Uint8Array(37), new TextEncoder().encode("{}"));
  const m2 = await assertionMessage(new Uint8Array(37).fill(9), new TextEncoder().encode("{}"));
  const ix = secp256r1Instruction([
    { pubkey: pk(2), signature: sig, message: m1 },
    { pubkey: pk(3), signature: sig, message: m2 },
    { pubkey: pk(4), signature: sig, message: m1 },
  ]);
  const d = new Uint8Array(ix.data);
  const u16 = (i: number) => d[i]! | (d[i + 1]! << 8);
  assert.equal(d[0], 3);
  const keys = 2 + 3 * 14;
  const msgs = keys + 3 * 97;
  const off = (i: number) => [0, 2, 4, 6, 8, 10, 12].map((j) => u16(2 + 14 * i + j));
  assert.deepEqual(off(0), [keys + 33, 0xffff, keys, 0xffff, msgs, 69, 0xffff]);
  assert.deepEqual(off(1), [keys + 97 + 33, 0xffff, keys + 97, 0xffff, msgs + 69, 69, 0xffff]);
  assert.deepEqual(off(2), [keys + 194 + 33, 0xffff, keys + 194, 0xffff, msgs, 69, 0xffff]);
  assert.equal(d.length, msgs + 2 * 69);
  assert.deepEqual(d.subarray(keys + 97, keys + 97 + 33), pk(3));
  assert.throws(() => secp256r1Instruction([]));
  assert.throws(() => secp256r1Instruction(Array(5).fill({ pubkey: pk(2), signature: sig, message: m1 })));
});

test("a 2-of-2 token payment fits in one transaction", async () => {
  // Worst realistic case: distinct authenticatorData, both clientDataJSON
  // with Chrome's extra member, a Solana Pay reference, the recipient's
  // token account created in the same transaction, the relayer as payer.
  const enc = new TextEncoder();
  const origin = "https://wallet.niaraglobal.com";
  const payer = Keypair.generate();
  const cdj = (n: number) =>
    enc.encode(
      `{"type":"webauthn.get","challenge":"${"B".repeat(43)}","origin":"${origin}","crossOrigin":false` +
        (n ? `,"other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}` : "}"),
    );
  const der = Uint8Array.from(Buffer.from("3044022001010101010101010101010101010101010101010101010101010101010101010220" + "01".repeat(32), "hex"));
  const approval = (n: number, extra: number) => ({
    passkeyPubkey: new Uint8Array(33).fill(n + 2),
    assertion: { authenticatorData: new Uint8Array(37).fill(n + 1), clientDataJSON: cdj(extra), signature: der },
  });
  for (const [x0, x1] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
  const action: WalletAction = { kind: "transferToken", mint: key(20), recipient: key(21), amount: 10n ** 9n, decimals: 6, reference: key(22) };
  const [pre, exec] = await ownerInstructions({
    payer: payer.publicKey,
    wallet: key(23),
    action,
    nonce: 1n,
    expiresAt: 2n,
    approvals: [approval(0, x0), approval(1, x1)],
    origins: ["http://localhost:3000", origin],
    accounts: { source: key(24), destination: key(25), tokenProgram: key(26) },
  });
  const ata = { programId: key(27), keys: [payer.publicKey, key(25), key(21), key(20), SystemProgram.programId, key(26)].map((k, i) => ({ pubkey: k, isSigner: i === 0, isWritable: i < 2 })), data: Buffer.from([1]) };
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: key(28).toBase58(), instructions: [ata, pre, exec] }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  let size = Infinity;
  try {
    size = tx.serialize().length;
  } catch {
    // web3.js refuses to serialize past the packet size
  }
  assert.ok(size <= 1232, `2-of-2 payment (extra members ${x0}/${x1}) is over 1232 bytes`);
  }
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
      case "setPolicy":
        return {
          SetPolicy: {
            threshold: a.threshold,
            sol_daily_allowance: new BN(a.solDailyAllowance.toString()),
            allowances: a.allowances.map((h) => ({ mint: h.mint, amount: new BN(h.amount.toString()) })),
          },
        };
      case "createCharge":
        return { CreateCharge: { reference: a.reference, mint: a.mint, amount: new BN(a.amount.toString()), label_hash: Array.from(a.labelHash) } };
      case "revokeCharge":
        return { RevokeCharge: { reference: a.reference } };
      case "payCharge":
        return { PayCharge: { recipient: a.recipient, reference: a.reference, mint: a.mint, amount: new BN(a.amount.toString()) } };
      case "openChargeSession":
        return { OpenChargeSession: { session_key: Array.from(a.sessionKey), expires_at: new BN(a.expiresAt.toString()) } };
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
    VECTOR_POLICY,
    { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [] },
    { kind: "createCharge", reference: key(20), mint: key(21), amount: 2_500_000n, labelHash: new Uint8Array(32).fill(7) },
    { kind: "revokeCharge", reference: key(20) },
    { kind: "payCharge", recipient: key(22), reference: key(20), mint: key(21), amount: 2_500_000n },
    { kind: "openChargeSession", sessionKey: new Uint8Array(33).fill(2), expiresAt: 1_800_000_000n },
  ];
  for (const a of actions) {
    const ours = await executeIx({
      payer: key(9),
      wallet: VECTOR_WALLET,
      action: a,
      nonce: 5n,
      expiresAt: VECTOR_EXPIRES,
      clientData: [{ raw: new TextEncoder().encode("{}") }, { compact: { origin: 1, rest: new TextEncoder().encode("}") } }, { same: 0 }],
      accounts: { source: key(10), destination: key(11), tokenProgram: key(12), rentPayer: key(13) },
    });
    const theirs = coder.instruction.encode("execute", {
      action: toAnchor(a),
      nonce: new BN(5),
      expires_at: new BN(VECTOR_EXPIRES.toString()),
      client_data: [{ Raw: { 0: Buffer.from("{}") } }, { Compact: { origin: 1, rest: Buffer.from("}") } }, { Same: { 0: 0 } }],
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
  // update_config: the admin pays any growth of the config, through the system program.
  assert.deepEqual(
    uc.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [[key(1).toBase58(), true, true], [configPda().toBase58(), false, true], [SystemProgram.programId.toBase58(), false, false]],
  );
  // Unique on the (rpId, origin) pair: one origin with two rpIds is accepted, the same pair twice is not.
  const t1 = await relyingParty("wallet.niaraglobal.com", "https://wallet.niaraglobal.com");
  assert.equal(validateRelyingParties([...rps, t1]).length, 3);
  assert.throws(() => validateRelyingParties([...rps, t1, t1]), /duplicate pair/);
  const many = await Promise.all(Array.from({ length: MAX_RELYING_PARTIES + 1 }, (_, i) => relyingParty("niaraglobal.com", `https://${i}.test`)));
  assert.equal(validateRelyingParties(many.slice(0, MAX_RELYING_PARTIES)).length, 8);
  assert.throws(() => validateRelyingParties(many), /1 to 8 relying parties/);
  const ex = await executeIx({
    payer: key(9), wallet: key(8), action: { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [] },
    nonce: 0n, expiresAt: 0n, clientData: [{ raw: new Uint8Array() }],
  });
  // addPasskey / removePasskey carry the wallet's device history (spec §7) as their one action account.
  const exAdd = await executeIx({
    payer: key(9), wallet: key(8), action: { kind: "addPasskey", passkey: { pubkey: pk, credentialIdHash: new Uint8Array(32) } },
    nonce: 0n, expiresAt: 0n, clientData: [{ raw: new Uint8Array() }],
  });
  assert.ok(exAdd.keys.at(-1)!.pubkey.equals(deviceHistoryPda(key(8))) && exAdd.keys.at(-1)!.isWritable);
  const xd = await expireDelegationIx({ delegation: key(1), wallet: key(2), tokenAccount: key(3), rentPayer: key(4), tokenProgram: key(5) });
  assert.equal(hex(xd.data), hex(coder.instruction.encode("expire_delegation", {})));

  const cc = await createChargeIx({ payer: key(1), signer: key(2), wallet: key(3), authority: key(4), reference: key(5), mint: key(6), amount: 7n, labelHash: new Uint8Array(32).fill(8) });
  assert.equal(hex(cc.data), hex(coder.instruction.encode("create_charge", { amount: new BN(7), label_hash: Array(32).fill(8) })));
  assert.ok(cc.keys[5]!.pubkey.equals(chargePda(key(3), key(5))));
  const rc = await revokeChargeIx({ signer: key(1), wallet: key(3), authority: key(4), reference: key(5), rentPayer: key(9) });
  assert.equal(hex(rc.data), hex(coder.instruction.encode("revoke_charge", {})));
  const pc = await payChargeIx({ payer: key(1), wallet: key(3), reference: key(5), rentPayer: key(9), mint: key(6), source: key(10), destination: key(11), tokenProgram: key(12), amount: 7n });
  assert.equal(hex(pc.data), hex(coder.instruction.encode("pay_charge", { amount: new BN(7) })));
  const apc = await agentPayChargeIx({ agent: key(1), payerWallet: key(2), wallet: key(3), reference: key(5), rentPayer: key(9), mint: key(6), source: key(10), destination: key(11), tokenProgram: key(12), amount: 7n });
  assert.equal(hex(apc.data), hex(coder.instruction.encode("agent_pay_charge", { amount: new BN(7) })));
  const cs = await closeChargeSessionIx({ session: key(1), wallet: key(2), rentPayer: key(3) });
  assert.equal(hex(cs.data), hex(coder.instruction.encode("close_charge_session", {})));
  // Event discriminators match the IDL (Charge and ChargeSession are read unchecked, so not in its accounts).
  for (const name of ["ChargePaid", "ChargeRevoked", "ChargeCreated", "ChargeSessionOpened", "DelegationApproved", "DelegationRevoked"]) {
    const want = (idl.events as { name: string; discriminator: number[] }[]).find((x) => x.name === name)!.discriminator;
    assert.deepEqual(Array.from(await anchorDiscriminator("event", name)), want, name);
  }

  // Account order, signer and writable flags match the IDL for every instruction.
  type IdlAcc = { name: string; writable?: boolean; signer?: boolean; address?: string };
  for (const [name, built] of [["agent_transfer", at], ["create_wallet", cw], ["init_config", ic], ["update_config", uc], ["execute", ex], ["create_charge", cc], ["revoke_charge", rc], ["pay_charge", pc], ["agent_pay_charge", apc], ["close_charge_session", cs], ["expire_delegation", xd]] as const) {
    const accs: IdlAcc[] = idl.instructions.find((i: { name: string }) => i.name === name).accounts;
    assert.equal(built.keys.length, accs.length, name); // setPolicy has no remaining accounts
    accs.forEach((acc, i) => {
      assert.equal(built.keys[i]!.isWritable, !!acc.writable, `${name}.${acc.name} writable`);
      assert.equal(built.keys[i]!.isSigner, !!acc.signer, `${name}.${acc.name} signer`);
      if (acc.address) assert.equal(built.keys[i]!.pubkey.toBase58(), acc.address, `${name}.${acc.name} address`);
    });
  }
});
