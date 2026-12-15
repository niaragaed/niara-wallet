import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { planRelay, RelayRejected, type PolicyContext } from "../src/lib/server/relay-policy.ts";
import { createAtaIdempotentIx } from "../src/lib/spl.ts";
import { COMPUTE_BUDGET_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/lib/config.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";
const USDT_MINT = defaultCurrency().mint;
import { agentPda, createChargeIx, createWalletIx, delegationPda, executeIx, expireDelegationIx, revokeChargeIx, secp256r1Instruction, walletPda, type WalletAction } from "../src/lib/niara.ts";

const relayer = Keypair.generate().publicKey;
const passkey = Uint8Array.from([2, ...new Uint8Array(32).fill(7)]);
const existingWallet = Keypair.generate().publicKey;

const ctx: PolicyContext = {
  relayer,
  isNiaraWallet: async (k) => k.equals(existingWallet),
};

function precompile(n = 1) {
  const sig = new Uint8Array(64);
  sig[31] = 1; // r = 1
  sig[63] = 1; // s = 1 (low-S)
  return secp256r1Instruction(
    Array.from({ length: n }, (_, i) => ({ pubkey: Uint8Array.from([2, ...new Uint8Array(32).fill(i + 7)]), signature: sig, message: new Uint8Array(37 + 32).fill(i) })),
  );
}

async function execute(action: WalletAction, wallet = existingWallet, payer = relayer, origin: PublicKey | null = null) {
  return executeIx({
    payer,
    wallet,
    origin,
    action,
    nonce: 0n,
    expiresAt: 0n,
    clientData: [{ raw: new Uint8Array(10) }],
    accounts: {
      source: Keypair.generate().publicKey,
      destination: Keypair.generate().publicKey,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      mint: USDT_MINT,
    },
  });
}

const sol: WalletAction = { kind: "transferSol", recipient: Keypair.generate().publicKey, lamports: 1n };

async function rejects(ixs: TransactionInstruction[], code: string) {
  await assert.rejects(planRelay(ixs, ctx), (e: unknown) => e instanceof RelayRejected && e.code === code);
}

test("the multi-signature precompile (2 to 4 approvals) is accepted, inline only", async () => {
  for (const n of [2, 3, 4]) await planRelay([precompile(n), await execute(sol)], ctx);
  const five = precompile(4);
  five.data[0] = 5;
  await rejects([five, await execute(sol)], "bad-precompile");
  const zero = precompile(1);
  zero.data[0] = 0;
  await rejects([zero, await execute(sol)], "bad-precompile");
  // The second signature's message points at another instruction.
  const external = precompile(2);
  external.data.writeUInt16LE(0, 2 + 14 + 12);
  await rejects([external, await execute(sol)], "bad-precompile");
  // Claims two signatures but carries the data of one.
  const short = precompile(1);
  short.data[0] = 2;
  await rejects([short, await execute(sol)], "bad-precompile");
  const policy = await planRelay([precompile(2), await execute({ kind: "setPolicy", threshold: 2, solDailyAllowance: 0n, allowances: [] })], ctx);
  assert.equal(policy.action, "setPolicy");
  assert.equal(policy.rentPaying, false);
});

test("create_wallet + its token account is accepted", async () => {
  const cw = await createWalletIx({ payer: relayer, passkey: { pubkey: passkey, credentialIdHash: new Uint8Array(32) } });
  const wallet = await walletPda(passkey);
  const ata = createAtaIdempotentIx({ payer: relayer, owner: wallet, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID });
  const plan = await planRelay([cw, ata], ctx);
  assert.equal(plan.kind, "create_wallet");
  assert.ok(plan.wallet.equals(wallet));
  assert.equal(plan.rentPaying, false);
  // The token account must come after the wallet it belongs to.
  await rejects([ata, cw], "bad-ata");
});

test("execute with exactly one precompile is accepted; rent-paying actions are flagged", async () => {
  const plan = await planRelay([precompile(), await execute(sol)], ctx);
  assert.equal(plan.kind, "execute");
  assert.equal(plan.action, "transferSol");
  assert.equal(plan.rentPaying, false);
  const alias = await planRelay([precompile(), await execute({ kind: "registerAlias", handle: "maria" })], ctx);
  assert.equal(alias.rentPaying, true);
  const agent = await planRelay(
    [
      precompile(),
      await execute({ kind: "addAgent", agent: Keypair.generate().publicKey, limits: { mints: [], recipients: [], expiresAt: 0n } }),
    ],
    ctx,
  );
  assert.equal(agent.rentPaying, true);
});

test("execute_proposal (W7j): relayed as the owner's request, with the named agent's policy, for a payment or a limits change only", async () => {
  const agent = Keypair.generate().publicKey;
  const plan = await planRelay([precompile(), await execute(sol, existingWallet, relayer, agent)], ctx);
  assert.deepEqual([plan.kind, plan.action, plan.rentPaying], ["execute", "transferSol", false]);
  assert.ok(plan.wallet.equals(existingWallet));
  const limits = await execute({ kind: "updateAgentLimits", agent, limits: { mints: [], recipients: [], expiresAt: 0n } }, existingWallet, relayer, agent);
  assert.equal((await planRelay([precompile(), limits], ctx)).action, "updateAgentLimits");
  // Anything an agent may not propose is refused before it reaches the program.
  for (const a of [
    { kind: "registerAlias", handle: "maria" },
    { kind: "addAgent", agent, limits: { mints: [], recipients: [], expiresAt: 0n } },
    { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [] },
  ] as WalletAction[]) {
    await rejects([precompile(), await execute(a, existingWallet, relayer, agent)], "bad-execute");
  }
  // The sixth account must be the policy of the agent named in the data, read only.
  const exec = await execute(sol, existingWallet, relayer, agent);
  const swap = (i: number, k: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }) =>
    new TransactionInstruction({ programId: exec.programId, keys: exec.keys.map((x, j) => (j === i ? k : x)), data: exec.data });
  await rejects([precompile(), swap(5, { pubkey: agentPda(existingWallet, Keypair.generate().publicKey), isSigner: false, isWritable: false })], "bad-accounts");
  await rejects([precompile(), swap(5, { ...exec.keys[5]!, isWritable: true })], "bad-accounts");
  await rejects([precompile(), new TransactionInstruction({ programId: exec.programId, keys: exec.keys.slice(0, 5), data: exec.data })], "bad-execute");
  // Same payer, wallet and precompile rules as execute.
  await rejects([precompile(), await execute(sol, existingWallet, Keypair.generate().publicKey, agent)], "bad-payer");
  await rejects([precompile(), await execute(sol, Keypair.generate().publicKey, relayer, agent)], "not-a-wallet");
  await rejects([exec], "bad-precompile");
  await rejects([precompile(), exec, await execute(sol)], "too-many-wallet-instructions");
});

