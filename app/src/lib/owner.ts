// Owner actions from the browser: read the wallet nonce, ask the passkey to sign
// the exact action (challenge = execute payload hash), and send
// [precompile, execute] through the relayer. The relayer only pays the fee.
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { RelayError, STALE_NONCE, type StaleRetry, configInfo, configOrigins, connection, fetchMint, fetchWallet, isNiaraWallet, relay, relayerPubkey, type TokenMeta } from "./chain.ts";
import { approvalPolicy, type WalletAccount } from "./accounts.ts";
import { equalBytes, hex } from "./bytes.ts";
import { COSIGN_TTL_SEC, CosignError, verifyCosign, type CosignRequest } from "./cosign.ts";
import { recheckPasskeys } from "./engine.ts";
import { getAssertion, type PrfRequest } from "./passkey.ts";
import { requireProgramCapability } from "./program-client.ts";
import type { Session } from "./session.ts";
import { associatedTokenAddress, createAtaIdempotentIx } from "./spl.ts";
import {
  DEVNET_CHAIN_TAG,
  PROGRAM_ID,
  executePayloadHash,
  ownerInstructions,
  requiredApprovals,
  type ActionAccounts,
  type WalletAction,
} from "./niara.ts";

/** How long a signed owner request stays valid (the program checks it). */
export const OWNER_REQUEST_TTL_SEC = 300;

