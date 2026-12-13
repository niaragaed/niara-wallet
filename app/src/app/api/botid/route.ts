// POST /api/botid: the only route BotID protects (W7f task C; reasons in lib/server/botid-pass.ts).
// The page calls it in the background (lib/botid-client.ts). On a Vercel BotID Basic pass it sets
// an HttpOnly cookie, bound to this client's IP for 30 minutes, that lifts the per-IP ceilings of
// wallet creation, the faucet, /api/pay, short links and /api/rpc (limits.ts IP_TIERS). Without a
// pass it sets nothing: the request was not refused, and the standard limits stay.
//
// Basic only: checkLevel "basic" is passed explicitly on the client and here, and Deep Analysis
// (a paid Pro/Enterprise option enabled in the dashboard's Firewall settings) stays off.
// Always 204 with no body; the cookie is the only outcome. Follows Vercel's "verify on page load"
// pattern (https://vercel.com/docs/botid/verify-on-page-load): same-origin requests only, and no
// pass for a bot, a verified bot, a bypass or an error.
import { NextResponse } from "next/server";
import { checkBotId } from "botid/server";
import { botIdPass, passCookie, passKey, sameOrigin, signPass } from "@/lib/server/botid-pass";
import { clientIp } from "@/lib/server/env";
import { hit, sharedStoreMissing } from "@/lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Checks per IP per 10 minutes: the page asks every 25 minutes, so this only bounds a loop. */
const CHECKS_PER_IP = 60;

const done = (cookie?: string) =>
  new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) } });

export async function POST(request: Request) {
  const key = passKey();
  if (!key || sharedStoreMissing() || !sameOrigin(request)) return done();
  const ip = clientIp(request.headers);
  try {
    if (await hit([{ name: "botid:ip", key: ip, max: CHECKS_PER_IP, windowSec: 600 }])) return done();
  } catch {
    return done();
  }
  const pass = await botIdPass(() => checkBotId({ advancedOptions: { checkLevel: "basic" } }));
  return pass ? done(passCookie(signPass(key, ip, Math.floor(Date.now() / 1000)), request.url)) : done();
}
