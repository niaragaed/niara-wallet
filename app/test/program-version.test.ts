// W6f task D: the program-version guard. The deployed program's capabilities are read from its ProgramData
// (sha256 against the binaries the app knows, else the instruction names in the binary), once per server
// instance; a flow that needs an instruction the program lacks says so (PT/EN) instead of sending a
// transaction that would fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  INSTRUCTIONS,
  PROGRAM_DATA_HEADER,
  PROGRAM_TOO_OLD,
  ProgramTooOldError,
  createProgramReader,
  inspectProgram,
  instructionLogLine,
  programHash,
  readProgramInfo,
  requireCapability,
  scanInstructions,
  trimPadding,
  type KnownBinary,
  type ProgramInfo,
} from "../src/lib/program-version.ts";
import binaries from "../src/lib/program-binaries.json" with { type: "json" };
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { errorText } from "../src/lib/error-text.ts";
import { RelayError } from "../src/lib/chain.ts";
import { programInfo, requireProgramCapability } from "../src/lib/program-client.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

const enc = new TextEncoder();
/** A stand-in binary: some bytes, then the log line of each instruction it has. */
const elf = (has: readonly string[], salt = 1) => Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, salt, ...has.flatMap((ix) => [0, ...enc.encode(instructionLogLine(ix))])]);
const BEFORE_W7J = INSTRUCTIONS.filter((i) => i !== "execute_proposal");

test("the instruction log lines are found in a binary, and only the ones it has", () => {
  assert.equal(instructionLogLine("execute_proposal"), "Instruction: ExecuteProposal");
  assert.deepEqual(scanInstructions(elf(BEFORE_W7J)), BEFORE_W7J);
  assert.ok(scanInstructions(elf(INSTRUCTIONS)).includes("execute_proposal"));
  // The log line of `execute` is a prefix of `execute_proposal`'s, so only the longer one is told apart: a binary with `execute` alone does not have it.
  assert.deepEqual(scanInstructions(elf(["execute"])), ["execute"]);
  assert.ok(!scanInstructions(elf(["execute", "agent_transfer"])).includes("execute_proposal"));
});

