// Solana Pay transaction request endpoint for test-USDT charges
// (https://docs.solanapay.com/spec#specification-transaction-request).
//   GET  -> { label, icon }
//   POST { account } -> { transaction, message }: built by the server (`message` is the optional
//        Solana Pay field wallets show, e.g. "Paying 12.5 USDT to Niara Wallet"), paid and
//        signed by `account` only. The relayer never pays here.
// Stateless: everything comes from the query (validated by parsePayParams)
// and the chain. CORS is open, as the spec requires for wallets.
import { NextResponse } from "next/server";
import { USDT_MINT } from "@/lib/config";
import { PayRequestError, parsePayParams } from "@/lib/pay-request";
import { buildPayTransaction, parseAccount } from "@/lib/server/pay-transaction";
import { clientIp, ensureDevnet, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { getCharge } from "@/lib/server/charge-store";
import { CHARGE_UNSIGNED, chargeStatus } from "@/lib/charges";
import { checkRecord, recordBlock, verifiedStatus } from "@/lib/charge-verify";

/** What wallets show when a revoked charge is scanned. */
const CHARGE_CANCELLED = "Charge cancelled: the owner cancelled this charge. Do not pay it. / Cobrança cancelada: o dono cancelou esta cobrança.";
/** A registered charge whose record does not verify against the wallet's keys, or does not match this link. */
const CHARGE_UNVERIFIED = "Charge record could not be verified. Do not pay it. / Registro da cobrança não pôde ser verificado. Não pague.";
/** A registered charge whose record carries no proof (written before records were signed): never payable. */
const CHARGE_UNSIGNED_TEXT = `${CHARGE_UNSIGNED.en}. Do not pay it. / ${CHARGE_UNSIGNED.pt}. Não pague.`;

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
  return json({ label: "Niara Wallet", icon: `${origin}/niara-mark.png` });
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const ip = clientIp(request.headers);
  const limited = await hit([{ name: "pay:ip", key: ip, max: 30, windowSec: 600 }]);
  if (limited) return fail("rate-limited", "Too many requests; wait a few minutes", 429);

  let account;
  let params;
  try {
    params = parsePayParams(new URL(request.url).searchParams);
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
    // A charge its owner revoked is refused (charge registry). A reference it does not know is an
    // ordinary Solana Pay charge. Fails closed: if the registry cannot answer, nothing is built.
    let registered;
    try {
      registered = await getCharge(params.reference.toBase58());
    } catch (e) {
      console.error("pay: charge registry unavailable", e);
      return fail("registry-unavailable", "Could not check this charge; try again in a moment.", 503);
    }
    if (registered) {
      // The record is checked against the wallet's on-chain keys (lib/charge-verify.ts): a record
      // changed in the store is refused, a record with no proof is refused (it must be created
      // again), a revocation whose proof does not verify is ignored.
      let check;
      try {
        check = await checkRecord(serverConnection(), registered);
      } catch (e) {
        console.error("pay: could not verify the charge record", e);
        return fail("registry-unavailable", "Could not check this charge; try again in a moment.", 503);
      }
      const matches =
        registered.wallet === params.recipient.toBase58() && registered.mint === USDT_MINT.toBase58() && BigInt(registered.amount) === params.amount;
      if (recordBlock(check) === "unsigned") return json({ error: "charge-unsigned", message: CHARGE_UNSIGNED_TEXT }, 409);
      if (recordBlock(check) === "invalid" || !matches) return json({ error: "charge-unverified", message: CHARGE_UNVERIFIED }, 409);
      if (verifiedStatus(chargeStatus(registered), check) === "revoked") return json({ error: "charge-cancelled", message: CHARGE_CANCELLED }, 410);
    }
    return json(await buildPayTransaction(serverConnection(), params, account));
  } catch (e) {
    if (e instanceof NotDevnetError) return json({ error: NOT_DEVNET_MESSAGE, message: NOT_DEVNET_MESSAGE }, 503);
    if (e instanceof PayRequestError) {
      // `message` repeats the text because wallets show it, not `error`.
      if (e.code === "already-paid") return json({ error: e.message, message: e.message }, 409);
      if (e.code === "rpc-unavailable") return json({ error: e.message, message: e.message }, 503);
      return fail(e.code, e.message, 400);
    }
    console.error("pay request error", e);
    return fail("internal", "Could not build the payment", 502);
  }
}
