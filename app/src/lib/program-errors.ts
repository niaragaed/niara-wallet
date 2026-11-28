// Human-readable failures: niara_wallet error codes (from the IDL) and the
// common runtime errors a relayed transaction can hit.
import idl from "../../../client/idl/niara_wallet.json" with { type: "json" };

const PROGRAM_ERRORS = new Map<number, { name: string; msg: string }>(
  (idl.errors as { code: number; name: string; msg: string }[]).map((e) => [e.code, { name: e.name, msg: e.msg }]),
);

export function programError(code: number): { name: string; msg: string } | null {
  return PROGRAM_ERRORS.get(code) ?? null;
}

/**
 * Turns a simulation/transaction error (`TransactionError` JSON) into a short
 * message and a stable code.
 */
export function describeTxError(err: unknown, logs: string[] = []): { code: string; message: string } {
  const e = err as { InstructionError?: [number, unknown] } | string | null;
  if (e && typeof e === "object" && Array.isArray(e.InstructionError)) {
    const [, inner] = e.InstructionError;
    const custom = (inner as { Custom?: number })?.Custom;
    if (typeof custom === "number") {
      const known = programError(custom);
      if (known) return { code: known.name, message: known.msg };
      if (logs.some((l) => l.includes("Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") || l.includes("Program Tokenkeg"))) {
        if (custom === 1) return { code: "InsufficientTokens", message: "Not enough tokens in the account" };
      }
      return { code: `Custom${custom}`, message: `Program error ${custom}` };
    }
    if (typeof inner === "string") return { code: inner, message: inner };
  }
  if (typeof e === "string") {
    if (e === "InsufficientFundsForRent") return { code: e, message: "The recipient would be below the rent-exempt minimum" };
    return { code: e, message: e };
  }
  return { code: "TransactionFailed", message: "The transaction failed" };
}
