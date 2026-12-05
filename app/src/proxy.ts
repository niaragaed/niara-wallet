// Per-request Content-Security-Policy with a fresh nonce (see src/lib/security/csp.ts), and the
// server's read of a charge link /c/<reference> (src/lib/server/charge-link.ts).
//
// /c/<reference> needs both a React page (an open charge: pay buttons after the browser reads the
// chain again) and HTTP statuses a page cannot set (410 paid or cancelled, 404, 409, 503). So the
// proxy reads the store and the chain first: a link that is not payable gets its page and status
// here; an open charge goes on to src/app/c/[reference]/page.tsx with what the server read in a
// request header the proxy always sets itself (a client's own value is dropped).
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, connectOrigins } from "@/lib/security/csp";
import { CHARGE_LINK_HEADER, encodeHandoff } from "@/lib/charge-link";
import { closedPage, requestLang, resolveChargeLink } from "@/lib/server/charge-link";

const CONNECT = connectOrigins();

export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === "development";
  const link = /^\/c\/([^/]+)\/?$/.exec(request.nextUrl.pathname);
  // WalletConnect's origins on the charge page only, and only when WalletConnect is set up.
  const walletConnect = link !== null && (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "").trim() !== "";
  const csp = buildCsp({ nonce, dev, connect: CONNECT, walletConnect, upgradeInsecure: !dev && request.nextUrl.hostname !== "localhost" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(CHARGE_LINK_HEADER);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  if (link) {
    const r = await resolveChargeLink(request, decodeURIComponent(link[1]!));
    if (r.kind !== "open") {
      const page = closedPage(r.kind, requestLang(request.headers));
      return new NextResponse(page.html, {
        status: page.status,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": csp, "Content-Language": requestLang(request.headers) === "pt" ? "pt-BR" : "en" },
      });
    }
    requestHeaders.set(CHARGE_LINK_HEADER, encodeHandoff(r.handoff));
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  if (link) response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api/|_next/static|_next/image|favicon.ico|icons/).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    // A charge link always goes through the proxy, prefetch or not: the page relies on its header.
    "/c/:reference",
  ],
};
