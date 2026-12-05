import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { PAY_CHARGE_DISCRIMINATOR, checkPayAnswer, payChargeAmount, payChargeShape } from "../src/lib/pay-shape.ts";
import { checkPayChargeSend, checkRpcBody } from "../src/lib/rpc/allowlist.ts";
import { BLOCKHASH, b64, payTx } from "./helpers/pay-tx.ts";

const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;
const base = () => payTx({ payer: payer.publicKey, recipient, reference, amount: 12_500_000n });

test("the discriminator is the client's pay_charge discriminator", async () => {
  const data = (await base()).instructions[1]!.data;
  assert.deepEqual([...data.subarray(0, 8)], [...PAY_CHARGE_DISCRIMINATOR]);
});

test("/api/pay's shape passes; amount read back", async () => {
  const tx = await base();
  assert.equal(payChargeShape(tx), null);
  assert.equal(payChargeAmount(tx), 12_500_000n);
  assert.equal(checkPayAnswer(tx, { account: payer.publicKey, amount: 12_500_000n, reference }), null);
});

test("an answer for another account, amount or charge, or with an extra instruction, is refused", async () => {
  const tx = await base();
  assert.match(checkPayAnswer(tx, { account: Keypair.generate().publicKey, amount: 12_500_000n, reference })!, /connected account/);
  assert.match(checkPayAnswer(tx, { account: payer.publicKey, amount: 1n, reference })!, /amount/);
  assert.match(checkPayAnswer(tx, { account: payer.publicKey, amount: 12_500_000n, reference: Keypair.generate().publicKey })!, /this charge/);
  const extra = await payTx({ payer: payer.publicKey, recipient, reference, amount: 1n, extra: true });
  assert.match(payChargeShape(extra)!, /only a charge payment/);
  const transfer = new Transaction({ feePayer: payer.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1 }).add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 5 }));
  assert.match(payChargeShape(transfer)!, /only a charge payment/);
});

test("/api/rpc sends only a charge payment fully signed by its payer, base64 with preflight", async () => {
  const unsigned = await base();
  assert.match(checkPayChargeSend(b64(unsigned))!, /not signed/);
  const signed = await base();
  signed.sign(payer);
  const raw = signed.serialize().toString("base64");
  assert.equal(checkPayChargeSend(raw), null);
  const body = (opts: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [raw, opts] });
  assert.equal(checkRpcBody(body({ encoding: "base64", preflightCommitment: "confirmed" })).ok, true);
  assert.equal(checkRpcBody(body({ encoding: "base64", skipPreflight: true })).ok, false);
  assert.equal(checkRpcBody(body({})).ok, false);
  // A signed plain transfer (a deposit, never a charge payment) is refused.
  const transfer = new Transaction({ feePayer: payer.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1 }).add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 5 }));
  transfer.sign(payer);
  assert.match(checkPayChargeSend(transfer.serialize().toString("base64"))!, /only a charge payment/);
  // Garbage and a tampered signature.
  assert.match(checkPayChargeSend("AAAA")!, /legacy transaction/);
  const bad = signed.serialize();
  bad[1] ^= 0xff;
  assert.match(checkPayChargeSend(bad.toString("base64"))!, /not signed/);
});
