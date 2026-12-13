// POST /api/short { link }: a short link (<origin>/a/<id>) for an approval
// (/approve#a=...) or multi-device (/cosign#...) link. The request is checked
// as its page would check it (an approval's agent signature too) and stored
// until it expires, at most 30 minutes. The short link authorizes nothing: it
// opens the same signed request, which is verified again on the page and by
// the program. See lib/short-link.ts.
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { IP_TIERS, ipLimit } from "@/lib/server/limits";
import { verifiedRequest } from "@/lib/server/botid-pass";
import { putShort } from "@/lib/server/short-store";
import { MAX_COSIGN_LINK } from "@/lib/cosign";
import { ShortLinkError, newShortId, parseFullLink, shortLinkTtl } from "@/lib/short-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = MAX_COSIGN_LINK + 512;

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function fail(code: string, error: string, status: number) {
  return json({ ok: false, code, error }, status);
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const ip = clientIp(request.headers);
  // A BotID pass (botid-pass.ts) lifts the per-IP ceiling; without one the standard limit applies.
  const limited = await hit([ipLimit("short:ip", ip, IP_TIERS.short, verifiedRequest(request))]);
  if (limited) return fail("rate-limited", "Too many requests; wait a few minutes", 429);

  let link: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail("too-large", "Request body too large", 413);
    link = (JSON.parse(text) as { link?: unknown })?.link;
  } catch {
    return fail("bad-request", "Body must be JSON: { link }", 400);
  }
  if (typeof link !== "string") return fail("bad-request", "Body must be JSON: { link }", 400);

  const now = Math.floor(Date.now() / 1000);
  let target;
  let ttl;
  try {
    target = parseFullLink(link);
    ttl = shortLinkTtl(target, now);
  } catch (e) {
    if (e instanceof ShortLinkError) return fail("bad-link", e.message, 400);
    throw e;
  }

  for (let i = 0; i < 3; i++) {
    const id = newShortId();
    if (await putShort(id, target, ttl)) {
      const origin = new URL(request.url).origin;
      return json({ ok: true, url: `${origin}/a/${id}`, expiresAt: new Date((now + ttl) * 1000).toISOString() }, 200);
    }
  }
  return fail("busy", "Could not make a short link; use the full link", 503);
}
