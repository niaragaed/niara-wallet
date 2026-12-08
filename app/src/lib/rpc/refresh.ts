// Re-reading the chain right after a transaction is confirmed (W7 task D). A node behind the one
// that confirmed can still answer with the old balance for a moment, so the read is retried with a
// short backoff until it differs from what was on screen, for at most MAX_WAIT_MS; then the latest
// value is shown anyway (the screen marks it "updating"). Pure: the sleep and clock are parameters.

/** Delays between re-reads after a confirmation, in ms (sum under 10 s). */
export const REFRESH_DELAYS_MS = [300, 600, 900, 1200, 1500, 2000, 2500] as const;
export const MAX_WAIT_MS = 10_000;

export interface RefreshDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const realDeps: RefreshDeps = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now };

/**
 * Reads `read()` until `changed(value)` is true or MAX_WAIT_MS passed. The first read is immediate.
 * `onValue` sees every value read (the screen can show the latest one at once). A failed read is
 * retried like an unchanged one; if every read failed, the last error is thrown.
 */
export async function refreshUntilChanged<T>(
  read: () => Promise<T>,
  changed: (value: T) => boolean,
  opts: { onValue?: (value: T) => void; deps?: Partial<RefreshDeps>; delays?: readonly number[]; maxWaitMs?: number } = {},
): Promise<{ value: T; changed: boolean }> {
  const d = { ...realDeps, ...opts.deps };
  const delays = opts.delays ?? REFRESH_DELAYS_MS;
  const start = d.now();
  let last: { value: T } | null = null;
  let error: unknown = null;
  for (let i = 0; ; i++) {
    try {
      const value = await read();
      last = { value };
      opts.onValue?.(value);
      if (changed(value)) return { value, changed: true };
    } catch (e) {
      error = e;
    }
    const wait = delays[Math.min(i, delays.length - 1)]!;
    if (d.now() - start + wait > (opts.maxWaitMs ?? MAX_WAIT_MS)) break;
    await d.sleep(wait);
  }
  if (last) return { value: last.value, changed: false };
  throw error;
}

/** The parts of a wallet's balances that a transfer changes, as one comparable string. */
export function balanceFingerprint(b: { lamports: bigint; tokens: readonly { amount: bigint | null }[] }): string {
  return [b.lamports, ...b.tokens.map((t) => t.amount ?? -1n)].join(":");
}

// ------------------------------------------------------------------ "a transaction just confirmed"

export const WALLET_CHANGED_EVENT = "niara:wallet-changed";

/** When this tab last saw one of its own transactions confirmed (ms), so a screen that mounts right after still expects new values. */
let lastChangeAt = 0;
export function lastWalletChangeAt(): number {
  return lastChangeAt;
}

/** Called once a transaction this tab sent is confirmed: screens showing balances refetch at once. */
export function notifyWalletChanged(signature: string, now: number = Date.now()): void {
  lastChangeAt = now;
  baseline = new Map(seen);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(WALLET_CHANGED_EVENT, { detail: { signature } }));
}

/** The last balances fingerprint a screen showed, per wallet (survives client-side navigation). */
const seen = new Map<string, string>();
/** What was on screen when the last confirmation came: a screen that mounts later still knows what "old" looks like. */
let baseline = new Map<string, string>();
export function balancesBeforeLastChange(wallet: string): string | null {
  return baseline.get(wallet) ?? null;
}
export const lastSeenBalances = {
  get: (wallet: string) => seen.get(wallet) ?? null,
  set: (wallet: string, fp: string) => void seen.set(wallet, fp),
};

