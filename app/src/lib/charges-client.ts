// Browser side of charges (lib/charges.ts, lib/charge-chain.ts, /api/charges/*).
//
// Charges live on-chain. The owner's 12-hour charges session is opened with ONE passkey tap: the
// execute WalletAction::OpenChargeSession registers a non-extractable P-256 key of this device
// (charge-session-key.ts) on-chain as a charge-only key, and the same assertion is kept as the
// delegation that signs contacts and agent names. Inside the session, creating and revoking a
// charge needs no passkey prompt: the session key signs, the program checks the signature through
// the secp256r1 precompile, and the relayer pays the fee and advances the rent (refunded when the
// charge closes). Without a valid session, the first create opens one (the one tap).
//
// After the charge is created on-chain, its label and message go to the owner's list in the store,
// which accepts them only when they match the label hash on the charge account.
import { PublicKey } from "@solana/web3.js";
import { equalBytes, fromHex, hex, toBase64Url } from "./bytes.ts";
import { CHARGE_SESSION_TTL_SEC, listProofMessage, type ChargeIndex, type PublicCharge, type SessionDelegation, type StoredCharge, type WriteProof } from "./charges.ts";
import { forgetSessionKey, generateSessionKey, loadSessionKey, saveSessionKey, signForPrecompile, signWithSessionKey, type ChargeSessionKey } from "./charge-session-key.ts";
import { getAssertion, type PrfRequest } from "./passkey.ts";
import { chargeChallenge } from "./charges.ts";
import { agentNameMessage, verifiedAgentNames, validateAgentName, type AgentName } from "./agent-names.ts";
import type { AccountReader } from "./charge-verify.ts";
import type { ChargeStateJson } from "./charge-chain.ts";
import { labelHash } from "./charge-chain.ts";
import type { Session } from "./session.ts";
import type { Contact } from "./contacts.ts";
import { ContactsNeedSession, VaultConflict, type ContactsApi, type VaultSnapshot } from "./contacts-engine.ts";
import { chainNowSec, configInfo, connection, expiryBaseSec, relay, relayerPubkey } from "./chain.ts";
import { DISC } from "./accounts.ts";
import { checkChargeUnits, isChargeMint, type Currency } from "./currencies.ts";
import {
  PROGRAM_ID,
  chargeSessionPda,
  compressP256,
  createChargeIx,
  decodeChargeSessionAccount,
  revokeChargeIx,
  secp256r1Instruction,
  sessionPayloadHash,
  type SessionOp,
} from "./niara.ts";
import { runOwnerAction } from "./owner.ts";
import type { CosignRequest } from "./cosign.ts";

export class ChargesApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; error?: string };
  if (!res.ok || json.ok === false) throw new ChargesApiError(res.status, json.code ?? "error", json.error ?? `HTTP ${res.status}`);
  return json as T;
}

const nowSec = () => Math.floor(Date.now() / 1000);
/** How much shorter than 12 hours a new session asks for (counted from chain.ts expiryBaseSec). */
export const SESSION_EXPIRY_MARGIN_SEC = 10 * 60;
const freshNonce = (session: Session) => call<{ nonce: string; chainTag: string }>("/api/charges/nonce", { method: "POST", body: { wallet: session.wallet.toBase58() } });

async function passkeyOver(session: Session, message: Uint8Array) {
  const a = await getAssertion(session.rpId, await chargeChallenge(message), session.credentialId);
  return {
    kind: "passkey" as const,
    passkey: hex(session.passkeyPubkey),
    authenticatorData: toBase64Url(a.authenticatorData),
    clientDataJSON: toBase64Url(a.clientDataJSON),
    signature: toBase64Url(a.signature),
  };
}

/** The list cookie: the session key signs a fresh server nonce; the server checks the on-chain session. */
async function openListCookie(session: Session, key: ChargeSessionKey): Promise<void> {
  const { nonce, chainTag } = await freshNonce(session);
  const signature = await signWithSessionKey(key.privateKey, listProofMessage({ chainTag, wallet: session.wallet, nonce }));
  await call("/api/charges/session", { method: "POST", body: { wallet: session.wallet.toBase58(), sessionKey: key.compressed, nonce, signature: toBase64Url(signature) } });
}

