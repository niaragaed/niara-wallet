// Test helper: the parts of a getTransaction response that lib/payment-proof.ts reads.
import type { PublicKey, VersionedTransactionResponse } from "@solana/web3.js";

export interface FakeTx {
  keys: PublicKey[];
  err?: unknown;
  lamports?: { pre: number[]; post: number[] };
  /** programId: the token program the RPC names for the balance (left out when undefined). */
  tokens?: { index: number; mint: PublicKey; owner: PublicKey; pre: bigint; post: bigint; programId?: PublicKey }[];
  blockTime?: number;
  /** Top-level instructions (compiledInstructions), when a test needs them. */
  instructions?: { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array }[];
}

export function fakeTx(t: FakeTx): VersionedTransactionResponse {
  const n = t.keys.length;
  const bal = (which: "pre" | "post") =>
    (t.tokens ?? []).map((b) => ({
      accountIndex: b.index,
      mint: b.mint.toBase58(),
      owner: b.owner.toBase58(),
      ...(b.programId ? { programId: b.programId.toBase58() } : {}),
      uiTokenAmount: { amount: String(b[which]), decimals: 6, uiAmount: null, uiAmountString: "" },
    }));
  return {
    slot: 1,
    blockTime: t.blockTime ?? 1_800_000_000,
    transaction: { message: { staticAccountKeys: t.keys, compiledInstructions: t.instructions ?? [] }, signatures: [] },
    meta: {
      err: t.err ?? null,
      fee: 5000,
      preBalances: t.lamports?.pre ?? new Array(n).fill(0),
      postBalances: t.lamports?.post ?? new Array(n).fill(0),
      preTokenBalances: bal("pre"),
      postTokenBalances: bal("post"),
      loadedAddresses: { writable: [], readonly: [] },
    },
  } as unknown as VersionedTransactionResponse;
}

/** A fake RPC: signatures newest first, as the real RPC returns them. */
export function fakeSource(entries: { signature: string; err?: unknown; tx?: VersionedTransactionResponse | null }[]) {
  return {
    calls: [] as unknown[],
    async getSignaturesForAddress(address: PublicKey, options: { limit: number }, commitment: string) {
      this.calls.push({ address: address.toBase58(), options, commitment });
      return entries.map((e) => ({ signature: e.signature, err: e.err ?? null }));
    },
    async getTransaction(signature: string) {
      return entries.find((e) => e.signature === signature)?.tx ?? null;
    },
  };
}
