// W7g task A: scripts/pq-tls-check.mjs takes extra hosts as "host" or "label=host" (to compare RPC
// providers without any key), and refuses anything else, so an API key carried in a URL can never be
// passed in or printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_URL = new URL("../../scripts/pq-tls-check.mjs", import.meta.url);
type Parse = (arg: string) => [string, string] | null;
const { parseHostArg } = (await import(SCRIPT_URL.href)) as { parseHostArg: Parse };

test("parseHostArg: a bare hostname gets the label 'host'", () => {
  assert.deepEqual(parseHostArg("api.devnet.solana.com"), ["host", "api.devnet.solana.com"]);
  assert.deepEqual(parseHostArg("Devnet.Helius-RPC.com"), ["host", "devnet.helius-rpc.com"]);
});

test("parseHostArg: label=hostname", () => {
  assert.deepEqual(parseHostArg("helius-devnet=devnet.helius-rpc.com"), ["helius-devnet", "devnet.helius-rpc.com"]);
  assert.deepEqual(parseHostArg("ankr=rpc.ankr.com"), ["ankr", "rpc.ankr.com"]);
});

test("parseHostArg: URLs, paths, queries, ports and keys are refused", () => {
  for (const bad of [
    "https://solana-devnet.g.alchemy.com/v2/SECRETKEY",
    "devnet.helius-rpc.com/?api-key=SECRETKEY",
    "x=mainnet.helius-rpc.com?api-key=SECRETKEY",
    "rpc.ankr.com/solana/SECRETKEY",
    "rpc.ankr.com:443",
    "localhost",
    "=rpc.ankr.com",
    "a b=rpc.ankr.com",
    "-bad.example.com",
    "",
  ]) {
    assert.equal(parseHostArg(bad), null, bad);
  }
});

test("the script never prints a refused argument (no connection is opened for it)", () => {
  const env = { ...process.env };
  delete env.SOLANA_RPC_URL;
  delete env.KV_REST_API_URL;
  delete env.UPSTASH_REDIS_REST_URL;
  const out = execFileSync(process.execPath, [fileURLToPath(SCRIPT_URL), "https://h.example/v2/SECRETKEY", "x=h.example?api-key=SECRETKEY"], {
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.doesNotMatch(out, /SECRETKEY/);
  assert.equal(out.match(/ignored an argument/g)?.length, 2);
  assert.match(out, /RESULT node=\S+ openssl=\S+ kv=unset rpc=unset$/m);
});
