// Short-lived cache plus in-flight dedupe for async reads. Failures are never
// cached. The clock is a parameter so tests need no timers.

export interface Memo {
  /** Same key within `ttlMs` (or still in flight): the same result, one call of `fn`. */
  run<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T>;
  /** Forget everything (after a write the user just made, or on manual refresh). */
  clear(): void;
}

export function createMemo(now: () => number = Date.now, maxEntries = 200): Memo {
  const entries = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();
  return {
    run<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
      const hit = entries.get(key);
      if (hit && now() - hit.at < hit.ttl) return hit.value as Promise<T>;
      const value = fn();
      entries.delete(key);
      entries.set(key, { at: now(), ttl: ttlMs, value });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value as string);
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      return value;
    },
    clear: () => entries.clear(),
  };
}
