// Startup: the real CLI over stdio answers initialize and lists its tools without a single RPC request;
// the wallet is looked up on the first tool call, and a failed lookup is retried by the next one.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const CLI = path.resolve(import.meta.dirname, "../src/cli.ts");
const home = mkdtempSync(path.join(tmpdir(), "niara-agent-startup-"));

// A stand-in RPC that counts requests and reports a cluster that is not devnet.
const methods: string[] = [];
const rpc = createServer((req, res) => {
  let body = "";
  req.on("data", (d: Buffer) => (body += d));
  req.on("end", () => {
    const msg = JSON.parse(body) as { id: number; method: string };
    methods.push(msg.method);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: "11111111111111111111111111111111" }));
  });
});
await new Promise<void>((resolve) => rpc.listen(0, "127.0.0.1", resolve));

let stderr = "";
const transport = new StdioClientTransport({
  command: "node",
  args: [CLI],
  env: { PATH: process.env.PATH ?? "", NIARA_AGENT_HOME: home, NIARA_RPC_URL: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}` },
  stderr: "pipe",
});
transport.stderr!.on("data", (d: Buffer) => (stderr += d));
const client = new Client({ name: "startup-test", version: "0" });

after(async () => {
  await client.close();
  rpc.close();
  rmSync(home, { recursive: true, force: true });
});

test("initialize and the tool list need no network", async () => {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 5);
  assert.match(stderr, /ready in \d+ ms; the wallet is looked up on the first tool call/);
  // The warm-up after initialize (modules, settings, key file) finishes without any RPC request either.
  for (let i = 0; i < 200 && !/agent \w+ loaded/.test(stderr); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(stderr, /agent \w+ loaded in \d+ ms .*wallet found on the first tool call/);
  assert.deepEqual(methods, []);
});

test("the first tool call looks up the wallet, and a failed lookup is retried", async () => {
  const first = (await client.callTool({ name: "wallet_status", arguments: {} })) as { isError?: boolean; content: { text?: string }[] };
  assert.equal(first.isError, true);
  assert.match(first.content[0]!.text!, /only works on Solana devnet/);
  assert.deepEqual(methods, ["getGenesisHash"]);
  assert.match(stderr, /checking the cluster \(rpc 127\.0\.0\.1:\d+\)/);

  await client.callTool({ name: "wallet_status", arguments: {} });
  assert.deepEqual(methods, ["getGenesisHash", "getGenesisHash"]);
});
