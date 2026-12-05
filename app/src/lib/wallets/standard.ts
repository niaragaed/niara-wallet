// Wallet Standard wallets (browser extensions, in-app wallet browsers, and MWA on Android Chrome,
// which registers itself as one): discovery, connect, and paying /api/pay's transaction.
// The same stack and versions as niara-site (src/components/web3/SolanaWalletProvider.tsx).
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { StandardConnect, StandardDisconnect, type StandardConnectFeature, type StandardDisconnectFeature } from "@wallet-standard/features";
import {
  SolanaSignAndSendTransaction,
  SolanaSignTransaction,
  type SolanaSignAndSendTransactionFeature,
  type SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";
import { PublicKey, Transaction } from "@solana/web3.js";
import { PAY_CHAIN, PayError, classifyWalletError, requestPayment, sameMessage, sendSigned, signatureToString, type PayTarget } from "./pay.ts";

/** A wallet that can connect and sign (or sign and send) a legacy Solana transaction. */
export function canPay(wallet: Wallet): boolean {
  const f = wallet.features as Record<string, { supportedTransactionVersions?: readonly unknown[] } | undefined>;
  const legacy = (k: string) => f[k]?.supportedTransactionVersions?.includes("legacy") ?? false;
  return StandardConnect in f && wallet.chains.some((c) => c.startsWith("solana:")) && (legacy(SolanaSignAndSendTransaction) || legacy(SolanaSignTransaction));
}

/** Calls `onChange` with the usable wallets now and whenever one registers or leaves. */
export function watchWallets(onChange: (wallets: Wallet[]) => void): () => void {
  const api = getWallets();
  const refresh = () => onChange(api.get().filter(canPay));
  refresh();
  const off = [api.on("register", refresh), api.on("unregister", refresh)];
  return () => off.forEach((f) => f());
}

/** Connects and returns the wallet's first Solana account. */
export async function connectWallet(wallet: Wallet): Promise<WalletAccount> {
  try {
    const { accounts } = await (wallet.features as StandardConnectFeature)[StandardConnect].connect();
    const all = accounts.length ? accounts : wallet.accounts;
    const account = all.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? all[0];
    if (!account) throw new PayError("failed", "the wallet shared no Solana account");
    return account;
  } catch (e) {
    throw classifyWalletError(e);
  }
}

export async function disconnectWallet(wallet: Wallet): Promise<void> {
  await (wallet.features as Partial<StandardDisconnectFeature>)[StandardDisconnect]?.disconnect().catch(() => undefined);
}

/**
 * Pays the charge from `account`: /api/pay's transaction, checked, then signed and sent by the wallet
 * (or signed by it and sent by the page, unchanged). Returns the transaction signature.
 */
export async function payWithStandardWallet(
  wallet: Wallet,
  account: WalletAccount,
  target: PayTarget,
  send: (raw: Buffer) => Promise<string>,
  fetcher?: typeof fetch,
): Promise<string> {
  const unsigned = await requestPayment(target, new PublicKey(account.address), fetcher);
  const bytes = unsigned.serialize({ requireAllSignatures: false, verifySignatures: false });
  const f = wallet.features as Partial<SolanaSignAndSendTransactionFeature & SolanaSignTransactionFeature>;
  try {
    const sendFeature = f[SolanaSignAndSendTransaction];
    if (sendFeature?.supportedTransactionVersions.includes("legacy")) {
      const [out] = await sendFeature.signAndSendTransaction({ account, transaction: bytes, chain: PAY_CHAIN, options: { preflightCommitment: "confirmed" } });
      if (!out) throw new PayError("failed", "the wallet returned no signature");
      return signatureToString(out.signature);
    }
    const signFeature = f[SolanaSignTransaction];
    if (!signFeature?.supportedTransactionVersions.includes("legacy")) throw new PayError("unsupported", `${wallet.name} cannot sign this payment`);
    const [out] = await signFeature.signTransaction({ account, transaction: bytes, chain: PAY_CHAIN });
    if (!out) throw new PayError("failed", "the wallet returned no signed transaction");
    const signed = Transaction.from(out.signedTransaction);
    // The wallet may only add the signature: anything else is refused here (and by /api/rpc).
    if (!sameMessage(unsigned, signed)) throw new PayError("tampered", "the wallet changed the payment");
    return await sendSigned(signed, send);
  } catch (e) {
    throw classifyWalletError(e);
  }
}
