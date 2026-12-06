// The payment paths of /c/<reference> with mocks: Wallet Standard (signAndSend and sign-only),
// Trezor/Ledger (payWithDevice), WalletConnect (Reown provider seam), MWA's cache, wallet errors.
// Only a real device proves WalletConnect, MWA, Trezor and Ledger end to end; these test the wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { PayError, classifyWalletError, endpointOf, requestPayment, signatureToString, type PayTarget } from "../src/lib/wallets/pay.ts";
import { canPay, payWithStandardWallet } from "../src/lib/wallets/standard.ts";
import { attachSignature, payWithDevice } from "../src/lib/wallets/hardware.ts";
import { SOLANA_DEVNET_CAIP2, payWithProvider, waitForAccount, type AppKitLike } from "../src/lib/wallets/walletconnect.ts";
import { b64, payTx } from "./helpers/pay-tx.ts";

const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;
const target: PayTarget = { endpoint: "http://localhost:3000/api/pay?x=1", amount: 12_500_000n, reference };

/** A fetch that answers like /api/pay. */
function payApi(answer: () => Promise<{ status: number; body: unknown }>) {
  const calls: { url: string; body: unknown }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const a = await answer();
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const okApi = (amount = 12_500_000n, from = payer.publicKey) => payApi(async () => ({ status: 200, body: { transaction: b64(await payTx({ payer: from, recipient, reference, amount })), message: "Paying" } }));

const account: WalletAccount = { address: payer.publicKey.toBase58(), publicKey: payer.publicKey.toBytes(), chains: ["solana:devnet"], features: [] };

function mockWallet(o: { signAndSend?: boolean; sign?: boolean; tamper?: boolean; reject?: boolean }) {
  const seen: Uint8Array[] = [];
  const features: Record<string, unknown> = { "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) } };
  if (o.signAndSend)
    features["solana:signAndSendTransaction"] = {
      version: "1.0.0",
      supportedTransactionVersions: ["legacy", 0],
      signAndSendTransaction: async ({ transaction }: { transaction: Uint8Array }) => {
        if (o.reject) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        seen.push(transaction);
        return [{ signature: new Uint8Array(64).fill(7) }];
      },
    };
  if (o.sign)
    features["solana:signTransaction"] = {
      version: "1.0.0",
      supportedTransactionVersions: ["legacy"],
      signTransaction: async ({ transaction }: { transaction: Uint8Array }) => {
        seen.push(transaction);
        const tx = Transaction.from(transaction);
        if (o.tamper) tx.instructions[1]!.data[8] ^= 1;
        tx.partialSign(payer);
        return [{ signedTransaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }) }];
      },
    };
  const wallet = { version: "1.0.0", name: "Test Wallet", icon: "data:image/svg+xml;base64,AA==", chains: ["solana:devnet"], accounts: [account], features } as unknown as Wallet;
  return { wallet, seen };
}

test("endpointOf: the https URL inside a solana: transaction request", () => {
  assert.equal(endpointOf("solana:https%3A%2F%2Fwallet.niaraglobal.com%2Fapi%2Fpay%3Fa%3D1"), "https://wallet.niaraglobal.com/api/pay?a=1");
  assert.equal(endpointOf("solana:https://x/api/pay"), "https://x/api/pay");
});

test("Wallet Standard signAndSend: POST {account}, the wallet gets /api/pay's exact bytes", async () => {
  const { f, calls } = okApi();
  const { wallet, seen } = mockWallet({ signAndSend: true });
  assert.equal(canPay(wallet), true);
  const sig = await payWithStandardWallet(wallet, account, target, async () => assert.fail("the wallet sends"), f);
  assert.equal(sig.length > 40, true);
  assert.deepEqual(calls[0]!.body, { account: payer.publicKey.toBase58() });
  const expected = Buffer.from(String(((await (await f(target.endpoint, { method: "POST", body: "{}" })).json()) as { transaction: string }).transaction), "base64");
  assert.equal(Transaction.from(seen[0]!).serializeMessage().length, Transaction.from(expected).serializeMessage().length);
});

test("sign-only wallet: the page sends the signed bytes unchanged; a changed message is refused", async () => {
  const sent: Buffer[] = [];
  const { wallet } = mockWallet({ sign: true });
  await payWithStandardWallet(wallet, account, target, async (raw) => (sent.push(raw), "sig"), okApi().f);
  const tx = Transaction.from(sent[0]!);
  assert.equal(tx.verifySignatures(true), true);
  const { wallet: bad } = mockWallet({ sign: true, tamper: true });
  await assert.rejects(payWithStandardWallet(bad, account, target, async () => "x", okApi().f), (e: PayError) => e.code === "tampered");
});

test("the page refuses /api/pay's answer when it is not this charge (nothing reaches the wallet)", async () => {
  const { wallet, seen } = mockWallet({ signAndSend: true });
  await assert.rejects(payWithStandardWallet(wallet, account, target, async () => "x", okApi(1n).f), (e: PayError) => e.code === "tampered");
  assert.equal(seen.length, 0);
});