test("compute budget is accepted within bounds only", async () => {
  const limit = (units: number) => {
    const d = Buffer.alloc(5);
    d[0] = 2;
    d.writeUInt32LE(units, 1);
    return new TransactionInstruction({ programId: COMPUTE_BUDGET_PROGRAM_ID, keys: [], data: d });
  };
  await planRelay([limit(300_000), precompile(), await execute(sol)], ctx);
  await rejects([limit(2_000_000), precompile(), await execute(sol)], "bad-compute-budget");
  await rejects([limit(1), limit(2), precompile(), await execute(sol)], "bad-compute-budget");
});

test("anything else is refused", async () => {
  const exec = await execute(sol);
  // A plain System transfer from the relayer (the classic drain).
  await rejects([SystemProgram.transfer({ fromPubkey: relayer, toPubkey: Keypair.generate().publicKey, lamports: 1 })], "program-not-allowed");
  // Unknown program.
  await rejects([new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) }), precompile(), exec], "program-not-allowed");
  // Missing or doubled precompile.
  await rejects([exec], "bad-precompile");
  await rejects([precompile(), precompile(), exec], "bad-precompile");
  // Two niara instructions.
  await rejects([precompile(), exec, await execute(sol)], "too-many-wallet-instructions");
  // Someone else as payer.
  await rejects([precompile(), await execute(sol, existingWallet, Keypair.generate().publicKey)], "bad-payer");
  // Not a niara wallet.
  await rejects([precompile(), await execute(sol, Keypair.generate().publicKey)], "not-a-wallet");
  // Only create_wallet / execute.
  const other = new TransactionInstruction({ programId: exec.programId, keys: exec.keys, data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) });
  await rejects([precompile(), other], "instruction-not-allowed");
  // No wallet instruction at all.
  await rejects([precompile()], "no-wallet-instruction");
});