test("the zero padding of a smaller upgrade does not change the hash", async () => {
  const bin = elf(INSTRUCTIONS);
  const padded = Uint8Array.from([...bin, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(trimPadding(padded).length, bin.length);
  assert.equal(await programHash(padded), await programHash(bin));
  assert.notEqual(await programHash(elf(INSTRUCTIONS, 2)), await programHash(bin));
});

test("a known binary is named and its capabilities come from the record; an unknown one is scanned", async () => {
  const w7j = elf(INSTRUCTIONS, 3);
  const registry: KnownBinary[] = [{ id: "w7j", sha256: await programHash(w7j), size: w7j.length, instructions: [...INSTRUCTIONS] }];
  const known = await inspectProgram(w7j, registry);
  assert.deepEqual([known.known, known.source, known.capabilities.executeProposal], ["w7j", "known", true]);
  const older = await inspectProgram(elf(BEFORE_W7J, 4), registry);
  assert.deepEqual([older.known, older.source, older.capabilities.executeProposal, older.capabilities.agentTransfer, older.capabilities.execute], [null, "scan", false, true, true]);
});

test("the build the app records is the one in target/deploy, with execute_proposal", async (t) => {
  const record = (binaries as KnownBinary[]).find((b) => b.instructions.includes("execute_proposal"));
  assert.ok(record, "program-binaries.json records a build that has execute_proposal");
  const so = new URL("../../target/deploy/niara_wallet.so", import.meta.url);
  if (!existsSync(so)) return t.skip("no local build");
  // The local build may be newer than the record (the record is only updated with a program upgrade): it must at least have the same instructions.
  assert.deepEqual(scanInstructions(new Uint8Array(readFileSync(so))).sort(), [...record.instructions].sort());
});

/** A connection whose program account points at a ProgramData account holding `elfBytes` (after the 45-byte header). */
function chainWith(elfBytes: Uint8Array | null, onRead?: () => void) {
  const programData = Keypair.generate().publicKey;
  const program = new Uint8Array(36);
  program[0] = 2;
  program.set(programData.toBytes(), 4);
  return {
    getAccountInfo: async (k: PublicKey) => {
      onRead?.();
      if (k.equals(PROGRAM_ID)) return { data: Buffer.from(program), owner: PublicKey.default, lamports: 1, executable: true };
      if (k.equals(programData) && elfBytes) return { data: Buffer.from([...new Uint8Array(PROGRAM_DATA_HEADER), ...elfBytes]), owner: PublicKey.default, lamports: 1, executable: false };
      return null;
    },
  };
}

test("readProgramInfo reads the program account, then its ProgramData", async () => {
  const info = await readProgramInfo(chainWith(elf(BEFORE_W7J, 9)), PROGRAM_ID, []);
  assert.equal(info.capabilities.executeProposal, false);
  assert.equal(info.capabilities.createWallet, true);
  await assert.rejects(readProgramInfo(chainWith(null), PROGRAM_ID, []), /program data was not found/);
});

const info = (executeProposal: boolean): ProgramInfo => ({ sha256: "x", size: 1, known: null, source: "scan", capabilities: { ...Object.fromEntries(INSTRUCTIONS.map((i) => [i.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), true])), executeProposal } as ProgramInfo["capabilities"] });

test("the program is read once per instance; a failed read is tried again; a program that lacks something is re-read after a while", async () => {
  let reads = 0;
  let clock = 0;
  let answer: () => Promise<ProgramInfo> = async () => (reads++, info(true));
  const reader = createProgramReader(() => answer(), () => clock, 1000);
  await Promise.all([reader.info(), reader.info(), reader.info()]);
  await reader.info();
  assert.equal(reads, 1, "shared by every caller and kept");

  const failing = createProgramReader(async () => {
    reads++;
    throw new Error("rpc down");
  });
  reads = 0;
  await assert.rejects(failing.info());
  await assert.rejects(failing.info());
  assert.equal(reads, 2, "a failure is not kept");

  reads = 0;
  answer = async () => (reads++, info(false));
  const old = createProgramReader(() => answer(), () => clock, 1000);
  await old.info();
  clock = 500;
  await old.info();
  assert.equal(reads, 1, "not asked again within the window");
  clock = 2000;
  answer = async () => (reads++, info(true));
  assert.equal((await old.info()).capabilities.executeProposal, true, "the upgrade is noticed without a restart");
  assert.equal(reads, 2);
  clock = 9000_000;
  await old.info();
  assert.equal(reads, 2, "a complete program is kept for good");
});

test("a flow that needs execute_proposal is refused when the program lacks it, and says so in both languages", async () => {
  assert.throws(() => requireCapability(info(false), "executeProposal"), ProgramTooOldError);
  assert.doesNotThrow(() => requireCapability(info(true), "executeProposal"));
  const e = new ProgramTooOldError("executeProposal");
  for (const [d, word] of [[en, /not been upgraded/], [pt, /não foi atualizado/]] as const) {
    const text = errorText(e, d);
    assert.match(text, word);
    assert.match(text, d === en ? /Nothing was signed or sent/ : /Nada foi assinado nem enviado/);
    assert.equal(errorText(new RelayError(PROGRAM_TOO_OLD, "x"), d), d.errors.programTooOld.executeProposal);
  }
  assert.notEqual(errorText(e, en), errorText(e, pt));
  // Never the words "dispositivo" in Portuguese.
  assert.doesNotMatch(JSON.stringify(pt.errors), /dispositivo/i);
});

test("the browser asks /api/program once; it blocks only when the answer says the program lacks the instruction", async () => {
  const answer = (body: unknown, ok = true) => (async () => ({ ok, status: ok ? 200 : 502, json: async () => body })) as unknown as typeof fetch;
  // Unreadable: fail open (the chain decides).
  await assert.doesNotReject(requireProgramCapability("executeProposal", answer({}, false)));
  assert.equal(await programInfo(answer({}, false)), null);
  // Readable and complete: allowed, and asked once more only if it was not complete.
  let calls = 0;
  const complete = (async () => (calls++, { ok: true, status: 200, json: async () => info(true) })) as unknown as typeof fetch;
  await requireProgramCapability("executeProposal", complete);
  await requireProgramCapability("executeProposal", complete);
  assert.equal(calls, 1);
  // Readable and old: refused, before anything is signed.
  const old = (async () => ({ ok: true, status: 200, json: async () => info(false) })) as unknown as typeof fetch;
  // The browser module keeps the first complete answer, so check the old answer through a fresh import.
  const fresh = await import(`../src/lib/program-client.ts?old=${Math.random()}`);
  await assert.rejects(fresh.requireProgramCapability("executeProposal", old), ProgramTooOldError);
});