/**
 * Opens the owner's 12-hour session with ONE passkey tap: a new non-extractable key pair on this
 * device, registered on-chain (execute OpenChargeSession) as a charge-only key, and the list cookie.
 */
export async function openChargesSession(session: Session, prf?: PrfRequest): Promise<ChargeSessionKey> {
  const wallet = session.wallet.toBase58();
  const { privateKey, publicKey } = await generateSessionKey();
  const compressed = compressP256(publicKey);
  // The program refuses more than 12 hours by the CHAIN's clock, which can be far from this device's.
  const expiresAt = expiryBaseSec(await chainNowSec(), nowSec()) + CHARGE_SESSION_TTL_SEC - SESSION_EXPIRY_MARGIN_SEC;
  let signed: CosignRequest | null = null;
  await runOwnerAction(session, { kind: "openChargeSession", sessionKey: compressed, expiresAt: BigInt(expiresAt) }, { onSigned: (r) => (signed = r), prf });
  const req = signed as CosignRequest | null;
  const a = req?.approvals[0];
  if (!req || !a) throw new Error("the session was not signed");
  const delegation: Extract<SessionDelegation, { v: 2 }> = {
    v: 2,
    sessionKey: hex(publicKey),
    expiresAt,
    walletNonce: req.nonce.toString(),
    txExpiresAt: Number(req.expiresAt),
    proof: {
      kind: "passkey",
      passkey: hex(a.pubkey),
      authenticatorData: toBase64Url(a.assertion.authenticatorData),
      clientDataJSON: toBase64Url(a.assertion.clientDataJSON),
      signature: toBase64Url(a.assertion.signature),
    },
  };
  const key: ChargeSessionKey = { wallet, privateKey, publicKey: hex(publicKey), compressed: hex(compressed), delegation };
  await saveSessionKey(key);
  await openListCookie(session, key);
  return key;
}

/** True when this device holds a valid session key for the wallet (creating a charge needs no passkey). */
export async function hasChargeSession(session: Session): Promise<boolean> {
  return (await loadSessionKey(session.wallet.toBase58(), nowSec())) !== null;
}

/** This device's session key, opening a new session (one passkey tap) when there is none. */
async function sessionKeyFor(session: Session): Promise<ChargeSessionKey> {
  return (await loadSessionKey(session.wallet.toBase58(), nowSec())) ?? (await openChargesSession(session));
}

/** Errors that mean this device's on-chain session can no longer be used: drop it, the next action opens a new one. */
const SESSION_GONE = /SessionExpired|SessionDeviceRemoved|InvalidChargeAuthority|charges session has expired|no longer on the wallet|not an agent policy or charge session/i;
const sessionGone = (e: unknown) => {
  const logs = (e as { logs?: unknown }).logs;
  return SESSION_GONE.test(e instanceof Error ? e.message : "") || (Array.isArray(logs) && logs.some((l) => typeof l === "string" && SESSION_GONE.test(l)));
};

/** [precompile, instruction] signed by the session key at its current on-chain nonce, sent through the relayer. */
async function sendWithSession(session: Session, key: ChargeSessionKey, op: SessionOp, build: (payer: PublicKey, authority: PublicKey) => Promise<import("@solana/web3.js").TransactionInstruction>): Promise<string> {
  const compressed = fromHex(key.compressed);
  const authority = await chargeSessionPda(session.wallet, compressed);
  const info = await connection().getAccountInfo(authority, "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.chargeSession)) {
    await forgetSessionKey(session.wallet.toBase58());
    throw new Error("This device's charges session is not on-chain any more; try again to open a new one.");
  }
  const onChain = decodeChargeSessionAccount(info.data);
  const [{ chainTag }, payer] = await Promise.all([configInfo(), relayerPubkey()]);
  const payload = await sessionPayloadHash(chainTag, session.wallet, compressed, onChain.nonce, op);
  const signature = await signForPrecompile(key.privateKey, payload);
  const pre = secp256r1Instruction([{ pubkey: compressed, signature, message: payload }]);
  try {
    return await relay([pre, await build(payer, authority)]);
  } catch (e) {
    if (sessionGone(e)) await forgetSessionKey(session.wallet.toBase58());
    throw e;
  }
}

