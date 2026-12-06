// A transaction shaped exactly like /api/pay's (src/lib/server/pay-transaction.ts), for unit tests.
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "../../src/lib/config.ts";
import { defaultCurrency } from "../../src/lib/currencies.ts";
import { payChargeIx } from "../../src/lib/niara.ts";
import { associatedTokenAddress, createAtaIdempotentIx } from "../../src/lib/spl.ts";

export const BLOCKHASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** `mint` defaults to the allowlist's USDT, `tokenProgram` to SPL Token (both checked on chain by the policy's step 5). */
export async function payTx(o: { payer: PublicKey; recipient: PublicKey; reference: PublicKey; amount: bigint; extra?: boolean; mint?: PublicKey; tokenProgram?: PublicKey }): Promise<Transaction> {
  const tokenProgram = o.tokenProgram ?? TOKEN_PROGRAM_ID;
  const USDT_MINT = o.mint ?? defaultCurrency().mint;
  const tx = new Transaction({ feePayer: o.payer, blockhash: BLOCKHASH, lastValidBlockHeight: 100 });
  tx.add(
    createAtaIdempotentIx({ payer: o.payer, owner: o.recipient, mint: USDT_MINT, tokenProgram }),
    await payChargeIx({
      payer: o.payer,
      wallet: o.recipient,
      reference: o.reference,
      rentPayer: Keypair.generate().publicKey,
      mint: USDT_MINT,
      source: associatedTokenAddress(o.payer, USDT_MINT, tokenProgram),
      destination: associatedTokenAddress(o.recipient, USDT_MINT, tokenProgram),
      tokenProgram,
      amount: o.amount,
    }),
  );
  if (o.extra) tx.add(SystemProgram.transfer({ fromPubkey: o.payer, toPubkey: o.recipient, lamports: 1 }));
  return tx;
}

export const b64 = (tx: Transaction) => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
