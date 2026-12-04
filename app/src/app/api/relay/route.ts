// POST /api/relay: the fee relayer (devnet only). It rebuilds the transaction
// with itself as fee payer, accepts only the instructions in relay-policy.ts,
// and can never move a wallet's funds: every owner action is authorized by the
// passkey signature checked on-chain, which the relayer cannot produce or change.
import { NextResponse } from "next/server";
import { fromWire, type RelayResponse } from "@/lib/wire";
import { planRelay, RelayRejected } from "@/lib/server/relay-policy";
import { clientIp, ensureDevnet, isNiaraWallet, secretKeypair, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStore, sharedStoreMissing } from "@/lib/server/rate-limit";
import { acquireLock, releaseLock } from "@/lib/server/lock";
import { freeMarker, markerInstruction } from "@/lib/server/markers";
import { simulateAndSend } from "@/lib/server/send";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

function fail(code: string, error: string, status: number, logs?: string[]) {
  return json({ ok: false, code, error, ...(logs ? { logs } : {}) }, status);
}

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

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const relayer = secretKeypair("RELAYER_SECRET_KEY");
  if (!relayer) return fail("not-configured", "The relayer is not configured on this server", 503);

  const ip = clientIp(request.headers);
  // A cheap ceiling before any parsing or chain lookup; the per-kind limits come once the plan is known.
  const anyLimit = await hit([{ name: "relay-any:ip", key: ip, max: 120, windowSec: 600 }]);
  if (anyLimit) return fail("rate-limited", "Too many requests from this address; wait a few minutes", 429);

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail("too-large", "Request body too large", 413);
    body = JSON.parse(text);
  } catch {
    return fail("bad-request", "Body must be JSON: { instructions: [...] }", 400);
  }

  let lock: { wallet: string; token: string } | null = null;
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
    const wallet = plan.wallet.toBase58();

    // A charges session's create_charge / revoke_charge have their own buckets, so a shop creating
    // charges does not use up what its wallet's own actions need (their rent is capped per day below).
    const sessionCharge = plan.kind === "create_charge" || plan.kind === "revoke_charge";
    const limits = sessionCharge
      ? [
          { name: "relay-charge:ip", key: ip, max: 60, windowSec: 600 },
          { name: "relay-charge:wallet", key: wallet, max: 30, windowSec: 600 },
        ]
      : [
          { name: "relay:ip", key: ip, max: 30, windowSec: 600 },
          { name: "relay:wallet", key: wallet, max: 20, windowSec: 600 },
        ];
    if (plan.kind === "create_wallet") limits.push({ name: "create:ip", key: ip, max: 5, windowSec: 86_400 });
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
    if (plan.chargeRent) {
      // Charges and charges sessions: the rent comes back when they close; still capped per day.
      const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
      if (!token) return fail("busy", "Another request for this wallet is in progress", 409);
      lock = { wallet, token };
      const marker = await freeMarker(serverConnection(), "charge-rent", plan.wallet, CHARGE_RENT_CAP_PER_DAY);
      if (!marker) {
        return fail("daily-cap", `Daily limit reached: ${CHARGE_RENT_CAP_PER_DAY} new charges or charges sessions per wallet per day`, 429);
      }
      instructions.push(markerInstruction(relayer.publicKey, marker));
    }
    if (plan.rentPaying) {
      // One rent-paying request per wallet at a time, across every server instance (Upstash).
      const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
      if (!token) return fail("busy", "Another request for this wallet is in progress", 409);
      lock = { wallet, token };
      const marker = await freeMarker(serverConnection(), "rent", plan.wallet, RENT_CAP_PER_DAY);
      if (!marker) {
        return fail("daily-cap", `Daily limit reached: ${RENT_CAP_PER_DAY} new aliases, agents or delegations per wallet per day`, 429);
      }
      instructions.push(markerInstruction(relayer.publicKey, marker));
    }

    if (plan.deviceRent) {
      const token = await acquireLock("relay", wallet, LOCK_TTL_SEC);
      if (!token) return fail("busy", "Another request for this wallet is in progress", 409);
      lock = { wallet, token };
      const marker = await freeMarker(serverConnection(), "device-rent", plan.wallet, DEVICE_RENT_CAP_PER_DAY);
      if (!marker) return fail("daily-cap", `Daily limit reached: ${DEVICE_RENT_CAP_PER_DAY} device changes per wallet per day`, 429);
      instructions.push(markerInstruction(relayer.publicKey, marker));
    }

    const sent = await simulateAndSend(relayer, instructions, MAX_SPEND_LAMPORTS);
    return json({ ok: true, ...sent }, 200);
  } catch (e) {
    if (e instanceof NotDevnetError) return fail("not-devnet", NOT_DEVNET_MESSAGE, 503);
    if (e instanceof RelayRejected) return fail(e.code, e.message, e.status, e.logs);
    console.error("relay error", e);
    return fail("internal", "The relayer could not process this request", 502);
  } finally {
    if (lock) await releaseLock("relay", lock.wallet, lock.token).catch((e) => console.error("relay: could not release the lock (it expires by itself)", e));
  }
}
