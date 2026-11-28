// Per-request Content-Security-Policy with a fresh nonce (see src/lib/security/csp.ts).
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, connectOrigins } from "@/lib/security/csp";

const CONNECT = connectOrigins();

export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === "development";
  const csp = buildCsp({ nonce, dev, connect: CONNECT, upgradeInsecure: !dev && request.nextUrl.hostname !== "localhost" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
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
  ],
};
