// The browser's side of the BotID pass (W7f task C; the server side and the reasons are in
// lib/server/botid-pass.ts). In the background, at most every 25 minutes, the page asks
// POST /api/botid; BotID's client attaches its challenge answer to that one request, and on a Basic
// pass the server sets an HttpOnly cookie that lifts this address's per-IP ceilings.
//
// Nothing waits for it and nothing depends on it: BotID is loaded only here, with a dynamic import,
// it protects only /api/botid (never a payment, read or wallet creation), and any failure (the
// module or its challenge script does not load, an old engine, a blocker, a timeout, off Vercel)
// ends silently with no cookie, which leaves the standard limits every request had before.

export const BOTID_PATH = "/api/botid";
/** How often the page asks again (the cookie lives 30 minutes). */
export const BOTID_EVERY_MS = 25 * 60_000;
/** Give up on one attempt after this long (its request may still finish; nothing waits for it). */
export const BOTID_TIMEOUT_MS = 10_000;
const NEXT_KEY = "niara-wallet:botid-next";

export interface BotIdDeps {
  /** Patches fetch for BOTID_PATH only (botid/client/core initBotId). */
  init: () => Promise<void>;
  fetch: typeof fetch;
  now: () => number;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  timeoutMs?: number;
}

let initialized: Promise<void> | null = null;

/** One background attempt if the last one is older than BOTID_EVERY_MS. Never throws. Returns what happened. */
export async function refreshBotIdPass(deps: BotIdDeps): Promise<"skipped" | "asked" | "failed"> {
  try {
    const next = Number(deps.storage?.getItem(NEXT_KEY) ?? 0);
    if (Number.isFinite(next) && next > deps.now()) return "skipped";
    // Whatever happens next, do not ask again before the interval (no retry storm on a failure).
    deps.storage?.setItem(NEXT_KEY, String(deps.now() + BOTID_EVERY_MS));
    // A failed load is forgotten, so the next interval tries again.
    initialized ??= deps.init().catch((e: unknown) => {
      initialized = null;
      throw e;
    });
    await initialized;
    const attempt = deps.fetch(BOTID_PATH, { method: "POST", cache: "no-store", credentials: "same-origin" });
    attempt.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), deps.timeoutMs ?? BOTID_TIMEOUT_MS);
    });
    try {
      await Promise.race([attempt, timeout]);
    } finally {
      clearTimeout(timer);
    }
    return "asked";
  } catch {
    return "failed";
  }
}

/** Test seam: forget the module-level init. */
export function resetBotIdForTests() {
  initialized = null;
}

/** The browser's dependencies: BotID's client protecting BOTID_PATH only, Basic level. */
export function browserBotIdDeps(): BotIdDeps {
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  return {
    init: async () => {
      const { initBotId } = await import("botid/client/core");
      initBotId({ protect: [{ path: BOTID_PATH, method: "POST", advancedOptions: { checkLevel: "basic" } }] });
    },
    fetch: (input, init) => window.fetch(input, init),
    now: () => Date.now(),
    storage,
  };
}