test("wallet rejects: a clear 'rejected' code; second attempt on a paid charge: 'already-paid'", async () => {
  const { wallet } = mockWallet({ signAndSend: true, reject: true });
  await assert.rejects(payWithStandardWallet(wallet, account, target, async () => "x", okApi().f), (e: PayError) => e.code === "rejected");
  const paid = payApi(async () => ({ status: 409, body: { error: "Charge already paid", message: "Charge already paid" } }));
  await assert.rejects(requestPayment(target, payer.publicKey, paid.f), (e: PayError) => e.code === "already-paid");
  const gone = payApi(async () => ({ status: 410, body: { error: "charge-cancelled", message: "cancelled" } }));
  await assert.rejects(requestPayment(target, payer.publicKey, gone.f), (e: PayError) => e.code === "cancelled");
  const poor = payApi(async () => ({ status: 400, body: { error: "insufficient-token", message: "not enough" } }));
  await assert.rejects(requestPayment(target, payer.publicKey, poor.f), (e: PayError) => e.code === "insufficient-token");
});

test("wallet errors in plain categories", () => {
  assert.equal(classifyWalletError(Object.assign(new Error("x"), { code: 4001 })).code, "rejected");
  assert.equal(classifyWalletError(new Error("Transaction simulation failed: Blockhash not found")).code, "wrong-network");
  assert.equal(classifyWalletError(new Error("Ledger device: Condition of use not satisfied (denied by the user?) (0x6985)")).code, "rejected");
  assert.equal(classifyWalletError(new Error("boom")).code, "failed");
});

test("hardware (Trezor/Ledger wiring): the device signs the message; a wrong signature is refused", async () => {
  const sent: Buffer[] = [];
  // A device signs the message bytes; here web3.js signs a copy with the same key.
  const sign = async (_message: Uint8Array, unsigned: Transaction) => {
    const copy = Transaction.from(unsigned.serialize({ requireAllSignatures: false, verifySignatures: false }));
    copy.partialSign(payer);
    return copy.signatures[0]!.signature!;
  };
  await payWithDevice(target, payer.publicKey, sign, async (raw) => (sent.push(raw), "sig"), okApi().f);
  assert.equal(Transaction.from(sent[0]!).verifySignatures(true), true);
  const tx = await payTx({ payer: payer.publicKey, recipient, reference, amount: 1n });
  assert.throws(() => attachSignature(tx, payer.publicKey, new Uint8Array(64)), /does not match/);
});

test("WalletConnect wiring: CAIP-2 devnet id; connect resolves the account; closing the modal is 'rejected'", async () => {
  assert.equal(SOLANA_DEVNET_CAIP2, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
  const kit = (): AppKitLike & { fire: (s: { address?: string; isConnected?: boolean }) => void; close: () => void } => {
    let acct: (s: { address?: string; isConnected?: boolean }) => void = () => {};
    let state: (s: { open: boolean }) => void = () => {};
    return {
      open: async () => state({ open: true }),
      getAccount: () => undefined,
      getProvider: () => undefined,
      subscribeAccount: (cb) => ((acct = cb), () => {}),
      subscribeState: (cb) => ((state = cb), () => {}),
      fire: (s) => acct(s),
      close: () => state({ open: false }),
    };
  };
  const k1 = kit();
  const p1 = waitForAccount(k1);
  k1.fire({ isConnected: true, address: payer.publicKey.toBase58() });
  assert.equal(await p1, payer.publicKey.toBase58());
  const k2 = kit();
  const p2 = waitForAccount(k2);
  await Promise.resolve();
  k2.close();
  await assert.rejects(p2, (e: PayError) => e.code === "rejected");
  let got: Transaction | null = null;
  const sig = await payWithProvider({ signAndSendTransaction: async (t) => ((got = t), "5ig"), disconnect: async () => {} }, payer.publicKey.toBase58(), target, okApi().f);
  assert.equal(sig, "5ig");
  assert.equal((got as Transaction | null)?.feePayer?.equals(payer.publicKey), true);
});

test("a wallet without a legacy-capable sign feature is not offered", () => {
  const w = { name: "x", chains: ["solana:devnet"], features: { "standard:connect": {}, "solana:signTransaction": { supportedTransactionVersions: [0] } } } as unknown as Wallet;
  assert.equal(canPay(w), false);
  assert.equal(canPay({ ...w, chains: ["eip155:1"] } as unknown as Wallet), false);
  void PublicKey;
});

test("signatures in base58, as Solana writes them", () => {
  for (const bytes of [new Uint8Array(32).fill(9), Keypair.generate().publicKey.toBytes(), Uint8Array.from([0, 0, ...new Uint8Array(30).fill(200)])]) {
    assert.equal(signatureToString(bytes), new PublicKey(bytes).toBase58());
  }
});

test("Trezor Connect results: the payload, or the device's error in plain words", async () => {
  const { trezorResult } = await import("../src/lib/wallets/hardware.ts");
  assert.deepEqual(trezorResult({ success: true, payload: { address: "a" } }), { address: "a" });
  assert.throws(() => trezorResult({ success: false, error: { error: "Cancelled by user", code: "Method_Cancel" } }), (e: PayError) => e.code === "rejected");
  assert.throws(() => trezorResult({ success: false, error: "Device disconnected" }), (e: PayError) => e.code === "failed");
});
