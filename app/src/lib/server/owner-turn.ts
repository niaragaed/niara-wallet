// The retry turn (W7j task A), owner-order.ts's last piece.
//
// W6e showed what a refused device's retry races against: not a stale read of the winning action
// (the retry read the nonce after it, at "processed"), but the NEXT owner action of the wallet. The
// device that won paid, then saved the payee to its contacts, which opened a charges session: a
// second owner action, sent 0.36 s before the refused device confirmed again, that took the very
// nonce the retry had just read. The retry was refused a second time.
//
// So a stale-nonce refusal now reserves the wallet's owner order for the refused device: the
// relayer keeps the owner lock for RETRY_TURN_SEC (owner-order.ts) and gives its token to that
// device with the wallet's nonce, read under the lock once the winner settled, at the same
// commitment as the simulation and no older than the winner's slot. Every other owner action of
// the wallet waits; the retry that carries the token takes the lock over, signs that nonce, and is
// the next owner action to land.
//
// A turn holds a wallet's actions back for a few seconds, so only the owner's own refused request
// earns one, checked here off-chain exactly where the program checks it on-chain (the program
// refuses a stale nonce before it looks at any signature, so a BadNonce simulation proves nothing
// by itself): every precompile key is a passkey of the wallet, every signature verifies, and each
// clientDataJSON signs this request's own action, nonce and expiry; the request has not expired;
// its nonce is below the wallet's. And each signed request earns at most one turn, and never one
// that the relayer already sent: a request copied from the chain cannot block the wallet.
import "server-only";
import { p256 } from "@noble/curves/nist";
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { DISC, decodeWallet } from "../accounts.ts";
import { Reader, equalBytes, hex, toBase64Url } from "../bytes.ts";
import { readAction } from "../cosign.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, SECP256R1_PROGRAM_ID, configPda, executePayloadHash, sha256 } from "../niara.ts";
import { kv } from "./kv.ts";
import { processMap } from "./memory.ts";

/** How long a refused device keeps the wallet's next owner action (owner-order.ts keeps the lock that long). */
export const RETRY_TURN_SEC = 20;
/** How long the relayer remembers a signed request it sent or gave a turn: past the longest request validity (30 min). */
const CHALLENGE_MEMORY_SEC = 31 * 60;
/** How long the relayer remembers the slot of a wallet's last settled owner action. */
const SLOT_MEMORY_SEC = 10 * 60;

/** One owner request as the relayer received it: what its passkeys signed, decoded from its instructions. */
export interface OwnerRequest {
  wallet: PublicKey;
  nonce: bigint;
  expiresAt: bigint;
  /** The execute payload hash every assertion must sign (execute_payload_hash). */
  payload: Uint8Array;
  signers: { pubkey: Uint8Array; signature: Uint8Array; message: Uint8Array; clientDataJSON: Uint8Array }[];
}

const CLIENT_DATA_PREFIX = '{"type":"webauthn.get","challenge":"';

/** The precompile's self-contained signatures (relay-policy.ts already refused any other layout). */
function precompileSignatures(data: Uint8Array): { pubkey: Uint8Array; signature: Uint8Array; message: Uint8Array }[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = data[0] ?? 0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const at = 2 + 14 * i;
    if (at + 14 > data.length) throw new Error("precompile offsets");
    const [sigOff, sigIx, pkOff, pkIx, msgOff, msgLen, msgIx] = [0, 2, 4, 6, 8, 10, 12].map((o) => view.getUint16(at + o, true)) as [number, number, number, number, number, number, number];
    if (sigIx !== 0xffff || pkIx !== 0xffff || msgIx !== 0xffff) throw new Error("precompile: data in another instruction");
    if (pkOff + 33 > data.length || sigOff + 64 > data.length || msgOff + msgLen > data.length) throw new Error("precompile bounds");
    out.push({ pubkey: data.slice(pkOff, pkOff + 33), signature: data.slice(sigOff, sigOff + 64), message: data.slice(msgOff, msgOff + msgLen) });
  }
  return out;
}