export interface NewCharge {
  reference: PublicKey;
  currency: Currency;
  amount: bigint;
  label: string;
  message: string;
  signature: string;
}

/**
 * Creates a charge on-chain in an allowlisted currency (currencies.ts) with the session key (one
 * passkey tap first if there is no session), then lists it with its label and message. The amount
 * is in base units of the currency's mint, whose decimals the caller read from the mint account;
 * it is checked again here against the currency's limit. The reference is fresh for every charge.
 */
export async function createCharge(
  session: Session,
  p: { reference: PublicKey; currency: Currency; decimals: number; amount: bigint; label: string; message: string },
): Promise<NewCharge> {
  if (!isChargeMint(p.currency.mint)) throw new Error(`${p.currency.code} is not an accepted charge currency`);
  checkChargeUnits(p.amount, p.currency, p.decimals);
  const mint = p.currency.mint;
  const key = await sessionKeyFor(session);
  const hash = await labelHash(p.label, p.message);
  const signature = await sendWithSession(session, key, { op: "create", reference: p.reference, mint, amount: p.amount, labelHash: hash }, (payer, authority) =>
    createChargeIx({ payer, signer: payer, wallet: session.wallet, authority, reference: p.reference, mint, amount: p.amount, labelHash: hash }),
  );
  await call<{ charge: ChargeIndex }>("/api/charges", { method: "POST", body: { wallet: session.wallet.toBase58(), reference: p.reference.toBase58(), label: p.label, message: p.message } });
  return { reference: p.reference, currency: p.currency, amount: p.amount, label: p.label, message: p.message, signature };
}

/**
 * Revokes an open charge on-chain: with the session key when this device has one (no prompt),
 * otherwise with one passkey tap (execute RevokeCharge). The rent goes back to whoever paid it.
 */
export async function revokeCharge(session: Session, reference: PublicKey, rentPayer: PublicKey): Promise<string> {
  const key = await loadSessionKey(session.wallet.toBase58(), nowSec());
  if (key) {
    return sendWithSession(session, key, { op: "revoke", reference }, async (payer, authority) =>
      revokeChargeIx({ signer: payer, wallet: session.wallet, authority, reference, rentPayer }),
    );
  }
  return runOwnerAction(session, { kind: "revokeCharge", reference }, { accounts: { rentPayer } });
}

/** Hides a paid, revoked or old charge from the list (the list session must be open). */
export async function removeCharge(reference: string): Promise<void> {
  await call(`/api/charges/${reference}`, { method: "POST", body: { action: "remove" } });
}

/** The owner's list (store entries; status comes from the chain). Throws ChargesApiError 401 when no session is open. */
export async function fetchCharges(): Promise<StoredCharge[]> {
  return (await call<{ charges: StoredCharge[] }>("/api/charges")).charges;
}

/** Opens the list cookie again with this device's session key, when it has one. false: a passkey tap is needed. */
export async function resumeListSession(session: Session): Promise<boolean> {
  const key = await loadSessionKey(session.wallet.toBase58(), nowSec());
  if (!key) return false;
  try {
    await openListCookie(session, key);
    return true;
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 400) {
      await forgetSessionKey(session.wallet.toBase58());
      return false;
    }
    throw e;
  }
}

