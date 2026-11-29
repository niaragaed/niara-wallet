// Polling that slows down while the tab is hidden and catches up when it is shown again.

/** Hidden tabs poll this many times slower, and never faster than HIDDEN_MIN_MS. */
export const HIDDEN_FACTOR = 5;
export const HIDDEN_MIN_MS = 15_000;

export function pollDelay(baseMs: number, hidden: boolean): number {
  return hidden ? Math.max(baseMs * HIDDEN_FACTOR, HIDDEN_MIN_MS) : baseMs;
}

/**
 * Runs `tick` now and then after every `baseMs` (slower when hidden), always
 * waiting for the previous tick to finish. Errors are swallowed: `tick` reports its own.
 * Returns a stop function.
 */
export function startPolling(tick: () => Promise<unknown> | void, baseMs: number, immediate = true): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(run, pollDelay(baseMs, document.hidden));
  };
  const run = async () => {
    if (running || stopped) return;
    running = true;
    clearTimeout(timer);
    try {
      await tick();
    } catch {
      // keep polling
    } finally {
      running = false;
    }
    schedule();
  };
  const onVisible = () => {
    if (!document.hidden && !stopped) void run();
  };
  document.addEventListener("visibilitychange", onVisible);
  if (immediate) void run();
  else schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
