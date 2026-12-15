// Test helper: a local stand-in for the Upstash REST API (POST / with one command, POST /pipeline
// with several), in memory, for the end-to-end tests that must change the app's store directly
// (charge-link.spec.ts: a tampered label). Only the commands the app uses. Listens on 127.0.0.1.
//   node fake-upstash.ts [port]        (default 8079; any bearer token is accepted)
import { createServer } from "node:http";

type Entry = { v: string | Map<string, string>; exp: number | null };
const db = new Map<string, Entry>();

const live = (k: string): Entry | null => {
  const e = db.get(k);
  if (e && e.exp !== null && e.exp <= Date.now()) {
    db.delete(k);
    return null;
  }
  return e ?? null;
};
const str = (k: string) => {
  const e = live(k);
  return typeof e?.v === "string" ? e.v : null;
};
const hash = (k: string, create = false) => {
  const e = live(k);
  if (e && e.v instanceof Map) return e.v;
  if (!create) return null;
  const m = new Map<string, string>();
  db.set(k, { v: m, exp: null });
  return m;
};

function run(cmd: string[]): unknown {
  const [name, ...a] = cmd;
  switch (name?.toUpperCase()) {
    case "SET": {
      const [k, v, ...opts] = a as [string, string, ...string[]];
      const up = opts.map((o) => o.toUpperCase());
      if (up.includes("NX") && live(k)) return null;
      const ex = up.indexOf("EX");
      db.set(k, { v, exp: ex >= 0 ? Date.now() + Number(opts[ex + 1]) * 1000 : null });
      return "OK";
    }
    case "GET":
      return str(a[0]!);
    case "GETDEL": {
      const v = str(a[0]!);
      db.delete(a[0]!);
      return v;
    }
    case "DEL":
      return a.filter((k) => db.delete(k)).length;
    case "INCR": {
      const e = live(a[0]!);
      const n = Number(typeof e?.v === "string" ? e.v : 0) + 1;
      db.set(a[0]!, { v: String(n), exp: e?.exp ?? null });
      return n;
    }
    case "EXPIRE": {
      const e = live(a[0]!);
      if (!e) return 0;
      e.exp = Date.now() + Number(a[1]) * 1000;
      return 1;
    }
    case "HSET": {
      const m = hash(a[0]!, true)!;
      let added = 0;
      for (let i = 1; i + 1 < a.length; i += 2) {
        if (!m.has(a[i]!)) added++;
        m.set(a[i]!, a[i + 1]!);
      }
      return added;
    }
    case "HGET":
      return hash(a[0]!)?.get(a[1]!) ?? null;
    case "HGETALL":
      return [...(hash(a[0]!)?.entries() ?? [])].flat();
    case "HDEL":
      return a.slice(1).filter((f) => hash(a[0]!)?.delete(f)).length;
    case "HEXISTS":
      return hash(a[0]!)?.has(a[1]!) ? 1 : 0;
    case "HLEN":
      return hash(a[0]!)?.size ?? 0;
    case "EVAL": {
      // Only the two scripts of src/lib/server/lock.ts, if KEYS[1] still holds ARGV[1]: the release
      // (delete it) and, since W7j, the extend (EXPIRE it ARGV[2] seconds from now).
      const [script, , key, token, ttl] = a;
      if (!/redis\.call\('get', KEYS\[1\]\) == ARGV\[1\]/.test(script ?? "")) throw new Error("unsupported script");
      if (str(key!) !== token) return 0;
      if (/redis\.call\('expire', KEYS\[1\], ARGV\[2\]\)/.test(script!)) return run(["EXPIRE", key!, ttl!]);
      if (/redis\.call\('del', KEYS\[1\]\)/.test(script!)) return Number(db.delete(key!));
      throw new Error("unsupported script");
    }
    default:
      throw new Error(`unsupported command ${name}`);
  }
}

const port = Number(process.argv[2] ?? 8079);
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    try {
      if (req.method !== "POST") throw new Error("POST only");
      const parsed = JSON.parse(body) as string[] | string[][];
      const out = req.url === "/pipeline" ? (parsed as string[][]).map((c) => ({ result: run(c.map(String)) })) : { result: run((parsed as string[]).map(String)) };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(e) }));
    }
  });
});
// Never close an idle connection before the app does. Node closes one after 5 s by default; the
// app's fetch (undici) keeps an idle connection about as long, so on a loaded machine (W7f WebKit
// loop, run 6) the app sent a request on a connection this server had just closed: "fetch failed:
// other side closed" and a 503. A stand-in must not add failures of its own: with 10 minutes here
// the app always closes an idle connection first.
server.keepAliveTimeout = 600_000;
server.listen(port, "127.0.0.1", () => console.log(`fake upstash on http://127.0.0.1:${port}`));
