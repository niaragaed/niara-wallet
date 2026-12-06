// Test-only chain helpers for the local-validator integration test: a software passkey that signs owner
// actions the way the program expects, and the few token operations the test needs.
import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
  type Signer,
} from "@solana/web3.js";
import {
  DEVNET_CHAIN_TAG,
  PLANNED_RELYING_PARTIES,
  agentPda,
  createWalletIx,
  executePayloadHash,
  walletPda,
  type AgentLimits,
  type WalletAction,
} from "../../../client/src/program.ts";
import { ownerInstructions } from "../../../client/src/webauthn.ts";
import { decodeAgentPolicy, decodeWallet } from "../../../app/src/lib/accounts.ts";
import { TOKEN_2022_PROGRAM_ID } from "../../../app/src/lib/config.ts";
import { defaultCurrency } from "../../../app/src/lib/currencies.ts";
export const USDT_MINT = defaultCurrency().mint;
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount, mintToIx, transferCheckedIx } from "../../../app/src/lib/spl.ts";

export const RPC = process.env.NIARA_TEST_RPC ?? "http://127.0.0.1:8899";
export const ORIGIN = "http://localhost:3000";
const RP_ID = "localhost";
export const USDT = (n: number) => BigInt(Math.round(n * 1_000_000));

export const loadKeypair = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));

const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash("sha256").update(b).digest());
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

export async function airdrop(c: Connection, to: PublicKey, sol: number): Promise<void> {
  const sig = await c.requestAirdrop(to, Math.round(sol * LAMPORTS_PER_SOL));
  await c.confirmTransaction(sig, "confirmed");
}

export async function send(c: Connection, ixs: TransactionInstruction[], signers: Signer[]): Promise<string> {
  return sendAndConfirmTransaction(c, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
}

/** A P-256 key standing in for the owner's passkey. */
export class SoftPasskey {
  readonly pubkey: Uint8Array;
  readonly credentialIdHash: Uint8Array;
  private readonly priv: KeyObject;

  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const x = Buffer.from(jwk.x!, "base64url");
    const y = Buffer.from(jwk.y!, "base64url");
    this.pubkey = Uint8Array.from([y[y.length - 1]! & 1 ? 3 : 2, ...x]);
    this.credentialIdHash = sha256(`soft-passkey-${Math.random()}`);
    this.priv = createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" }));
  }

  /** What the browser returns for navigator.credentials.get with this challenge. */
  assertion(challenge: Uint8Array) {
    const authenticatorData = new Uint8Array(37);
    authenticatorData.set(sha256(RP_ID), 0);
    authenticatorData[32] = 0x05; // user present + user verified
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: b64url(challenge), origin: ORIGIN, crossOrigin: false }),
    );
    const message = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    return { authenticatorData, clientDataJSON, signature: new Uint8Array(sign("sha256", message, this.priv)) };
  }
}

export interface TestWallet {
  address: PublicKey;
  passkey: SoftPasskey;
  /** Other devices added later; ownerExecute signs with all of them too. */
  cosigners?: SoftPasskey[];
}

export async function createWallet(c: Connection, payer: Keypair): Promise<TestWallet> {
  const passkey = new SoftPasskey();
  const address = await walletPda(passkey.pubkey);
  await send(c, [await createWalletIx({ payer: payer.publicKey, passkey })], [payer]);
  return { address, passkey };
}

/** One owner action signed with the passkey (and every cosigner) and sent in a transaction paid by `payer`. */
export async function ownerExecute(
  c: Connection,
  payer: Keypair,
  w: TestWallet,
  action: WalletAction,
  accounts?: Parameters<typeof ownerInstructions>[0]["accounts"],
): Promise<string> {
  const info = await c.getAccountInfo(w.address);
  const nonce = decodeWallet(info!.data).nonce;
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 300);
  const challenge = await executePayloadHash(DEVNET_CHAIN_TAG, w.address, action, nonce, expiresAt);
  const [pre, exec] = await ownerInstructions({
    payer: payer.publicKey,
    wallet: w.address,
    action,
    nonce,
    expiresAt,
    approvals: [w.passkey, ...(w.cosigners ?? [])].map((k) => ({ passkeyPubkey: k.pubkey, assertion: k.assertion(challenge) })),
    accounts,
  });
  return send(c, [pre, exec], [payer]);
}

export const addAgent = (c: Connection, payer: Keypair, w: TestWallet, agent: PublicKey, limits: AgentLimits) =>
  ownerExecute(c, payer, w, { kind: "addAgent", agent, limits });

export const revokeAgent = (c: Connection, payer: Keypair, w: TestWallet, agent: PublicKey) =>
  ownerExecute(c, payer, w, { kind: "revokeAgent", agent });

export const ata = (owner: PublicKey) => associatedTokenAddress(owner, USDT_MINT, TOKEN_2022_PROGRAM_ID);

export async function usdtBalance(c: Connection, owner: PublicKey): Promise<bigint> {
  const info = await c.getAccountInfo(ata(owner));
  return info ? decodeTokenAccount(info.data).amount : 0n;
}

/** Creates the owner's USDT account and mints `amount` base units into it (local mint authority only). */
export async function mintUsdt(c: Connection, payer: Keypair, authority: Keypair, owner: PublicKey, amount: bigint): Promise<void> {
  await send(
    c,
    [
      createAtaIdempotentIx({ payer: payer.publicKey, owner, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID }),
      mintToIx({ mint: USDT_MINT, destination: ata(owner), authority: authority.publicKey, amount, tokenProgram: TOKEN_2022_PROGRAM_ID }),
    ],
    [payer, authority],
  );
}

/** A plain Solana Pay payment from an ordinary wallet: transferChecked with the reference as a read-only key. */
export async function payWithReference(c: Connection, from: Keypair, to: PublicKey, amount: bigint, reference: PublicKey): Promise<string> {
  const ix = transferCheckedIx({
    source: ata(from.publicKey),
    mint: USDT_MINT,
    destination: ata(to),
    owner: from.publicKey,
    amount,
    decimals: 6,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
  });
  ix.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
  return send(c, [ix], [from]);
}

export async function policyOf(c: Connection, wallet: PublicKey, agent: PublicKey) {
  const info = await c.getAccountInfo(agentPda(wallet, agent));
  return info ? decodeAgentPolicy(info.data) : null;
}

export { PLANNED_RELYING_PARTIES };
