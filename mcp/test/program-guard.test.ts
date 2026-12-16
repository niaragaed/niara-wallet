// W6f task D: when the deployed program lacks execute_proposal, an over-limit payment gets no approval
// link (approving it would fail on-chain): the tool says the program must be upgraded first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { NiaraAgent } from "../src/agent.ts";
import { loadSettings } from "../src/settings.ts";
import { INSTRUCTIONS, PROGRAM_DATA_HEADER, instructionLogLine } from "../../app/src/lib/program-version.ts";
import { PROGRAM_ID } from "../../client/src/index.ts";

const enc = new TextEncoder();
const elf = (ixs: readonly string[]) => Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, ...ixs.flatMap((ix) => [0, ...enc.encode(instructionLogLine(ix))])]);

function chain(binary: Uint8Array): Connection {
  const programData = Keypair.generate().publicKey;
  const program = new Uint8Array(36);
  program[0] = 2;
  program.set(programData.toBytes(), 4);
  return {
    getAccountInfo: async (k: PublicKey) => {
      if (k.equals(PROGRAM_ID)) return { data: Buffer.from(program), owner: PublicKey.default, lamports: 1, executable: true };
      if (k.equals(programData)) return { data: Buffer.from([...new Uint8Array(PROGRAM_DATA_HEADER), ...binary]), owner: PublicKey.default, lamports: 1, executable: false };
      return null;
    },
  } as unknown as Connection;
}

function agent(connection: Connection) {
  return new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000", NIARA_WALLET: Keypair.generate().publicKey.toBase58() } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection,
    fetch: (() => Promise.reject(new Error("no app request expected: no short link must be asked for"))) as unknown as typeof fetch,
  });
}

const request = () => ({
  wallet: Keypair.generate().publicKey,
  recipient: Keypair.generate().publicKey,
  asset: { kind: "sol" as const },
  meta: null,
  base: 1_000_000n,
  reference: null,
  note: "",
  amountText: "0.001 SOL",
  recipientText: "a friend",
});
const decision = { verdict: "needs-approval" as const, reasons: ["over the per-payment limit"], message: "This payment is over the limit." };

test("an over-limit payment on a program without execute_proposal gets no approval link", async () => {
  const old = agent(chain(elf(INSTRUCTIONS.filter((i) => i !== "execute_proposal"))));
  const r = await (old as unknown as { approvalOutput(d: unknown, p: unknown): Promise<{ isError?: boolean; text: string; data: Record<string, unknown> }> }).approvalOutput(decision, request());
  assert.equal(r.isError, true);
  assert.equal(r.data.status, "program_upgrade_required");
  assert.equal(r.data.missing, "execute_proposal");
  assert.match(r.text, /NOT SENT\. Nothing moved/);
  assert.match(r.text, /not been upgraded/);
  assert.doesNotMatch(r.text, /\/approve#|\/a\//, "no approval link");
});
