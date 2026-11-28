// Owner actions from the browser: read the wallet nonce, ask the passkey to sign
// the exact action (challenge = execute payload hash), and send
// [precompile, execute] through the relayer. The relayer only pays the fee.
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { connection, fetchMint, fetchWallet, isNiaraWallet, relay, relayerPubkey, type TokenMeta } from "./chain.ts";
import { equalBytes } from "./bytes.ts";
import { getAssertion } from "./passkey.ts";
import type { Session } from "./session.ts";
import { associatedTokenAddress, createAtaIdempotentIx } from "./spl.ts";
import {
  DEVNET_CHAIN_TAG,
  executePayloadHash,
  ownerInstructions,
  type ActionAccounts,
  type WalletAction,
} from "./niara.ts";

/** How long a signed owner request stays valid (the program checks it). */
export const OWNER_REQUEST_TTL_SEC = 300;

export class OwnerActionError extends Error {
  readonly code: "no-wallet" | "unknown-passkey" | "no-token-account";
  constructor(code: OwnerActionError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export async function runOwnerAction(
  session: Session,
  action: WalletAction,
  opts: { accounts?: ActionAccounts; before?: TransactionInstruction[] } = {},
): Promise<string> {
  const [payer, wallet] = await Promise.all([relayerPubkey(), fetchWallet(session.wallet)]);
  if (!wallet) throw new OwnerActionError("no-wallet", "Wallet not found on devnet");
  if (!wallet.passkeys.some((p) => equalBytes(p.pubkey, session.passkeyPubkey))) {
    throw new OwnerActionError("unknown-passkey", "This passkey is not registered on the wallet");
  }
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + OWNER_REQUEST_TTL_SEC);
  const challenge = await executePayloadHash(DEVNET_CHAIN_TAG, session.wallet, action, wallet.nonce, expiresAt);
  const assertion = await getAssertion(session.rpId, challenge, session.credentialId);
  const [pre, exec] = await ownerInstructions({
    payer,
    wallet: session.wallet,
    action,
    nonce: wallet.nonce,
    expiresAt,
    passkeyPubkey: session.passkeyPubkey,
    assertion,
    accounts: opts.accounts,
  });
  return relay([...(opts.before ?? []), pre, exec]);
}

/**
 * Accounts and setup for a token transfer to `recipient` (a wallet address,
 * not a token account). If the recipient has no token account yet and is a
 * Niara wallet, the relayer creates it in the same transaction.
 */
export async function tokenTransferPlan(
  from: PublicKey,
  recipient: PublicKey,
  mint: PublicKey,
): Promise<{ token: TokenMeta; accounts: ActionAccounts; before: TransactionInstruction[] }> {
  const token = await fetchMint(mint);
  const source = associatedTokenAddress(from, mint, token.tokenProgram);
  const destination = associatedTokenAddress(recipient, mint, token.tokenProgram);
  const before: TransactionInstruction[] = [];
  if (!(await connection().getAccountInfo(destination))) {
    if (!(await isNiaraWallet(recipient))) {
      throw new OwnerActionError("no-token-account", "The recipient has no account for this token yet");
    }
    before.push(createAtaIdempotentIx({ payer: await relayerPubkey(), owner: recipient, mint, tokenProgram: token.tokenProgram }));
  }
  return { token, accounts: { source, destination, tokenProgram: token.tokenProgram }, before };
}
