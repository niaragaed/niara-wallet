// The in-memory fallback of the stores (development and the local-validator tests; production
// always uses Upstash, rate-limit.ts). One map per name for the whole process: the proxy
// (src/proxy.ts) is bundled apart from the route handlers, so a module-level Map would give each
// bundle its own copy and the proxy would not see what a route wrote.
import "server-only";

export function processMap<K, V>(name: string): Map<K, V> {
  const g = globalThis as unknown as Record<symbol, Map<K, V> | undefined>;
  const key = Symbol.for(`niara-wallet:memory:${name}`);
  return (g[key] ??= new Map<K, V>());
}
