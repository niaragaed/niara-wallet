// POST /api/relay: the fee relayer (devnet only). It rebuilds the transaction
// with itself as fee payer, accepts only the instructions in relay-policy.ts,
// and can never move a wallet's funds: every owner action is authorized by the
// passkey signature checked on-chain, which the relayer cannot produce or change.
import { NextResponse } from "next/server";
import { fromWire, type RelayResponse } from "@/lib/wire";
import { planRelay, RelayRejected } from "@/lib/server/relay-policy";
import { clientIp, ensureDevnet, isNiaraWallet, secretKeypair, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStore, sharedStoreMissing } from "@/lib/server/rate-limit";
import { acquireLock, extendLock, releaseLock } from "@/lib/server/lock";
import { freeMarker, markerInstruction } from "@/lib/server/markers";
import { simulateAndSend } from "@/lib/server/send";
import { OWNER_LOCK_TTL_SEC, StaleNonce, sendInOrder, type SendState, type Sent } from "@/lib/server/owner-order";
import {
  configOrigins,
  firstTurnOf,
  ownersRefusedRequest,
  parseOwnerRequest,
  rememberSent,
  rememberSettledSlot,
  settledSlot,
  walletNow,
  type OwnerRequest,
} from "@/lib/server/owner-turn";
import { IP_CEILING, IP_TIERS, RELAY_CHARGE_PER_WALLET, RELAY_PER_WALLET, ipLimit } from "@/lib/server/limits";
import { verifiedRequest } from "@/lib/server/botid-pass";
import { serverProgramInfo } from "@/lib/server/program";
import { PROGRAM_TOO_OLD } from "@/lib/program-version";
import { DISC } from "@/lib/accounts";
import { equalBytes } from "@/lib/bytes";
import { PROGRAM_ID } from "@/lib/niara";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * The function's time limit, pinned here rather than left to the project's default (W7f). An owner
 * action can wait up to 25 s for the wallet's lock and then follow its transaction for 45 s
 * (owner-order.ts), plus the store, the chain reads and the simulation around them. 300 s is Vercel's
 * default with Fluid compute and the Hobby maximum, so no plan refuses it
 * (https://vercel.com/docs/functions/limitations). Cut off earlier anyway (a crash, a redeploy), a
 * request that holds the owner lock leaves it to expire after OWNER_LOCK_TTL_SEC (120 s), longer than
 * its transaction's blockhash lives; and the program's nonce rule never executes an action twice.
 */
export const maxDuration = 300;

/** Rent-paying owner actions (alias, agent policy, delegation record) per wallet per UTC day. */
const RENT_CAP_PER_DAY = 3;
/** Device additions and removals per wallet per UTC day (the relayer pays the device history's growth). */
const DEVICE_RENT_CAP_PER_DAY = 10;
/** New charges and charges sessions per wallet per day whose rent the relayer advances (refunded when they close). */
const CHARGE_RENT_CAP_PER_DAY = 20;
/** Fee + the largest rent the relayer pays in one transaction (wallet + token account ~0.0036 SOL). */
const MAX_SPEND_LAMPORTS = 10_000_000;
const MAX_BODY_BYTES = 16_384;

/** How long a wallet's rent-paying request holds its lock (shared by every instance), if it never releases it. */
const LOCK_TTL_SEC = 60;

function json(body: RelayResponse, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function fail(code: string, error: string, status: number, logs?: string[], extra: Partial<Extract<RelayResponse, { ok: false }>> = {}) {
  return json({ ok: false, code, error, ...(logs ? { logs } : {}), ...extra }, status);
}

/** A retry turn as the client sends it back: the owner lock's token (lock.ts, 16 random bytes in hex). */
const TURN = /^[0-9a-f]{32}$/;

export async function GET() {
  const relayer = secretKeypair("RELAYER_SECRET_KEY");
  return NextResponse.json(
    {
      relayer: relayer?.publicKey.toBase58() ?? null,
      rentActionsPerDay: RENT_CAP_PER_DAY,
      chargeRentPerDay: CHARGE_RENT_CAP_PER_DAY,
      sharedRateLimits: sharedStore(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** A refusal decided before anything is sent (a rent lock or a daily cap). */
class Refused extends Error {
  readonly response: Response;
  constructor(response: Response) {
    super("refused before sending");
    this.response = response;
  }
}

/**
 * Where the relayer's own transaction stands (owner-order.ts releases the wallet's order once it
 * settles). A settled one's slot is remembered: the wallet's next owner action is simulated, and a
 * refused device's nonce read, no older than it (owner-turn.ts).
 */
async function sendState(wallet: string, sent: Sent): Promise<SendState> {
  const connection = serverConnection();
  const settled = async (state: SendState, slot: number) => {
    await rememberSettledSlot(wallet, slot).catch((e) => console.error("relay: could not remember the settled slot", e));
    return state;
  };
  const st = (await connection.getSignatureStatuses([sent.signature])).value[0];
  if (st?.err) return settled("failed", st.slot);
  if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return settled("confirmed", st.slot);
  if (!st && (await connection.getBlockHeight("confirmed")) > sent.lastValidBlockHeight) {
    const last = (await connection.getSignatureStatuses([sent.signature], { searchTransactionHistory: true })).value[0];
    return last ? settled(last.err ? "failed" : "confirmed", last.slot) : "expired";
  }
  return "pending";
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const relayer = secretKeypair("RELAYER_SECRET_KEY");
  if (!relayer) return fail("not-configured", "The relayer is not configured on this server", 503);

  const ip = clientIp(request.headers);
  // A cheap ceiling before any parsing or chain lookup; the per-kind limits come once the plan is known.
  const anyLimit = await hit([{ name: "relay-any:ip", key: ip, ...IP_CEILING.relayAny }]);
  if (anyLimit) return fail("rate-limited", "Too many requests from this address; wait a few minutes", 429);

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail("too-large", "Request body too large", 413);
    body = JSON.parse(text);
  } catch {
    return fail("bad-request", "Body must be JSON: { instructions: [...] }", 400);
  }
  const turn = (body as { turn?: unknown })?.turn;
  if (turn !== undefined && (typeof turn !== "string" || !TURN.test(turn))) return fail("bad-request", "turn must be the token a stale-nonce answer gave", 400);

  // Set inside send() below; `as` keeps TypeScript from narrowing it to null for the finally block.
  let lock = null as { wallet: string; token: string } | null;
  try {
    await ensureDevnet();
    const list = (body as { instructions?: unknown })?.instructions;
    if (!Array.isArray(list)) throw new RelayRejected("bad-request", "instructions must be an array");
    let ixs;
    try {
      ixs = list.map(fromWire);
    } catch (e) {
      throw new RelayRejected("bad-request", e instanceof Error ? e.message : "malformed instruction");
    }

    const plan = await planRelay(ixs, { relayer: relayer.publicKey, isNiaraWallet });
    // An agent's proposal (execute_proposal, W7j): refused with a clear reason when the deployed program does not have it yet.
    if (ixs.some((ix) => ix.programId.equals(PROGRAM_ID) && equalBytes(ix.data.subarray(0, 8), DISC.ixExecuteProposal))) {
      const program = await serverProgramInfo().catch(() => null);
      if (program && !program.capabilities.executeProposal) {
        return fail(PROGRAM_TOO_OLD, "The deployed niara_wallet program does not have execute_proposal yet: nothing was sent", 409);
      }
    }
    const wallet = plan.wallet.toBase58();

    // A charges session's create_charge / revoke_charge have their own buckets, so a shop creating
    // charges does not use up what its wallet's own actions need (their rent is capped per day below).
    // Per IP: only a high ceiling (carriers put many users behind one address). Per wallet, the main
    // limit, is counted once the simulation passed, i.e. on a request the program accepted, so a
    // request that only names a wallet never uses up that wallet's budget (limits.ts).
    const sessionCharge = plan.kind === "create_charge" || plan.kind === "revoke_charge";
    const limits: { name: string; key: string; max: number; windowSec: number }[] = [
      { name: sessionCharge ? "relay-charge:ip" : "relay:ip", key: ip, ...IP_CEILING.relay },
    ];
    const walletLimit = sessionCharge ? { name: "relay-charge:wallet", key: wallet, ...RELAY_CHARGE_PER_WALLET } : { name: "relay:wallet", key: wallet, ...RELAY_PER_WALLET };
    // Wallet creation stays per IP (no owner signature exists yet): see docs/technical-reference.md.
    // A BotID pass (botid-pass.ts) lifts the per-IP ceiling; without one the standard limit applies.
    if (plan.kind === "create_wallet") limits.push(ipLimit("create:ip", ip, IP_TIERS.createWallet, verifiedRequest(request)));
    const exceeded = await hit(limits);
    if (exceeded) {
      return fail(
        "rate-limited",
        exceeded.name === "create:ip"
          ? "Wallet creation limit reached for today"
          : exceeded.name.endsWith(":ip")
            ? "Too many requests from this address; wait a few minutes"
            : "Too many requests for this wallet; wait a few minutes",
        429,
      );
    }

    const instructions = [...plan.instructions];
    // Owner actions: the signed request as the program will read it (owner-turn.ts), and the slot of
    // the wallet's last settled owner action, the oldest state the simulation may see.
    let owner: OwnerRequest | null = null;
    let minContextSlot: number | undefined;
    if (plan.kind === "execute") {
      owner = await parseOwnerRequest(ixs, await configOrigins(serverConnection()).catch(() => []));
      minContextSlot = await settledSlot(wallet).catch(() => undefined);
    }
    // Rent locks and markers, then the simulation and the send. Owner actions (execute) run all of it
    // under the wallet's owner lock, in order with the wallet's other owner actions (owner-order.ts):
    // they are the only transactions that use the wallet nonce.
    const send = async (): Promise<Sent> => {
      if (plan.chargeRent) {
        // Charges and charges sessions: the rent comes back when they close; still capped per day.
        const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
        if (!token) throw new Refused(fail("busy", "Another request for this wallet is in progress", 409));
        lock = { wallet, token };
        const marker = await freeMarker(serverConnection(), "charge-rent", plan.wallet, CHARGE_RENT_CAP_PER_DAY);
        if (!marker) {
          throw new Refused(fail("daily-cap", `Daily limit reached: ${CHARGE_RENT_CAP_PER_DAY} new charges or charges sessions per wallet per day`, 429));
        }
        instructions.push(markerInstruction(relayer.publicKey, marker));
      }
      if (plan.rentPaying) {
        // One rent-paying request per wallet at a time, across every server instance (Upstash).
        const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
        if (!token) throw new Refused(fail("busy", "Another request for this wallet is in progress", 409));
        lock = { wallet, token };
        const marker = await freeMarker(serverConnection(), "rent", plan.wallet, RENT_CAP_PER_DAY);
        if (!marker) {
          throw new Refused(fail("daily-cap", `Daily limit reached: ${RENT_CAP_PER_DAY} new aliases, agents or delegations per wallet per day`, 429));
        }
        instructions.push(markerInstruction(relayer.publicKey, marker));
      }
      if (plan.deviceRent) {
        const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
        if (!token) throw new Refused(fail("busy", "Another request for this wallet is in progress", 409));
        lock = { wallet, token };
        const marker = await freeMarker(serverConnection(), "device-rent", plan.wallet, DEVICE_RENT_CAP_PER_DAY);
        if (!marker) throw new Refused(fail("daily-cap", `Daily limit reached: ${DEVICE_RENT_CAP_PER_DAY} device changes per wallet per day`, 429));
        instructions.push(markerInstruction(relayer.publicKey, marker));
      }
      return simulateAndSend(relayer, instructions, MAX_SPEND_LAMPORTS, async () => {
        if (plan.kind === "create_wallet" || plan.kind === "expire_delegation") return;
        if (await hit([walletLimit])) throw new RelayRejected("rate-limited", "Too many requests for this wallet; wait a few minutes", 429);
        // Sent from now on (it may land): this signed request can never earn a retry turn.
        if (owner) await rememberSent(owner);
      }, minContextSlot);
    };

    if (plan.kind !== "execute") return json({ ok: true, ...(await send()) }, 200);
    const { signature, blockhash, lastValidBlockHeight } = await sendInOrder({
      acquire: () => acquireLock("owner", wallet, OWNER_LOCK_TTL_SEC),
      release: (token) => releaseLock("owner", wallet, token).catch((e) => console.error("relay: could not release the owner lock (it expires by itself)", e)),
      send: async () => {
        // Under the lock: the newest settled slot (the winner's, when this request waited for one).
        minContextSlot = await settledSlot(wallet).catch(() => minContextSlot);
        return send();
      },
      state: (sent) => sendState(wallet, sent),
      claimTurn: typeof turn === "string" ? async () => ((await extendLock("owner", wallet, turn, OWNER_LOCK_TTL_SEC)) ? turn : null) : undefined,
      keep: (token, ttlSec) => extendLock("owner", wallet, token, ttlSec),
      afterStale: async () => {
        const now = await walletNow(serverConnection(), plan.wallet, await settledSlot(wallet).catch(() => undefined));
        if (!now) throw new Error("wallet not found");
        const earns = !!owner && (await ownersRefusedRequest(owner, now.passkeys, now.nonce, Math.floor(Date.now() / 1000))) && (await firstTurnOf(owner));
        return { nonce: now.nonce, slot: now.slot, turn: earns };
      },
    });
    return json({ ok: true, signature, blockhash, lastValidBlockHeight }, 200);
  } catch (e) {
    if (e instanceof Refused) return e.response;
    if (e instanceof NotDevnetError) return fail("not-devnet", NOT_DEVNET_MESSAGE, 503);
    if (e instanceof StaleNonce && e.retry) return fail(e.code, e.message, e.status, e.logs, e.retry);
    if (e instanceof RelayRejected) return fail(e.code, e.message, e.status, e.logs);
    console.error("relay error", e);
    return fail("internal", "The relayer could not process this request", 502);
  } finally {
    if (lock) await releaseLock("relay", lock.wallet, lock.token).catch((e) => console.error("relay: could not release the lock (it expires by itself)", e));
  }
}
