// Which niara_wallet program is deployed (W6f task D). W7j's app reached production before the program
// upgrade: approvals sent `execute_proposal`, an instruction the deployed program did not have, and every
// one failed on-chain. The app now reads what the deployed program can do, once per server instance, and
// any flow that needs an instruction it lacks says so instead of sending a transaction that will fail.
//
// How: the ProgramData account of the upgradeable program holds the ELF after a 45-byte header (and
// zero padding when a smaller binary replaced a bigger one). Its sha256 (trailing zeros trimmed) is
// compared with the binaries the app knows (program-binaries.json, written by
// scripts/record-program-binary.ts from a build). A binary the app does not know is still read: Anchor
// writes "Instruction: <Name>" into every instruction's log line, so those strings in the ELF say which
// instructions it has. Reading fails open: when the program cannot be read the flow goes on, and the
// chain remains the judge.
import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import binaries from "./program-binaries.json" with { type: "json" };
import { PROGRAM_ID, sha256 } from "./niara.ts";

/** Instructions (IDL names) a flow may need; the capability is the instruction's name in camelCase. */
export const INSTRUCTIONS = [
  "agent_pay_charge",
  "agent_transfer",
  "close_charge_session",
  "create_charge",
  "create_wallet",
  "execute",
  "execute_proposal",
  "expire_delegation",
  "init_config",
  "pay_charge",
  "revoke_charge",
  "update_config",
] as const;
export type Capability = "agentPayCharge" | "agentTransfer" | "closeChargeSession" | "createCharge" | "createWallet" | "execute" | "executeProposal" | "expireDelegation" | "initConfig" | "payCharge" | "revokeCharge" | "updateConfig";
export type Capabilities = Record<Capability, boolean>;

const camel = (s: string) => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()) as Capability;
const pascal = (s: string) => s.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
/** Anchor's log line for an instruction, as it sits in the binary. */
export const instructionLogLine = (ix: string) => `Instruction: ${pascal(ix)}`;

/** The 45-byte header of an upgradeable ProgramData account (state tag, slot, upgrade authority option). */
export const PROGRAM_DATA_HEADER = 45;

export interface ProgramInfo {
  /** sha256 (hex) of the deployed binary, trailing zero padding trimmed. */
  sha256: string;
  size: number;
  /** The id of the known binary it is, or null when the app has not seen this build. */
  known: string | null;
  /** "known": from the app's record of that build; "scan": the instruction names found in the binary. */
  source: "known" | "scan";
  capabilities: Capabilities;
}

export interface KnownBinary {
  id: string;
  sha256: string;
  size: number;
  instructions: string[];
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** The binary without the zero padding an upgrade to a smaller binary leaves in ProgramData. */
export function trimPadding(elf: Uint8Array): Uint8Array {
  let end = elf.length;
  while (end > 0 && elf[end - 1] === 0) end--;
  return elf.subarray(0, end);
}

export async function programHash(elf: Uint8Array): Promise<string> {
  return hex(await sha256(trimPadding(elf)));
}

/** The instructions an ELF has, found through Anchor's "Instruction: <Name>" log strings. */
export function scanInstructions(elf: Uint8Array): string[] {
  const text = new TextDecoder("latin1").decode(elf);
  return INSTRUCTIONS.filter((ix) => text.includes(instructionLogLine(ix)));
}

function capabilitiesOf(instructions: readonly string[]): Capabilities {
  const caps = Object.fromEntries(INSTRUCTIONS.map((ix) => [camel(ix), instructions.includes(ix)])) as Capabilities;
  return caps;
}

/** What `elf` (the binary, without the ProgramData header) can do; `registry` is the app's record of known builds. */
export async function inspectProgram(elf: Uint8Array, registry: readonly KnownBinary[] = binaries as KnownBinary[]): Promise<ProgramInfo> {
  const trimmed = trimPadding(elf);
  const digest = await programHash(trimmed);
  const known = registry.find((b) => b.sha256 === digest);
  if (known) return { sha256: digest, size: trimmed.length, known: known.id, source: "known", capabilities: capabilitiesOf(known.instructions) };
  return { sha256: digest, size: trimmed.length, known: null, source: "scan", capabilities: capabilitiesOf(scanInstructions(trimmed)) };
}

/** Reads the deployed program (its ProgramData account, about 650 KB) and inspects it. Throws when the chain cannot be read. */
export async function readProgramInfo(c: Pick<Connection, "getAccountInfo">, programId: PublicKey = PROGRAM_ID, registry?: readonly KnownBinary[]): Promise<ProgramInfo> {
  const program = await c.getAccountInfo(programId, "confirmed");
  // Upgradeable loader: tag 2 (Program) then the ProgramData address.
  if (!program || program.data.length < 36) throw new Error("the niara_wallet program account was not found");
  const programData = new PublicKey(program.data.subarray(4, 36));
  const data = await c.getAccountInfo(programData, "confirmed");
  if (!data || data.data.length <= PROGRAM_DATA_HEADER) throw new Error("the niara_wallet program data was not found");
  return inspectProgram(data.data.subarray(PROGRAM_DATA_HEADER), registry);
}

/** What the app's own flows use that an older program may lack. A program with all of it is not read again. */
export const NEEDED_BY_APP: readonly Capability[] = ["executeProposal"];

/**
 * One read per instance of the server (or tool process): the promise is kept, so concurrent callers share
 * it. A failed read is not kept; the next call tries again. A program that still lacks something the app
 * needs is read again after `maxAgeMs`, so an upgrade is noticed without restarting the server.
 */
export function createProgramReader(read: () => Promise<ProgramInfo>, now: () => number = Date.now, maxAgeMs = 5 * 60_000) {
  let kept: { at: number; info: Promise<ProgramInfo>; complete: boolean } | null = null;
  return {
    info(): Promise<ProgramInfo> {
      if (kept && (kept.complete || now() - kept.at < maxAgeMs)) return kept.info;
      const entry = { at: now(), info: read(), complete: false };
      kept = entry;
      entry.info.then(
        (i) => {
          entry.complete = NEEDED_BY_APP.every((c) => i.capabilities[c]);
        },
        () => {
          if (kept === entry) kept = null;
        },
      );
      return entry.info;
    },
    /** Forget the kept answer. */
    fresh() {
      kept = null;
    },
  };
}

/** The relayer's code (and a RelayError's) for a transaction that needs an instruction the deployed program lacks. */
export const PROGRAM_TOO_OLD = "program-too-old";

/** A flow needs an instruction the deployed program lacks. Shown as a sentence in the app's language (lib/error-text.ts). */
export class ProgramTooOldError extends Error {
  readonly capability: Capability;
  constructor(capability: Capability) {
    super(`the deployed niara_wallet program does not have the ${capability} instruction yet`);
    this.name = "ProgramTooOldError";
    this.capability = capability;
  }
}

/** Throws ProgramTooOldError when the program is known to lack `capability`. */
export function requireCapability(info: ProgramInfo, capability: Capability): void {
  if (!info.capabilities[capability]) throw new ProgramTooOldError(capability);
}

/** What the guard answers on the wire (GET /api/program). */
export type ProgramInfoJson = ProgramInfo;
