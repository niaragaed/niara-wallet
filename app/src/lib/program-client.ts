// The browser's view of the deployed program (lib/program-version.ts, GET /api/program): asked once per
// page load and kept. Fails open: if the server cannot say, the flow goes on and the chain decides.
import { ProgramTooOldError, requireCapability, type Capability, type ProgramInfo } from "./program-version.ts";

let kept: Promise<ProgramInfo | null> | null = null;

/** What the deployed program can do, or null when it could not be read. */
export function programInfo(fetchImpl: typeof fetch = fetch): Promise<ProgramInfo | null> {
  kept ??= (async () => {
    const r = await fetchImpl("/api/program", { cache: "no-store" });
    if (!r.ok) throw new Error(`program ${r.status}`);
    return (await r.json()) as ProgramInfo;
  })().catch(() => null);
  // A program that lacks something is asked again next time (the owner may have upgraded it since).
  kept.then((i) => {
    if (!i || !i.capabilities.executeProposal) kept = null;
  });
  return kept;
}

/** Throws ProgramTooOldError, before anything is signed or sent, when the deployed program lacks `capability`. */
export async function requireProgramCapability(capability: Capability, fetchImpl?: typeof fetch): Promise<void> {
  const info = await programInfo(fetchImpl);
  if (info) requireCapability(info, capability);
}

export { ProgramTooOldError };
