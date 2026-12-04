// The few SPL Token / Token-2022 / Associated Token Account pieces the app needs,
// written out instead of pulling in @solana/spl-token.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ATA_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./config.ts";
import { Reader } from "./bytes.ts";

export function isTokenProgram(id: PublicKey): boolean {
  return id.equals(TOKEN_PROGRAM_ID) || id.equals(TOKEN_2022_PROGRAM_ID);
}

/** Associated token account; `owner` may be off-curve (a PDA such as a Niara wallet). */
export function associatedTokenAddress(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ATA_PROGRAM_ID)[0];
}

/** ATA program `CreateIdempotent` (instruction 1): no-op if the account already exists. */
export function createAtaIdempotentIx(p: {
  payer: PublicKey;
  owner: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM_ID,
    keys: [
      { pubkey: p.payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(p.owner, p.mint, p.tokenProgram), isSigner: false, isWritable: true },
      { pubkey: p.owner, isSigner: false, isWritable: false },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: p.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** Token `TransferChecked` (instruction 12), owner signs. */
export function transferCheckedIx(p: {
  source: PublicKey;
  mint: PublicKey;
  destination: PublicKey;
  owner: PublicKey;
  amount: bigint;
  decimals: number;
  tokenProgram: PublicKey;
}): TransactionInstruction {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(p.amount, 1);
  data[9] = p.decimals;
  return new TransactionInstruction({
    programId: p.tokenProgram,
    keys: [
      { pubkey: p.source, isSigner: false, isWritable: true },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: p.destination, isSigner: false, isWritable: true },
      { pubkey: p.owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** Token `MintTo` (instruction 7), mint authority signs. Used only by the local fund script. */
export function mintToIx(p: {
  mint: PublicKey;
  destination: PublicKey;
  authority: PublicKey;
  amount: bigint;
  tokenProgram: PublicKey;
}): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(p.amount, 1);
  return new TransactionInstruction({
    programId: p.tokenProgram,
    keys: [
      { pubkey: p.mint, isSigner: false, isWritable: true },
      { pubkey: p.destination, isSigner: false, isWritable: true },
      { pubkey: p.authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

export interface TokenAccountInfo {
  mint: PublicKey;
  owner: PublicKey;
  amount: bigint;
  /** The SPL delegate, if any, and what it may still spend. */
  delegate: PublicKey | null;
  delegatedAmount: bigint;
}

/**
 * Base layout shared by Token and Token-2022 accounts (first 165 bytes): mint, owner, amount,
 * delegate (COption), state, is_native (COption<u64>), delegated_amount, close_authority.
 */
export function decodeTokenAccount(data: Uint8Array): TokenAccountInfo {
  if (data.length < 165) throw new Error("not a token account");
  const r = new Reader(data);
  const mint = new PublicKey(r.bytes(32));
  const owner = new PublicKey(r.bytes(32));
  const amount = r.u64();
  const hasDelegate = r.u32() === 1;
  const delegateKey = new PublicKey(r.bytes(32));
  r.u8(); // state
  r.bytes(12); // is_native
  const delegatedAmount = r.u64();
  return { mint, owner, amount, delegate: hasDelegate ? delegateKey : null, delegatedAmount };
}

export interface MintInfo {
  decimals: number;
  supply: bigint;
}

export function decodeMint(data: Uint8Array): MintInfo {
  if (data.length < 82) throw new Error("not a mint");
  const r = new Reader(data);
  r.bytes(36);
  const supply = r.u64();
  return { supply, decimals: r.u8() };
}
