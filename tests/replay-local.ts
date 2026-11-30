// Replay / revoked / expired / decimals audit against a LOCAL solana-test-validator only.
//   node tests/replay-local.ts [rpc]      (validator from app/e2e/local-validator.sh)
// A software passkey (P-256 in node:crypto) stands in for the browser. Throwaway keys, test mint.
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  agentPda, agentTransferIx, base64url, createWalletIx, executePayloadHash, ownerInstructions, walletPda,
  type WalletAction, type RawAssertion,
} from "../client/src/index.ts";

import { verifyPayment } from "../app/src/lib/payment-proof.ts";
import { agentStatusOf, approveBlock, type AgentStatus, type RefState } from "../app/src/lib/approval-gate.ts";
import { decodeAgentPolicy } from "../app/src/lib/accounts.ts";

const RPC = process.argv[2] ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC)) throw new Error("local validator only");
const c = new Connection(RPC, "confirmed");

const MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATAP = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ORIGIN = "https://wallet.niaraglobal.com";
const RPID = "niaraglobal.com";
const ata = (o: PublicKey) => PublicKey.findProgramAddressSync([o.toBytes(), T22.toBytes(), MINT.toBytes()], ATAP)[0];
const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/niara-logs/e2e-local/local-mint-authority.json`, "utf8"))));
const idl = JSON.parse(readFileSync(new URL("../client/idl/niara_wallet.json", import.meta.url), "utf8"));
const errName = (n: number) => idl.errors.find((e: { code: number }) => e.code === n)?.name;

// ---- software passkey
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = publicKey.export({ format: "jwk" });
const x = Buffer.from(jwk.x!, "base64url"), y = Buffer.from(jwk.y!, "base64url");
const passkeyPub = new Uint8Array([y[31]! & 1 ? 3 : 2, ...x]);
const credHash = new Uint8Array(createHash("sha256").update("replay-test-credential").digest());

async function assertion(wallet: PublicKey, action: WalletAction, nonce: bigint, expiresAt: bigint): Promise<RawAssertion> {
  const challenge = await executePayloadHash("solana:devnet", wallet, action, nonce, expiresAt);
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(challenge)}","origin":"${ORIGIN}","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update(RPID).digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const msg = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
  const signature = sign("sha256", msg, { key: privateKey, dsaEncoding: "der" });
  return { authenticatorData, clientDataJSON, signature };
}

const payer = Keypair.generate();
async function send(ixs: TransactionInstruction[], signers: Keypair[] = [], feePayer = payer) {
  const { blockhash } = await c.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: feePayer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([feePayer, ...signers.filter((s) => s !== feePayer)]);
  const sig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  for (let i = 0; i < 60; i++) {
    const st = (await c.getSignatureStatuses([sig])).value[0];
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const t = await c.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  const err = t?.meta?.err as null | { InstructionError?: [number, { Custom?: number } | string] };
  const custom = err && typeof err.InstructionError?.[1] === "object" ? (err.InstructionError[1] as { Custom?: number }).Custom : undefined;
  const logs = (t?.meta?.logMessages ?? []).filter((l) => /Error|failed|error/.test(l)).slice(-2).join(" | ");
  return { ok: !err, code: custom, name: custom !== undefined ? errName(custom) ?? `token/other 0x${custom.toString(16)}` : err ? JSON.stringify(err) : "", logs, sig };
}

let wallet!: PublicKey;
async function chainNonce(): Promise<bigint> {
  const d = (await c.getAccountInfo(wallet))!.data;
  const n = d.readUInt32LE(40);
  return d.readBigUInt64LE(44 + n * 65);
}
const now = async () => BigInt((await c.getBlockTime(await c.getSlot())) ?? Math.floor(Date.now() / 1000));
const bal = async (o: PublicKey) => BigInt((await c.getTokenAccountBalance(ata(o))).value.amount);

async function owner(action: WalletAction, accounts = {}, o: { nonce?: bigint; expiresAt?: bigint; signed?: WalletAction; reuse?: RawAssertion } = {}) {
  const nonce = o.nonce ?? (await chainNonce());
  const expiresAt = o.expiresAt ?? (await now()) + 300n;
  const a = o.reuse ?? (await assertion(wallet, o.signed ?? action, nonce, expiresAt));
  const [pre, exec] = await ownerInstructions({ payer: payer.publicKey, wallet, action, nonce, expiresAt, approvals: [{ passkeyPubkey: passkeyPub, assertion: a }], origins: ["http://localhost:3000", ORIGIN], accounts });
  return { r: await send([pre, exec]), a, nonce, expiresAt };
}

// ---- setup
await c.confirmTransaction(await c.requestAirdrop(payer.publicKey, 20 * LAMPORTS_PER_SOL));
await c.confirmTransaction(await c.requestAirdrop(authority.publicKey, LAMPORTS_PER_SOL));
wallet = await walletPda(passkeyPub);
const recipient = Keypair.generate().publicKey;
const mk = (owner: PublicKey) => new TransactionInstruction({ programId: ATAP, keys: [
  { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: ata(owner), isSigner: false, isWritable: true },
  { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: MINT, isSigner: false, isWritable: false },
  { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: T22, isSigner: false, isWritable: false }], data: Buffer.from([1]) });
const mintData = Buffer.alloc(9); mintData[0] = 7; mintData.writeBigUInt64LE(1_000_000_000n, 1);
const setup = await send([
  await createWalletIx({ payer: payer.publicKey, passkey: { pubkey: passkeyPub, credentialIdHash: credHash } }),
  mk(wallet), mk(recipient),
  new TransactionInstruction({ programId: T22, keys: [{ pubkey: MINT, isSigner: false, isWritable: true }, { pubkey: ata(wallet), isSigner: false, isWritable: true }, { pubkey: authority.publicKey, isSigner: true, isWritable: false }], data: mintData }),
], [authority]);
if (!setup.ok) throw new Error(`setup failed: ${setup.name} ${setup.logs}`);
const mintInfo = await c.getAccountInfo(MINT);
const decimals = mintInfo!.data[44]!; // SPL mint layout: decimals at byte 44
console.log(`wallet ${wallet.toBase58()} mint decimals ${decimals}, wallet holds ${await bal(wallet)}`);

const acc = { source: ata(wallet), destination: ata(recipient), tokenProgram: T22 };
const pay = (amount: bigint, dec = decimals): WalletAction => ({ kind: "transferToken", mint: MINT, recipient, amount, decimals: dec, reference: null });
const rows: [string, string][] = [];
const row = (name: string, r: { ok: boolean; code?: number; name: string }) => { rows.push([name, r.ok ? "PASS (executed)" : `FAIL ${r.code ?? ""} ${r.name}`]); console.log(rows.at(-1)!.join("  =>  ")); };

// 1. approved action, then replay of the SAME signed assertion
const before = await bal(recipient);
const first = await owner(pay(5_000_000n), acc);
row("1a approved transfer #1 (nonce n)", first.r);
const replay = await owner(pay(5_000_000n), acc, { nonce: first.nonce, expiresAt: first.expiresAt, reuse: first.a });
row("1b replay of the same signed approval (same assertion, new tx)", replay.r);
console.log(`   recipient received ${(await bal(recipient)) - before} base units after 1a+1b`);
// 2. same proposal approved AGAIN: new assertion at the current nonce (what a second tap on the link does)
const again = await owner(pay(5_000_000n), acc);
row("2  same action approved again with a fresh passkey assertion (new nonce)", again.r);
console.log(`   recipient received ${(await bal(recipient)) - before} base units after 1a+1b+2`);

// 3. tamper / expiry / decimals
row("3a assertion signed for 1 unit, action says 9 units", (await owner(pay(9_000_000n), acc, { signed: pay(1_000_000n) })).r);
row("3b expires_at in the past", (await owner(pay(1_000_000n), acc, { expiresAt: (await now()) - 5n })).r);
row(`3c decimals ${decimals + 1} signed, mint has ${decimals}`, (await owner(pay(1_000_000n, decimals + 1), acc)).r);

// 4. revoked agent
const agentR = Keypair.generate();
await c.confirmTransaction(await c.requestAirdrop(agentR.publicKey, LAMPORTS_PER_SOL));
const limits = (exp: bigint) => ({ mints: [{ mint: MINT, maxPerPayment: 10_000_000n, dailyCap: 50_000_000n }], recipients: [], expiresAt: exp });
row("4a add agent R", (await owner({ kind: "addAgent", agent: agentR.publicKey, limits: limits((await now()) + 3600n) })).r);
const agentPay = async (a: Keypair, amount: bigint) => send([await agentTransferIx({ agent: a.publicKey, wallet, mint: MINT, source: ata(wallet), destination: ata(recipient), recipient, reference: Keypair.generate().publicKey, tokenProgram: T22, amount })], [a], a);
row("4b agent R pays while registered (control)", await agentPay(agentR, 1_000_000n));
row("4c revoke agent R (1 passkey)", (await owner({ kind: "revokeAgent", agent: agentR.publicKey })).r);
row("4d agent_transfer by revoked agent R (control)", await agentPay(agentR, 1_000_000n));
row("4e owner approves transfer proposed by revoked agent R (what /approve does)", (await owner(pay(2_000_000n), acc)).r);

// 5. expired agent
const agentE = Keypair.generate();
await c.confirmTransaction(await c.requestAirdrop(agentE.publicKey, LAMPORTS_PER_SOL));
const expiry = (await now()) + 8n;
row("5a add agent E, expires in ~8 s", (await owner({ kind: "addAgent", agent: agentE.publicKey, limits: limits(expiry) })).r);
while ((await now()) <= expiry) await new Promise((r) => setTimeout(r, 1000));
row("5b agent_transfer by expired agent E (control)", await agentPay(agentE, 1_000_000n));
row("5c owner approves transfer proposed by expired agent E", (await owner(pay(2_000_000n), acc)).r);

// 6. traceability: the reference is a read-only account of the execute tx, found by getSignaturesForAddress
const ref = Keypair.generate().publicKey;
const traced = await owner({ ...pay(1_000_000n), reference: ref } as WalletAction, acc);
row("6a approved transfer carrying a fresh reference (no extra program change)", traced.r);
const found = await c.getSignaturesForAddress(ref, { limit: 20 }, "confirmed");
const tx = await c.getTransaction(traced.r.sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
const meta = tx!.transaction.message.staticAccountKeys.findIndex((k) => k.equals(ref));
const isWritable = tx!.transaction.message.isAccountWritable(meta);
const isSigner = tx!.transaction.message.isAccountSigner(meta);
rows.push(["6b getSignaturesForAddress(reference) finds the execute tx", found.some((f) => f.signature === traced.r.sig && f.err === null) ? "PASS (found)" : "FAIL (not found)"]);
rows.push(["6c reference is an account key, read-only, non-signer", meta >= 0 && !isWritable && !isSigner ? "PASS" : "FAIL"]);
console.log(rows.at(-2)!.join("  =>  "), "\n", rows.at(-1)!.join("  =>  "));

// 7. page-level gate: what /approve (app/src/lib/approval-gate.ts) decides from on-chain facts alone
const gate = async (reference: PublicKey | null, agent: PublicKey, amount = 3_000_000n) => {
  let ref: RefState = { kind: "none" };
  if (reference) {
    // The shared paid rule: the reference AND exactly `amount` of the mint to the recipient's token account.
    const st = await verifyPayment(c, { reference, recipient, asset: { kind: "token", mint: MINT, tokenProgram: T22 }, amount });
    ref = { kind: "result", ...st };
  }
  const info = await c.getAccountInfo(agentPda(wallet, agent));
  const status: AgentStatus = agentStatusOf(info ? decodeAgentPolicy(info.data) : null, Number(await now()));
  return { block: approveBlock({ ref, agent: status, decimalsReady: true, signed: "ok" }), status, ref };
};
const gateRow = (name: string, g: { block: string | null; status: string; ref: RefState }, expected: string | null) =>
  rows.push([name, `${g.block === expected ? "PASS" : "FAIL"}: Approve ${g.block ? `OFF (${g.block})` : "ON"}, agent ${g.status}, reference ${g.ref.kind === "result" ? g.ref.state : g.ref.kind}`]);

const agentG = Keypair.generate();
await c.confirmTransaction(await c.requestAirdrop(agentG.publicKey, LAMPORTS_PER_SOL));
await owner({ kind: "addAgent", agent: agentG.publicKey, limits: limits((await now()) + 3600n) });
const refG = Keypair.generate().publicKey;
const proposalG = { ...pay(3_000_000n), reference: refG } as WalletAction;
gateRow("7a new proposal from a registered agent, not yet approved", await gate(refG, agentG.publicKey), null);
row("7b owner approves it (first and only legitimate execution)", (await owner(proposalG, acc)).r);
gateRow("7c same proposal after it was executed: the page must refuse a second approval", await gate(refG, agentG.publicKey), "paid");
// A second approval is NOT stopped by the program (row 2): the page-level check is what stops it.
const refF = Keypair.generate().publicKey;
const failed = await owner({ ...pay(1_000_000n, decimals + 1), reference: refF } as WalletAction, acc);
rows.push(["7d a failed attempt (wrong decimals) with a reference", failed.r.ok ? "FAIL (executed)" : `PASS (failed on-chain: ${failed.r.name})`]);
gateRow("7e a failed attempt does not mark the reference paid: Approve stays ON", await gate(refF, agentG.publicKey), null);
gateRow("7f proposal from the revoked agent R (reference unused): blocked", await gate(Keypair.generate().publicKey, agentR.publicKey), "agent-revoked");
gateRow("7g proposal from the expired agent E (reference unused): blocked", await gate(Keypair.generate().publicKey, agentE.publicKey), "agent-expired");
gateRow("7h old link without a reference from a registered agent: still approvable", await gate(null, agentG.publicKey), null);
for (const r of rows.slice(-8)) console.log(r.join("  =>  "));

console.log("\n| check | on-chain result |\n|---|---|");
for (const [a, b] of rows) console.log(`| ${a} | ${b} |`);
console.log(`final recipient balance gain: ${(await bal(recipient)) - before}`);
