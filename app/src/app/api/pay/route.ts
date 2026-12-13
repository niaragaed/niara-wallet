// Solana Pay transaction request endpoint for on-chain charges in the allowlisted currencies
// (lib/currencies.ts)
// (https://docs.solanapay.com/spec#specification-transaction-request).
//   GET  -> { label, icon }
//   POST { account } -> { transaction, message }: pay_charge for the open charge account
//        ["charge", recipient, reference], built by the server (`message` is the optional Solana
//        Pay field wallets show, e.g. "Paying 12.5 USDT to Niara Wallet"), paid and signed by
//        `account` only. The relayer never pays here.
// Only an open on-chain charge whose amount and token match the link is paid: a paid, cancelled,
// old (store-only) or unknown reference gets an error that wallets show, and no transaction. There
// is no transfer link for a charge. Stateless apart from the chain (and the store, only to tell an
// old charge apart). CORS is open, as the spec requires for wallets.
import { NextResponse } from "next/server";
import { PayRequestError, parsePayQuery } from "@/lib/pay-request";
import { buildPayTransaction, parseAccount } from "@/lib/server/pay-transaction";
import { clientIp, ensureDevnet, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { IP_TIERS, ipLimit } from "@/lib/server/limits";
import { verifiedRequest } from "@/lib/server/botid-pass";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { getCharge } from "@/lib/server/charge-store";
import { CHARGE_OLD, isOldCharge } from "@/lib/charges";

/** A charge from before charges moved on-chain: never payable. */
const CHARGE_OLD_TEXT = `${CHARGE_OLD.en}. Do not pay it. / ${CHARGE_OLD.pt}. Não pague.`;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2048;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Accept-Encoding, Content-Encoding",
  "Cache-Control": "no-store",
} as const;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: CORS });
}

/** Error responses carry a readable `message`, which wallets may show. */
function fail(code: string, message: string, status: number) {
  return json({ error: code, message }, status);
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  // The icon wallets show on the request sheet: square and opaque (a dark tile with the light mark).
  // Not /niara-mark.png: white on transparent (367x308), it shows blank on a light sheet.
  return json({ label: "Niara Wallet", icon: `${origin}/icons/apple-icon.png` });
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const ip = clientIp(request.headers);
  // Wallet apps call this without the browser's BotID pass and keep the standard limit (botid-pass.ts).
  const limited = await hit([ipLimit("pay:ip", ip, IP_TIERS.pay, verifiedRequest(request))]);
  if (limited) return fail("rate-limited", "Too many requests; wait a few minutes", 429);

  let account;
  let params;
  try {
    params = parsePayQuery(new URL(request.url).searchParams);
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail("too-large", "Request body too large", 413);
    let body: { account?: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      return fail("bad-request", "Body must be JSON: { account }", 400);
    }
    account = parseAccount(body?.account);
  } catch (e) {
    if (e instanceof PayRequestError) return fail(e.code, e.message, 400);
    throw e;
  }

  const perRecipient = await hit([{ name: "pay:recipient", key: params.recipient.toBase58(), max: 60, windowSec: 600 }]);
  if (perRecipient) return fail("rate-limited", "Too many requests for this charge; wait a few minutes", 429);

  try {
    await ensureDevnet();
    try {
      return json(await buildPayTransaction(serverConnection(), params, account));
    } catch (e) {
      // Not an open charge: say whether it is an old (store-only) one, which must be created again.
      if (e instanceof PayRequestError && e.code === "not-a-charge") {
        const stored = await getCharge(params.reference.toBase58()).catch(() => null);
        if (stored && isOldCharge(stored)) return json({ error: "charge-old", message: CHARGE_OLD_TEXT }, 409);
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof NotDevnetError) return json({ error: NOT_DEVNET_MESSAGE, message: NOT_DEVNET_MESSAGE }, 503);
    if (e instanceof PayRequestError) {
      // `message` repeats the text because wallets show it, not `error`.
      if (e.code === "already-paid") return json({ error: e.message, message: e.message }, 409);
      if (e.code === "charge-cancelled") return json({ error: "charge-cancelled", message: e.message }, 410);
      if (e.code === "charge-mismatch") return json({ error: "charge-mismatch", message: e.message }, 409);
      if (e.code === "not-a-charge") return json({ error: "not-a-charge", message: e.message }, 404);
      if (e.code === "rpc-unavailable") return json({ error: e.message, message: e.message }, 503);
      return fail(e.code, e.message, 400);
    }
    console.error("pay request error", e);
    return fail("internal", "Could not build the payment", 502);
  }
}
