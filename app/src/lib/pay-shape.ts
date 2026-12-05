// The shape of a charge payment exactly as /api/pay builds it (src/lib/server/pay-transaction.ts):
// a legacy transaction paid by the payer, with the idempotent create of the recipient's token account
// (ATA program, instruction 1) and one pay_charge of the niara_wallet program (discriminator + u64).
// Used twice: the browser checks /api/pay's answer before a wallet signs it, and /api/rpc only
// sends a transaction of this shape. Pure: unit-tested (test/pay-shape.test.ts).
import { PublicKey, Transaction } from "@solana/web3.js";
import { ATA_PROGRAM_ID } from "./config.ts";
import { PROGRAM_ID } from "./niara.ts";

/** Anchor discriminator of pay_charge: sha256("global:pay_charge")[0..8] (tested against the client's). */
export const PAY_CHARGE_DISCRIMINATOR = Uint8Array.from([11, 130, 192, 210, 245, 127, 173, 52]);

const NOT_A_PAYMENT = "only a charge payment can be sent";

/** Null when `tx` is a charge payment by its fee payer; otherwise why not. */
export function payChargeShape(tx: Pick<Transaction, "feePayer" | "instructions">): string | null {
  if (!tx.feePayer) return "a charge payment names its payer";
  const [ata, pay, ...rest] = tx.instructions;
  if (!ata || !pay || rest.length > 0) return NOT_A_PAYMENT;
  if (!ata.programId.equals(ATA_PROGRAM_ID) || ata.data.length !== 1 || ata.data[0] !== 1) return NOT_A_PAYMENT;
  if (!pay.programId.equals(PROGRAM_ID) || pay.data.length !== 16 || !PAY_CHARGE_DISCRIMINATOR.every((b, i) => pay.data[i] === b)) return NOT_A_PAYMENT;
  if (!pay.keys[0]?.pubkey.equals(tx.feePayer)) return "the payer must be the fee payer";
  return null;
}

/**
 * The amount (base units) a pay_charge instruction pays. Call after payChargeShape. DataView, not
 * Buffer.readBigUInt64LE: the browser's Buffer polyfill does not have it.
 */
export function payChargeAmount(tx: Transaction): bigint {
  const d = tx.instructions[1]!.data;
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(8, true);
}

/** Null when /api/pay's unsigned answer pays exactly this charge from `account`; otherwise why not. */
export function checkPayAnswer(tx: Transaction, want: { account: PublicKey; amount: bigint; reference: PublicKey }): string | null {
  const why = payChargeShape(tx);
  if (why) return why;
  if (!tx.feePayer!.equals(want.account)) return "the payment is not from the connected account";
  if (payChargeAmount(tx) !== want.amount) return "the payment amount is not the charge's";
  if (!tx.instructions[1]!.keys.some((k) => k.pubkey.equals(want.reference))) return "the payment is not for this charge";
  return null;
}