/** What anyone holding the link may read (label, message, the server's view of the chain), or null when the reference is not listed. */
export async function fetchPublicCharge(reference: PublicKey | string): Promise<{ charge: PublicCharge; state: ChargeStateJson | null } | null> {
  try {
    return await call<{ charge: PublicCharge; state: ChargeStateJson | null }>(`/api/charges/${typeof reference === "string" ? reference : reference.toBase58()}`);
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * Names one agent (a label set by the owner, at most 32 characters; "" clears it). Signed by the
 * session key when one is valid on this device, otherwise by one passkey assertion.
 */
export async function setAgentName(session: Session, agent: string, name: string): Promise<AgentName> {
  const wallet = session.wallet.toBase58();
  const clean = validateAgentName(name);
  const key = await loadSessionKey(wallet, nowSec());
  const { nonce, chainTag } = await freshNonce(session);
  const at = nowSec();
  const message = agentNameMessage({ chainTag, wallet: session.wallet, agent: new PublicKey(agent), name: clean, nonce, at });
  const proof = key
    ? { kind: "session" as const, delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) }
    : await passkeyOver(session, message);
  return (await call<{ name: AgentName }>("/api/charges/agent-names", { method: "POST", body: { wallet, agent, name: clean, nonce, at, proof } })).name;
}

/**
 * The owner's agent names whose signature verifies against the wallet's on-chain keys, by agent
 * key. Empty when no list session is open (the short key is shown instead).
 */
export async function fetchAgentNames(session: Session, chain: AccountReader): Promise<Map<string, string>> {
  let names: AgentName[];
  try {
    names = (await call<{ names: AgentName[] }>("/api/charges/agent-names")).names;
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 401) return new Map();
    throw e;
  }
  return verifiedAgentNames(chain, session.wallet.toBase58(), names);
}

// ---------------------------------------------------------------- contacts (docs/contacts-e2e-design.md)

/** The owner's proof over `message`: the session key when one is valid on this device, otherwise one passkey assertion. */
/** Always one passkey prompt over `message` (no session key): the contacts device-key binding (W7b). */
export function passkeyAssertion(session: Session, message: Uint8Array): Promise<WriteProof> {
  return passkeyOver(session, message);
}

export async function ownerProof(session: Session, message: Uint8Array): Promise<WriteProof> {
  const key = await loadSessionKey(session.wallet.toBase58(), nowSec());
  return key ? { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) } : await passkeyOver(session, message);
}

/** The encrypted contacts' server side (/api/charges/contacts-vault), for the engine (contacts-engine.ts). */
export function contactsApi(session: Session): ContactsApi {
  const wallet = session.wallet.toBase58();
  const post = (body: Record<string, unknown>) => call("/api/charges/contacts-vault", { method: "POST", body: { wallet, ...body } });
  const needSession = (e: unknown) => (e instanceof ChargesApiError && e.status === 401 ? new ContactsNeedSession() : e);
  return {
    async read() {
      try {
        return await call<VaultSnapshot>("/api/charges/contacts-vault");
      } catch (e) {
        throw needSession(e);
      }
    },
    async writeVault(vault, prevSeq) {
      try {
        await post({ action: "vault", vault, prevSeq });
      } catch (e) {
        if (e instanceof ChargesApiError && e.status === 409 && (e.code === "conflict" || e.code === "busy")) throw new VaultConflict();
        throw e;
      }
    },
    async writeRecipient(recipient) {
      await post({ action: "recipient", recipient });
    },
    async legacy() {
      try {
        return (await call<{ contacts: Contact[] }>("/api/charges/contacts")).contacts;
      } catch (e) {
        throw needSession(e);
      }
    },
    async deleteLegacy(p) {
      await post({ action: "delete-legacy", ...p });
    },
    async deleteAll(tombstone, prevSeq) {
      try {
        await post({ action: "delete-all", tombstone, prevSeq });
      } catch (e) {
        if (e instanceof ChargesApiError && e.status === 409 && (e.code === "conflict" || e.code === "busy")) throw new VaultConflict();
        throw e;
      }
    },
    async nonce() {
      return (await freshNonce(session)).nonce;
    },
  };
}
