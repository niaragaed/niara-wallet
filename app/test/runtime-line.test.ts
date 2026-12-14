// W7h task C: every function instance logs one structured line at cold start with the Node.js and
// OpenSSL versions it runs, and nothing else, so the runtime can be compared with the build's
// `[pq-tls-check] RESULT node=… openssl=…` line.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "../src/instrumentation.ts";
import { runtimeLine } from "../src/lib/server/runtime-line.ts";

const LINE = /^\[runtime\] \{"node":"[^"]+","openssl":"[^"]+"\}$/;

test("runtimeLine: exactly {node, openssl}, as one JSON object behind the [runtime] tag", () => {
  assert.equal(runtimeLine({ node: "26.15.0", openssl: "3.5.10" }), '[runtime] {"node":"26.15.0","openssl":"3.5.10"}');
  assert.equal(runtimeLine({}), '[runtime] {"node":"unknown","openssl":"unknown"}');
  const line = runtimeLine();
  assert.match(line, LINE);
  assert.deepEqual(JSON.parse(line.slice("[runtime] ".length)), { node: process.versions.node, openssl: process.versions.openssl });
});

async function withRuntime(runtime: string | undefined, fn: () => Promise<void>) {
  const saved = { NEXT_RUNTIME: process.env.NEXT_RUNTIME, SOLANA_RPC_URL: process.env.SOLANA_RPC_URL, SOLANA_RPC_API_KEY: process.env.SOLANA_RPC_API_KEY };
  if (runtime === undefined) delete process.env.NEXT_RUNTIME;
  else process.env.NEXT_RUNTIME = runtime;
  delete process.env.SOLANA_RPC_URL;
  delete process.env.SOLANA_RPC_API_KEY;
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test("register(): one [runtime] line per cold start on the Node.js runtime, and nothing else is logged", async () => {
  const log = mock.method(console, "log", () => {});
  const err = mock.method(console, "error", () => {});
  try {
    await withRuntime("nodejs", () => register());
    assert.equal(log.mock.callCount(), 1);
    assert.equal(err.mock.callCount(), 0);
    assert.deepEqual(log.mock.calls[0].arguments, [runtimeLine()]);
  } finally {
    log.mock.restore();
    err.mock.restore();
  }
});

test("register(): the edge runtime (no process.versions) logs nothing", async () => {
  const log = mock.method(console, "log", () => {});
  try {
    await withRuntime("edge", () => register());
    assert.equal(log.mock.callCount(), 0);
  } finally {
    log.mock.restore();
  }
});