export class OwnerActionError extends Error {
  /**
   * "stale": the wallet's nonce or the request's expiry changed since the page showed what will be signed.
   * "self-removal": a device may never remove itself.
   */
  readonly code: "no-wallet" | "unknown-passkey" | "no-token-account" | "stale" | "self-removal";
  constructor(code: OwnerActionError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Thrown by runOwnerAction when the wallet needs more passkeys than this
 * device: `request` already holds this device's approval and goes to the
 * next device as a /cosign link.
 */
export class NeedsApproval extends Error {
  readonly request: CosignRequest;
  readonly required: number;
  constructor(request: CosignRequest, required: number) {
    super(`This action needs approval from ${required} devices`);
    this.request = request;
    this.required = required;
  }
}

/**
 * After a stale-nonce refusal, per wallet: the nonce the relayer read once the winning action
 * settled, the slot of that read, and the retry turn it reserved for this device (owner-order.ts).
 * The device's next owner action reads the wallet no older than that slot and, signed at that
 * nonce, sends the turn: it is then the wallet's next owner action, whatever another device does.
 */
const retries = new Map<string, StaleRetry>();

/** Test hook: what this device keeps for its retry. */
export function pendingRetry(wallet: PublicKey): StaleRetry | undefined {
  return retries.get(wallet.toBase58());
}

/**
 * The wallet as an owner action must see it: at "processed", so the nonce already counts another
 * device's action that has just landed, and after a refusal no older than the relayer's own read.
 */
async function loadWallet(session: Session): Promise<WalletAccount> {
  const wallet = await fetchWallet(session.wallet, "processed", retries.get(session.wallet.toBase58())?.slot);
  if (!wallet) throw new OwnerActionError("no-wallet", "Wallet not found on devnet");
  if (!wallet.passkeys.some((p) => equalBytes(p.pubkey, session.passkeyPubkey))) {
    throw new OwnerActionError("unknown-passkey", "This passkey is not registered on the wallet");
  }
  return wallet;
}

/** How many devices `action` needs on this wallet right now. */
export async function approvalsNeeded(walletKey: PublicKey, action: WalletAction): Promise<number> {
  const wallet = await fetchWallet(walletKey, "processed");
  return wallet ? requiredApprovals(approvalPolicy(wallet), action) : 1;
}

async function signWith(session: Session, req: Pick<CosignRequest, "wallet" | "action" | "nonce" | "expiresAt" | "origin">, chainTag = DEVNET_CHAIN_TAG, prf?: PrfRequest) {
  const challenge = await executePayloadHash(chainTag, req.wallet, req.action, req.nonce, req.expiresAt, PROGRAM_ID, req.origin ?? null);
  const assertion = await getAssertion(session.rpId, challenge, session.credentialId, prf);
  return { pubkey: session.passkeyPubkey, assertion };
}

/** Sends a request that has enough approvals: [before..., precompile, execute]. */
async function submit(req: CosignRequest, before: TransactionInstruction[]): Promise<string> {
  // An action an agent proposed is sent as execute_proposal (W7j): refused here, in words, when the program lacks it.
  if (req.origin) await requireProgramCapability("executeProposal");
  const [payer, origins] = await Promise.all([relayerPubkey(), configOrigins().catch(() => [] as string[])]);
  const [pre, exec] = await ownerInstructions({
    payer,
    wallet: req.wallet,
    action: req.action,
    nonce: req.nonce,
    expiresAt: req.expiresAt,
    approvals: req.approvals.map((a) => ({ passkeyPubkey: a.pubkey, assertion: a.assertion })),
    origins,
    accounts: req.accounts,
    origin: req.origin ?? null,
  });
  // Two devices can still sign the same nonce (both read it before either action landed). The
  // program executes at most one of them (nonce == wallet.nonce, consumed in the same transaction),
  // so nothing is ever paid twice; the other is refused by the relayer before it is sent, or, if it
  // was sent, fails on-chain having moved nothing. Both come back as "stale": the page says so and
  // the user confirms again, signing the new nonce.
  // The retry turn goes only with a request signed at the nonce it was given for, and only once.
  const key = req.wallet.toBase58();
  const retry = retries.get(key);
  retries.delete(key);
  const turn = retry?.turn && req.nonce === retry.nonce && Date.now() < (retry.turnUntil ?? 0) ? retry.turn : undefined;
  let signature: string;
  try {
    signature = await relay([...before, pre, exec], turn);
  } catch (e) {
    if (e instanceof RelayError && e.code === STALE_NONCE) {
      if (e.retry) retries.set(key, e.retry);
      throw new OwnerActionError("stale", "Another device of this wallet sent an action first: this one was not sent and nothing moved. Review it and confirm again");
    }
    throw e;
  }
  // A device was removed (the relayer returns once the transaction is confirmed): ask the exchange
  // engine to cancel that passkey's resting orders now. Best effort, not awaited, never surfaced.
  if (req.action.kind === "removePasskey") void recheckPasskeys(req.wallet);
  return signature;
}

/**
 * Everything the passkey will sign for `action`, fixed BEFORE it is shown: the wallet's current
 * nonce, the request's expiry, the program config's chain tag, and the resulting challenge. A page
 * that shows these values passes them back to runOwnerAction (`prepared`), which signs exactly
 * them or refuses (code "stale") if the wallet moved on or the request expired.
 */
export interface PreparedOwnerAction {
  action: WalletAction;
  chainTag: string;
  nonce: bigint;
  expiresAt: bigint;
  /** Devices the action needs right now. */
  required: number;
  /** The 32 bytes the passkey will sign. */
  challenge: Uint8Array;
  /** The agent that proposed the action (approval link), part of the challenge; null for the owner's own. */
  origin: PublicKey | null;
}

/**
 * Every device removal goes through here, whatever screen starts it: a device may never remove
 * itself. Charges need nothing: they live on-chain, whoever created them, and a charges session
 * opened by the removed device stops working on-chain at once (the program checks that its device
 * is still on the wallet).
 */
export async function prepareRemoval(session: Session, pubkey: Uint8Array): Promise<{ device: string }> {
  if (equalBytes(pubkey, session.passkeyPubkey)) {
    throw new OwnerActionError("self-removal", "A device cannot remove itself: remove it from another device of the wallet");
  }
  return { device: hex(pubkey) };
}

/** Seconds before its expiry when a prepared request is no longer offered (time to tap the passkey and land). */
export const PREPARED_MARGIN_SEC = 20;

/** `origin`: the agent that proposed `action` (an approval link): the chain then records it (`execute_proposal`). */
export async function prepareOwnerAction(session: Session, action: WalletAction, origin: PublicKey | null = null): Promise<PreparedOwnerAction> {
  if (origin) await requireProgramCapability("executeProposal");
  const [wallet, config] = await Promise.all([loadWallet(session), configInfo()]);
  const required = requiredApprovals(approvalPolicy(wallet), action);
  const ttl = required > 1 ? COSIGN_TTL_SEC : OWNER_REQUEST_TTL_SEC;
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + ttl);
  const challenge = await executePayloadHash(config.chainTag, session.wallet, action, wallet.nonce, expiresAt, PROGRAM_ID, origin);
  return { action, chainTag: config.chainTag, nonce: wallet.nonce, expiresAt, required, challenge, origin };
}

/**
 * Signs `action` with this device's passkey and sends it. If the wallet's
 * policy needs more devices, throws NeedsApproval with this device's
 * approval inside (nothing is sent). With `prepared`, signs exactly the
 * nonce, expiry and chain tag that were shown, or throws OwnerActionError "stale".
 */
export async function runOwnerAction(
  session: Session,
  action: WalletAction,
  opts: {
    accounts?: ActionAccounts;
    before?: TransactionInstruction[];
    prepared?: PreparedOwnerAction;
    removal?: { device: string };
    /** Called with the signed request before it is sent (the charges session keeps the assertion as its delegation). */
    onSigned?: (req: CosignRequest) => void;
    /** Also ask the passkey for its PRF output in the same prompt (contacts' device key). */
    prf?: PrfRequest;
    /** The agent that proposed the action (approval link); with `prepared`, it must be the prepared one. */
    origin?: PublicKey | null;
  } = {},
): Promise<string> {
  // A removal is never signed unless prepareRemoval ran for that device.
  if (action.kind === "removePasskey" && opts.removal?.device !== hex(action.pubkey)) await prepareRemoval(session, action.pubkey);
  const wallet = await loadWallet(session);
  const required = requiredApprovals(approvalPolicy(wallet), action);
  const ttl = required > 1 ? COSIGN_TTL_SEC : OWNER_REQUEST_TTL_SEC;
  const p = opts.prepared;
  const origin = p ? p.origin : (opts.origin ?? null);
  if (p && (opts.origin ?? null)?.toBase58() !== p.origin?.toBase58()) throw new OwnerActionError("stale", "The request shown is not the one being signed; review it again");
  let chainTag = DEVNET_CHAIN_TAG;
  let nonce = wallet.nonce;
  let expiresAt = BigInt(Math.floor(Date.now() / 1000) + ttl);
  if (p) {
    if (p.action !== action) throw new OwnerActionError("stale", "The request shown is not the one being signed; review it again");
    if (wallet.nonce !== p.nonce) throw new OwnerActionError("stale", "The wallet changed since this request was shown (another action was approved); review it again");
    if (BigInt(Math.floor(Date.now() / 1000) + PREPARED_MARGIN_SEC) >= p.expiresAt) throw new OwnerActionError("stale", "The request shown has expired; review it again");
    const again = await executePayloadHash(p.chainTag, session.wallet, action, p.nonce, p.expiresAt, PROGRAM_ID, origin);
    if (!equalBytes(again, p.challenge)) throw new OwnerActionError("stale", "The challenge does not match what was shown; review it again");
    [chainTag, nonce, expiresAt] = [p.chainTag, p.nonce, p.expiresAt];
  }
  const base = {
    wallet: session.wallet,
    action,
    nonce,
    expiresAt,
    accounts: opts.accounts ?? {},
    note: "",
    origin,
  };
  const req: CosignRequest = { ...base, approvals: [await signWith(session, base, chainTag, opts.prf)] };
  if (required > 1) throw new NeedsApproval(req, required);
  opts.onSigned?.(req);
  return submit(req, opts.before ?? []);
}

/**
 * A request with no approval yet, for an action this device cannot sign
 * (a new device asking to be added).
 */
export async function proposeAction(walletKey: PublicKey, action: WalletAction, note: string): Promise<CosignRequest> {
  const wallet = await fetchWallet(walletKey, "processed");
  if (!wallet) throw new OwnerActionError("no-wallet", "Wallet not found on devnet");
  return {
    wallet: walletKey,
    action,
    nonce: wallet.nonce,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + COSIGN_TTL_SEC),
    accounts: {},
    approvals: [],
    note,
  };
}

