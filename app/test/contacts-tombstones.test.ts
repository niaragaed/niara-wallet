// W7e task C: the read-only tombstone report (scripts/contacts-tombstones.ts), run against a small
// fake Upstash REST server: it lists each tombstone's signer kind, prints nothing secret, and sends
// only SCAN and GET.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { classify, command } from "../../scripts/contacts-tombstones.ts";

const SCRIPT = fileURLToPath(new URL("../../scripts/contacts-tombstones.ts", import.meta.url));
const W1 = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const W2 = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const W3 = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECRET_SIG = "c2lnbmF0dXJlLW5ldmVyLXByaW50ZWQtc2lnbmF0dXJlLW5ldmVyLXByaW50ZWQtc2ln";
const SECRET_NONCE = "nonce-never-printed-0123456789";
const tomb = (wallet: string, kind: string) =>
  JSON.stringify({ v: "deleted", wallet, seq: 7, epoch: 3, at: 1765000000, nonce: SECRET_NONCE, message: "bWVzc2FnZS1uZXZlci1wcmludGVk", proof: { kind, signature: SECRET_SIG } });

test("classify: the signer kind of a tombstone, null for anything else", () => {
  assert.deepEqual(classify(tomb(W1, "passkey")), { seq: 7, epoch: 3, at: 1765000000, signer: "passkey" });
  assert.equal(classify(tomb(W1, "session"))?.signer, "session");
  assert.equal(classify(tomb(W1, "agent"))?.signer, "other");
  assert.equal(classify(JSON.stringify({ v: "deleted" }))?.signer, "unreadable");
  assert.equal(classify(JSON.stringify({ v: 2, wallet: W1 })), null);
  assert.equal(classify("not json"), null);
});

test("only SCAN and GET can be sent", async () => {
  for (const cmd of ["SET", "DEL", "EVAL", "GETDEL", "HSET", "FLUSHALL"]) {
    await assert.rejects(command({ url: "http://127.0.0.1:9", token: "t" }, [cmd, "k"]), /not a read-only command/);
  }
});

test("the report against a fake store: one line per tombstone, nothing secret, exit code 2 while a session-signed one is left", async () => {
  const store = new Map<string, string>([
    [`niara-wallet:contacts-vault:${W1}`, tomb(W1, "passkey")],
    [`niara-wallet:contacts-vault:${W2}`, tomb(W2, "session")],
    [`niara-wallet:contacts-vault:${W3}`, JSON.stringify({ v: 2, wallet: W3, box: { ct: "secret-ciphertext" } })],
    ["niara-wallet:other:key", "x"],
  ]);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      assert.equal(req.headers.authorization, "Bearer read-only-token");
      const cmd = JSON.parse(body) as string[];
      seen.push(cmd[0]!);
      let result: unknown = null;
      if (cmd[0] === "SCAN") {
        const keys = [...store.keys()].filter((k) => k.startsWith("niara-wallet:contacts-vault:"));
        // Two pages, as a real SCAN may return.
        result = cmd[1] === "0" ? ["5", keys.slice(0, 2)] : ["0", keys.slice(2)];
      } else if (cmd[0] === "GET") result = store.get(cmd[1]!) ?? null;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        [SCRIPT],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH, UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${port}`, UPSTASH_REDIS_REST_READONLY_TOKEN: "read-only-token", UPSTASH_REDIS_REST_TOKEN: "write-token" } as unknown as NodeJS.ProcessEnv,
        },
        (err: Error | null, stdout: string, stderr: string) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
      );
    });
    assert.equal(out.code, 2, out.stderr);
    assert.match(out.stdout, new RegExp(`${W1}  seq=7  epoch=3  signed=2025-12-06T05:46:40.000Z  signer=passkey`));
    assert.match(out.stdout, new RegExp(`${W2}  seq=7  epoch=3  signed=2025-12-06T05:46:40.000Z  signer=session`));
    assert.doesNotMatch(out.stdout, new RegExp(W3));
    assert.match(out.stdout, /3 stored contact records, 2 tombstones: 1 passkey-signed, 1 session-signed/);
    for (const secret of [SECRET_SIG, SECRET_NONCE, "bWVzc2FnZS1uZXZlci1wcmludGVk", "secret-ciphertext", "read-only-token", "write-token"]) {
      assert.ok(!out.stdout.includes(secret) && !out.stderr.includes(secret), "nothing secret is printed");
    }
    assert.deepEqual([...new Set(seen)].sort(), ["GET", "SCAN"]);
  } finally {
    server.close();
  }
});
