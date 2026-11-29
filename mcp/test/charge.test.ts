// create_charge without a chain or an app: what it refuses before anything is built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, type Connection } from "@solana/web3.js";
import { NiaraAgent, ConnectorError } from "../src/agent.ts";
import { loadSettings } from "../src/settings.ts";

// No RPC request may happen for these: the connection throws on any use.
const offline = new Proxy({}, { get: () => () => Promise.reject(new Error("no RPC expected")) }) as unknown as Connection;
const agent = () =>
  new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000" } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection: offline,
    fetch: (() => Promise.reject(new Error("no app request expected"))) as unknown as typeof fetch,
  });

test("create_charge refuses a charge with no amount or an amount of zero or less", async () => {
  for (const amount of [undefined, "", "  ", "0", "0.0", "-1", "abc"]) {
    await assert.rejects(
      () => agent().createCharge({ amount: amount as unknown as string }),
      (e: unknown) => e instanceof ConnectorError && /amount/i.test(e.message),
      String(amount),
    );
  }
});