test("an extra signer anywhere is refused", async () => {
  const exec = await execute(sol);
  const victim = Keypair.generate().publicKey;
  const withSigner = new TransactionInstruction({
    programId: exec.programId,
    keys: [...exec.keys, { pubkey: victim, isSigner: true, isWritable: true }],
    data: exec.data,
  });
  await rejects([precompile(), withSigner], "unexpected-signer");
});

test("token accounts only for niara wallets, at the associated address", async () => {
  const exec = await execute(sol);
  const forWallet = createAtaIdempotentIx({ payer: relayer, owner: existingWallet, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID });
  await planRelay([forWallet, precompile(), exec], ctx);
  const forStranger = createAtaIdempotentIx({ payer: relayer, owner: Keypair.generate().publicKey, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID });
  await rejects([forStranger, precompile(), exec], "bad-ata");
  const wrongAddress = new TransactionInstruction({
    programId: forWallet.programId,
    keys: forWallet.keys.map((k, i) => (i === 1 ? { ...k, pubkey: Keypair.generate().publicKey } : k)),
    data: forWallet.data,
  });
  await rejects([wrongAddress, precompile(), exec], "bad-ata");
  const createNonIdempotent = new TransactionInstruction({ programId: forWallet.programId, keys: forWallet.keys, data: Buffer.from([0]) });
  await rejects([createNonIdempotent, precompile(), exec], "bad-ata");
});

test("a charges session's create_charge and revoke_charge are relayed; an agent's are not", async () => {
  // The session key's one signature over a 32-byte payload hash.
  const sig = new Uint8Array(64);
  sig[31] = 1;
  sig[63] = 1;
  const sessionSig = () => secp256r1Instruction([{ pubkey: passkey, signature: sig, message: new Uint8Array(32).fill(9) }]);
  const authority = Keypair.generate().publicKey;
  const reference = Keypair.generate().publicKey;
  const create = (payer = relayer, signer = relayer, wallet = existingWallet) =>
    createChargeIx({ payer, signer, wallet, authority, reference, mint: USDT_MINT, amount: 5n, labelHash: new Uint8Array(32) });
  const plan = await planRelay([sessionSig(), await create()], ctx);
  assert.equal(plan.kind, "create_charge");
  assert.ok(plan.wallet.equals(existingWallet));
  assert.equal(plan.chargeRent, true, "the relayer advances the charge rent: capped per day");
  assert.equal(plan.rentPaying, false, "not counted against aliases and agents");

  const revoke = (signer = relayer) => revokeChargeIx({ signer, wallet: existingWallet, authority, reference, rentPayer: relayer });
  const r = await planRelay([sessionSig(), await revoke()], ctx);
  assert.equal(r.kind, "revoke_charge");
  assert.equal(r.chargeRent, false);

  // An agent signs and pays for itself: never through the relayer.
  const agent = Keypair.generate().publicKey;
  await rejects([sessionSig(), await create(relayer, agent)], "bad-charge");
  await rejects([sessionSig(), await revoke(agent)], "bad-charge");
  // Exactly one precompile with exactly one signature.
  await rejects([await create()], "bad-precompile");
  await rejects([precompile(2), await create()], "bad-precompile");
  // Only for niara wallets.
  await rejects([sessionSig(), await create(relayer, relayer, Keypair.generate().publicKey)], "not-a-wallet");
  // Owner actions that open a charge or a session are charge rent too.
  const s = await planRelay([precompile(), await execute({ kind: "openChargeSession", sessionKey: passkey, expiresAt: 1n })], ctx);
  assert.equal(s.chargeRent, true);
  assert.equal(s.action, "openChargeSession");
});

