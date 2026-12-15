// W7j task B: an error a screen catches and can only show as "Something went wrong" (a JSON-RPC
// error body, a non-Error) or a JavaScript runtime error is reported as source "caught"; errors
// written for the user (stale, busy, passkey, relayer refusals, app messages) are not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SolanaJSONRPCError } from "@solana/web3.js";
import { errorText } from "../src/lib/error-text.ts";
import { RelayError } from "../src/lib/chain.ts";
import { en } from "../src/lib/i18n/en.ts";

const posted: Record<string, unknown>[] = [];
// A browser enough for the reporter (Node's own navigator is read-only: redefined here).
Object.defineProperty(globalThis, "window", { value: { location: { pathname: "/" } }, configurable: true });
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36" }, configurable: true });
Object.defineProperty(globalThis, "fetch", {
  value: async (_url: string, init: { body: string }) => {
    posted.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  },
  configurable: true,
});

test("a JSON-RPC error body shows the generic sentence and is reported once as caught", () => {
  const e = new SolanaJSONRPCError({ code: -32009, message: "Slot 42 was skipped, or missing in long-term storage" }, "failed to get transaction");
  assert.equal(errorText(e, en), en.errors.generic);
  assert.equal(errorText(e, en), en.errors.generic);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.source, "caught");
  assert.equal(posted[0]!.name, "SolanaJSONRPCError");
  assert.match(String(posted[0]!.message), /-32009/);
  assert.equal(posted[0]!.route, "/");
});

test("a runtime error is reported and still shown; a non-Error is generic and reported", () => {
  posted.length = 0;
  assert.equal(errorText(new TypeError("x is undefined"), en), "x is undefined");
  assert.equal(errorText("weird", en), en.errors.generic);
  assert.deepEqual(posted.map((p) => [p.source, p.name]), [["caught", "TypeError"], ["caught", "NonError"]]);
});

test("errors written for the user are not reported", () => {
  posted.length = 0;
  errorText(new RelayError("stale-nonce", "stale"), en);
  errorText(new RelayError("busy", "busy"), en);
  errorText(new RelayError("simulation-failed", "The program refused this action"), en);
  errorText(new Error("The recipient has no account for this token yet"), en);
  errorText(new Error("429 Too Many Requests"), en);
  assert.equal(posted.length, 0);
});
