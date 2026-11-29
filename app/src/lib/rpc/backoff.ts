// Retry with exponential backoff and jitter for RPC calls (browser and server).
// Pure: the clock, the random source and the sleep function are parameters.

/** Thrown when the RPC kept answering 429/5xx (or was unreachable) after every retry. */
export class RpcBusyError extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(status === null ? "RPC unreachable" : `RPC busy (HTTP ${status})`);
    this.name = "RpcBusyError";
    this.status = status;
  }
}

export interface BackoffOptions {
  /** Retries after the first attempt. */
  retries: number;
  /** Delay before the first retry, in ms. */
  baseMs: number;
  /** Upper bound of any single delay, in ms. */
  capMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { retries: 4, baseMs: 400, capMs: 8_000 };

/** HTTP statuses worth retrying: rate limit and server-side failures. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

/**
 * "Full jitter" delay for retry number `attempt` (0 = first retry): a random
 * value in [0, min(cap, base * 2^attempt)). `random` returns a value in [0, 1).
 */
export function backoffDelay(attempt: number, opts: Pick<BackoffOptions, "baseMs" | "capMs">, random: () => number = Math.random): number {
  const ceiling = Math.min(opts.capMs, opts.baseMs * 2 ** Math.max(0, attempt));
  return Math.floor(random() * ceiling);
}

/** Retry-After header (seconds or an HTTP date) in ms, or null. */
export function retryAfterMs(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.floor(secs * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export interface RetryDeps {
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => number;
}

const realDeps: RetryDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  now: Date.now,
};

/**
 * `fetch` that retries 429/5xx responses and network failures. A server
 * Retry-After is honored (capped at capMs). After the last retry it throws
 * RpcBusyError instead of returning the raw error response.
 */
export function retryingFetch(
  base: typeof fetch,
  opts: BackoffOptions = DEFAULT_BACKOFF,
  deps: Partial<RetryDeps> = {},
): typeof fetch {
  const d = { ...realDeps, ...deps };
  return async (input, init) => {
    let lastStatus: number | null = null;
    for (let attempt = 0; ; attempt++) {
      let wait: number | null = null;
      try {
        const res = await base(input, init);
        if (!isRetryableStatus(res.status)) return res;
        lastStatus = res.status;
        wait = retryAfterMs(res.headers.get("retry-after"), d.now());
        void res.body?.cancel().catch(() => {});
      } catch (e) {
        if (init?.signal?.aborted) throw e;
        lastStatus = null;
      }
      if (attempt >= opts.retries) throw new RpcBusyError(lastStatus);
      await d.sleep(Math.min(opts.capMs, wait ?? backoffDelay(attempt, opts, d.random)));
    }
  };
}