/** Checks a /cosign request against the chain (throws CosignError) and says how many approvals it needs. */
export async function checkCosign(req: CosignRequest, nowSec: number): Promise<{ wallet: WalletAccount; required: number }> {
  const wallet = await fetchWallet(req.wallet, "processed");
  if (!wallet) throw new CosignError("wallet not found on devnet");
  const origins = await configOrigins().catch(() => undefined);
  await verifyCosign(req, wallet, { chainTag: DEVNET_CHAIN_TAG, nowSec, origins });
  return { wallet, required: requiredApprovals(approvalPolicy(wallet), req.action) };
}

/**
 * Adds this device's approval to `req`. Sends the transaction when the
 * approvals are enough, otherwise returns the request for the next device.
 */
export async function cosign(
  session: Session,
  req: CosignRequest,
  nowSec: number,
): Promise<{ signature: string } | { request: CosignRequest; required: number }> {
  if (!session.wallet.equals(req.wallet)) throw new CosignError("this request is for another wallet");
  const { required } = await checkCosign(req, nowSec);
  await loadWallet(session);
  if (req.approvals.some((a) => equalBytes(a.pubkey, session.passkeyPubkey))) {
    throw new CosignError("this device has already approved; open the link on another device");
  }
  // A removal approved here: never by the device being removed.
  if (req.action.kind === "removePasskey") {
    if (equalBytes(req.action.pubkey, session.passkeyPubkey)) throw new CosignError("a device cannot approve its own removal");
    await prepareRemoval(session, req.action.pubkey);
  }
  const next: CosignRequest = { ...req, approvals: [...req.approvals, await signWith(session, req)] };
  if (next.approvals.length < required) return { request: next, required };
  let before: TransactionInstruction[] = [];
  const a = req.action;
  if (a.kind === "transferToken") {
    const plan = await tokenTransferPlan(req.wallet, a.recipient, a.mint);
    next.accounts = plan.accounts;
    before = plan.before;
  }
  return { signature: await submit(next, before) };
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
