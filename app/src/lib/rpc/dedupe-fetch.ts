// `fetch` wrapper for JSON-RPC POSTs that
//  - shares one network call between identical in-flight requests (web3.js
//    gives every request its own id, so the id is not part of the key and is
//    put back on each answer), and
//  - keeps answers that never change: a confirmed transaction, the rent
//    minimum. Everything else is fetched again.
// Anything that is not a JSON-RPC POST passes through untouched.

/** Methods whose successful answer is immutable (or constant) and how long to keep it. */
const KEEP_MS: Readonly<Record<string, number>> = {
  getTransaction: Infinity,
  getMinimumBalanceForRentExemption: 10 * 60_000,
};
const MAX_KEPT = 300;

interface Parsed {
  id: unknown;
  method: string;
  key: string;
}

function parse(init: RequestInit | undefined): Parsed | null {
  if (init?.method !== "POST" || typeof init.body !== "string") return null;
  try {
    const b = JSON.parse(init.body) as { id?: unknown; method?: unknown; params?: unknown };
    if (typeof b.method !== "string") return null;
    return { id: b.id, method: b.method, key: `${b.method}:${JSON.stringify(b.params ?? [])}` };
  } catch {
    return null;
  }
}

export function dedupingFetch(base: typeof fetch, now: () => number = Date.now): typeof fetch {
  const inflight = new Map<string, Promise<{ status: number; text: string }>>();
  const kept = new Map<string, { until: number; text: string }>();

  const answer = (text: string, status: number, id: unknown) => {
    let out = text;
    try {
      out = JSON.stringify({ ...(JSON.parse(text) as object), id });
    } catch {
      // not JSON: hand it back as is
    }
    return new Response(out, { status, headers: { "Content-Type": "application/json" } });
  };

  return async (input, init) => {
    const p = parse(init);
    if (!p) return base(input, init);

    const k = kept.get(p.key);
    if (k && k.until > now()) return answer(k.text, 200, p.id);

    let pending = inflight.get(p.key);
    if (!pending) {
      pending = base(input, init)
        .then(async (res) => ({ status: res.status, text: await res.text() }))
        .finally(() => inflight.delete(p.key));
      inflight.set(p.key, pending);
      void pending.then(({ status, text }) => {
        const ttl = KEEP_MS[p.method];
        if (ttl === undefined || status !== 200) return;
        try {
          const body = JSON.parse(text) as { result?: unknown; error?: unknown };
          if (body.error !== undefined || body.result === null || body.result === undefined) return;
        } catch {
          return;
        }
        kept.set(p.key, { until: ttl === Infinity ? Infinity : now() + ttl, text });
        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
      }, () => {});
    }
    const { status, text } = await pending;
    return answer(text, status, p.id);
  };
}