/**
 * Decodes the owner request in `ixs` ([..., precompile, execute]) the way the program reads it:
 * `origins` are the config's relying party origins in on-chain order (compact clientDataJSON).
 * null when there is none or it is malformed.
 */
export async function parseOwnerRequest(ixs: readonly TransactionInstruction[], origins: readonly string[]): Promise<OwnerRequest | null> {
  try {
    const pre = ixs.filter((ix) => ix.programId.equals(SECP256R1_PROGRAM_ID));
    // `execute`, or `execute_proposal` (W7j: an agent's proposal; its first argument is the agent).
    const isOwnerIx = (d: Uint8Array) => equalBytes(d.subarray(0, 8), DISC.ixExecute) || equalBytes(d.subarray(0, 8), DISC.ixExecuteProposal);
    const exec = ixs.filter((ix) => ix.programId.equals(PROGRAM_ID) && isOwnerIx(ix.data));
    if (pre.length !== 1 || exec.length !== 1) return null;
    const sigs = precompileSignatures(Uint8Array.from(pre[0]!.data));
    const data = Uint8Array.from(exec[0]!.data);
    const wallet = exec[0]!.keys[2]!.pubkey;
    const r = new Reader(data.subarray(8));
    const origin = equalBytes(data.subarray(0, 8), DISC.ixExecuteProposal) ? new PublicKey(r.bytes(32)) : null;
    const action = readAction(r);
    const nonce = r.u64();
    const expiresAt = r.i64();
    const payload = await executePayloadHash(DEVNET_CHAIN_TAG, wallet, action, nonce, expiresAt, PROGRAM_ID, origin);
    const challenge = toBase64Url(payload);
    const jsons: Uint8Array[] = [];
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const variant = r.u8();
      if (variant === 0) jsons.push(Uint8Array.from(r.bytes(r.u32())));
      else if (variant === 1) {
        const origin = origins[r.u8()];
        const rest = new TextDecoder().decode(r.bytes(r.u32()));
        if (origin === undefined) return null;
        jsons.push(new TextEncoder().encode(`${CLIENT_DATA_PREFIX}${challenge}","origin":"${origin}","crossOrigin":false${rest}`));
      } else if (variant === 2) {
        const same = jsons[r.u8()];
        if (!same) return null;
        jsons.push(same);
      } else return null;
    }
    if (r.remaining !== 0 || count !== sigs.length || count === 0) return null;
    return { wallet, nonce, expiresAt, payload, signers: sigs.map((s, i) => ({ ...s, clientDataJSON: jsons[i]! })) };
  } catch {
    return null;
  }
}

/**
 * True when `req` is the wallet owner's own request that only lost the nonce race: every signer is
 * one of `passkeys` with a valid signature over authenticatorData || sha256(clientDataJSON), user
 * present and verified, and every clientDataJSON is a webauthn.get over this request's payload;
 * the request has not expired and its nonce is below `walletNonce` (the program's other checks,
 * origins included, still run on-chain when the retry is sent).
 */