test("device changes and delegations: their own rent flags", async () => {
  const add = await planRelay([precompile(2), await execute({ kind: "addPasskey", passkey: { pubkey: passkey, credentialIdHash: new Uint8Array(32) } })], ctx);
  assert.equal(add.deviceRent, true, "the relayer pays the device history's growth: capped per day on its own");
  assert.equal(add.rentPaying, false);
  const remove = await planRelay([precompile(2), await execute({ kind: "removePasskey", pubkey: passkey })], ctx);
  assert.equal(remove.deviceRent, true);
  const grant = await planRelay(
    [precompile(2), await execute({ kind: "approveDelegation", tokenAccount: Keypair.generate().publicKey, delegate: Keypair.generate().publicKey, amount: 1n, decimals: 6, expiresAt: 1n })],
    ctx,
  );
  assert.equal(grant.action, "approveDelegation");
  assert.equal(grant.rentPaying, true, "a new delegation record: counted with aliases and agents");
  assert.equal(grant.deviceRent, false);
  assert.equal((await planRelay([precompile(), await execute(sol)], ctx)).deviceRent, false);
});

test("expire_delegation is relayed alone, with no signer but the fee payer", async () => {
  const mint = Keypair.generate().publicKey;
  const delegate = Keypair.generate().publicKey;
  const crank = (o: Partial<{ wallet: PublicKey; tokenProgram: PublicKey }> = {}) =>
    expireDelegationIx({
      delegation: delegationPda(o.wallet ?? existingWallet, mint, delegate),
      wallet: o.wallet ?? existingWallet,
      tokenAccount: Keypair.generate().publicKey,
      rentPayer: relayer,
      tokenProgram: o.tokenProgram ?? TOKEN_PROGRAM_ID,
    });
  const plan = await planRelay([await crank()], ctx);
  assert.equal(plan.kind, "expire_delegation");
  assert.ok(plan.wallet.equals(existingWallet));
  assert.equal(plan.rentPaying || plan.chargeRent || plan.deviceRent, false, "it pays no rent: it refunds it");
  await rejects([await crank({ tokenProgram: Keypair.generate().publicKey })], "bad-accounts");
  await rejects([await crank({ wallet: Keypair.generate().publicKey })], "not-a-wallet");
  await rejects([precompile(), await crank()], "bad-expire-delegation");
  const ata = createAtaIdempotentIx({ payer: relayer, owner: existingWallet, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID });
  await rejects([await crank(), ata], "bad-expire-delegation");
  const signed = await crank();
  signed.keys[3] = { ...signed.keys[3]!, isSigner: true };
  await rejects([signed], "unexpected-signer");
  const writableWallet = await crank();
  writableWallet.keys[1] = { ...writableWallet.keys[1]!, isWritable: true };
  await rejects([writableWallet], "bad-accounts");
  const extra = await crank();
  extra.data = Buffer.concat([extra.data, Buffer.from([0])]);
  await rejects([extra], "bad-expire-delegation");
});

test("PublicKey sanity for the shared client copy", () => {
  assert.ok(new PublicKey(existingWallet.toBase58()).equals(existingWallet));
});