export async function ownersRefusedRequest(req: OwnerRequest, passkeys: readonly Uint8Array[], walletNonce: bigint, nowSec: number): Promise<boolean> {
  if (req.nonce >= walletNonce || BigInt(nowSec) > req.expiresAt) return false;
  const challenge = toBase64Url(req.payload);
  for (const s of req.signers) {
    if (!passkeys.some((p) => equalBytes(p, s.pubkey))) return false;
    if (s.message.length < 37 + 32) return false;
    const auth = s.message.subarray(0, s.message.length - 32);
    if ((auth[32]! & 0x05) !== 0x05) return false;
    if (!equalBytes(s.message.subarray(s.message.length - 32), await sha256(s.clientDataJSON))) return false;
    let client: { type?: unknown; challenge?: unknown };
    try {
      client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(s.clientDataJSON));
    } catch {
      return false;
    }
    if (client.type !== "webauthn.get" || client.challenge !== challenge) return false;
    try {
      if (!p256.verify(s.signature, await sha256(s.message), s.pubkey, { prehash: false, lowS: false })) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// ------------------------------------------------------------------ what the relayer remembers

const memory = processMap<string, { value: string; expiresAt: number }>("owner-turn:memory");
const challengeKey = (payload: Uint8Array) => `niara-wallet:owner-challenge:${hex(payload)}`;
const slotKey = (wallet: string) => `niara-wallet:owner-slot:${wallet}`;

async function put(key: string, value: string, ttlSec: number, onlyIfAbsent: boolean): Promise<boolean> {
  const res = await kv(["SET", key, value, ...(onlyIfAbsent ? ["NX"] : []), "EX", String(ttlSec)]);
  if (res) return res.result === "OK";
  const now = Date.now();
  const cur = memory.get(key);
  if (onlyIfAbsent && cur && cur.expiresAt > now) return false;
  memory.set(key, { value, expiresAt: now + ttlSec * 1000 });
  return true;
}

async function get(key: string): Promise<string | null> {
  const res = await kv(["GET", key]);
  if (res) return typeof res.result === "string" ? res.result : null;
  const cur = memory.get(key);
  return cur && cur.expiresAt > Date.now() ? cur.value : null;
}

/** The relayer is about to send this signed request: it can never earn a turn afterwards (a copy from the chain). */
export function rememberSent(req: OwnerRequest): Promise<boolean> {
  return put(challengeKey(req.payload), "sent", CHALLENGE_MEMORY_SEC, false);
}

/** True the first time a signed request asks for a turn, if the relayer never sent it. */
export function firstTurnOf(req: OwnerRequest): Promise<boolean> {
  return put(challengeKey(req.payload), "turn", CHALLENGE_MEMORY_SEC, true);
}

/** The slot at which the wallet's last owner action settled (landed or failed): reads must be at least this new. */
export async function settledSlot(wallet: string): Promise<number | undefined> {
  const v = Number(await get(slotKey(wallet)));
  return Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

export async function rememberSettledSlot(wallet: string, slot: number): Promise<void> {
  const cur = (await settledSlot(wallet)) ?? 0;
  if (slot > cur) await put(slotKey(wallet), String(slot), SLOT_MEMORY_SEC, false);
}

// ------------------------------------------------------------------ chain reads

/** True for the RPC's "minimum context slot has not been reached" (a node behind the one that saw the winner). */
export function behindMinContextSlot(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === -32016 || /minimum context slot/i.test(e instanceof Error ? e.message : String(e));
}

/**
 * Runs `read` until the RPC node has reached `minContextSlot` (a load-balanced RPC can answer from a
 * node a few slots behind the one that saw the winning action): at most `tries` attempts.
 */
export async function atLeastSlot<T>(read: () => Promise<T>, tries = 12, waitMs = 250): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (!behindMinContextSlot(e) || i >= tries) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

/** The wallet's nonce and passkeys at "processed" (the simulation's commitment), no older than `minContextSlot`. */
export async function walletNow(connection: Connection, wallet: PublicKey, minContextSlot?: number): Promise<{ nonce: bigint; passkeys: Uint8Array[]; slot: number } | null> {
  const res = await atLeastSlot(() => connection.getAccountInfoAndContext(wallet, { commitment: "processed", minContextSlot }));
  if (!res.value || !res.value.owner.equals(PROGRAM_ID)) return null;
  const w = decodeWallet(res.value.data);
  return { nonce: w.nonce, passkeys: w.passkeys.map((p) => p.pubkey), slot: res.context.slot };
}

let origins: { at: number; list: Promise<string[]> } | null = null;
/** The config's relying party origins, in on-chain order (compact clientDataJSON names one by index). */
export function configOrigins(connection: Connection): Promise<string[]> {
  if (origins && Date.now() - origins.at < 10 * 60_000) return origins.list;
  const list = connection.getAccountInfo(configPda(), "confirmed").then((info) => {
    if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.config)) throw new Error("config not found");
    const r = new Reader(info.data);
    r.bytes(8 + 32);
    r.string();
    return r.vec((r) => {
      r.bytes(32);
      return r.string();
    });
  });
  origins = { at: Date.now(), list };
  list.catch(() => (origins = null));
  return list;
}
