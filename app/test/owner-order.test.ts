// W7e task A: two devices of one wallet sending owner actions close together. The program accepts
// an owner action only at the wallet's current nonce and consumes it in the same transaction, so of
// two actions signed with the same nonce at most one executes. These tests drive the relayer's
// ordering (owner-order.ts) on a small model of that rule, with no timers: every step is explicit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BUSY_MESSAGE, OWNER_LOCK_TTL_SEC, OWNER_ORDER, STALE_NONCE_MESSAGE, sendInOrder, type OrderLimits, type SendState, type Sent } from "../src/lib/server/owner-order.ts";
import { RelayRejected } from "../src/lib/server/relay-policy.ts";
import { BAD_NONCE_CODE, RelayError, STALE_NONCE, failedOnChain } from "../src/lib/chain.ts";
import { OwnerActionError } from "../src/lib/owner.ts";
import { errorText } from "../src/lib/error-text.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

const idl = JSON.parse(readFileSync(new URL("../../client/idl/niara_wallet.json", import.meta.url), "utf8")) as { errors: { code: number; name: string }[] };

/** The wallet's nonce rule (execute.rs): `nonce == wallet.nonce`, then `wallet.nonce += 1`, atomically. */
class Chain {
  nonce = 0n;
  /** Sent, not landed yet: the transactions a "processed" read does not see. */
  inFlight: { sig: string; nonce: bigint }[] = [];
  results = new Map<string, "confirmed" | "failed">();
  sent: string[] = [];
  paid: string[] = [];

  /** The relayer's simulation against the newest state: BadNonce if the nonce is already used. */
  simulate(nonce: bigint) {
    if (nonce !== this.nonce) {
      const e = new RelayRejected("BadNonce", "Nonce does not match the wallet nonce", 422);
      e.logs = ["Program log: AnchorError ... BadNonce"];
      throw e;
    }
  }
  send(sig: string, nonce: bigint): Sent {
    this.sent.push(sig);
    this.inFlight.push({ sig, nonce });
    return { signature: sig, blockhash: "bh", lastValidBlockHeight: 100 };
  }
  /** The next in-flight transaction lands: it executes only at the current nonce. */
  land() {
    const tx = this.inFlight.shift();
    if (!tx) return;
    if (tx.nonce === this.nonce) {
      this.nonce += 1n;
      this.paid.push(tx.sig);
      this.results.set(tx.sig, "confirmed");
    } else this.results.set(tx.sig, "failed"); // BadNonce on-chain: nothing moved
  }
  state(sig: string): SendState {
    return this.results.get(sig) ?? "pending";
  }
}

/** The shared per-wallet lock (Upstash SET NX in production). */
class Lock {
  holder: string | null = null;
  n = 0;
  acquire = async () => {
    if (this.holder) return null;
    this.holder = `t${++this.n}`;
    return this.holder;
  };
  release = async (token: string) => {
    if (this.holder === token) this.holder = null;
  };
}

const LIMITS: OrderLimits = { waitMs: 1000, followMs: 1000, pollMs: 100 };

/** A fake clock that moves only when a request sleeps; each sleep also lets the chain make one step. */
function clock(step: () => void) {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; step(); } };
}

function relay(chain: Chain, lock: Lock, sig: string, nonce: bigint, c: ReturnType<typeof clock>) {
  return sendInOrder(
    {
      acquire: lock.acquire,
      release: lock.release,
      send: async () => {
        chain.simulate(nonce);
        return chain.send(sig, nonce);
      },
      state: async (s) => chain.state(s.signature),
      sleep: c.sleep,
      now: c.now,
    },
    LIMITS,
  );
}

test("BadNonce has the code the client checks", () => {
  assert.equal(idl.errors.find((e) => e.name === "BadNonce")?.code, BAD_NONCE_CODE);
});

test("the race before the fix: both devices sign nonce 0, both simulations pass, both are sent, one fails on-chain", () => {
  const chain = new Chain();
  // Device A's request: simulated and sent; the relayer answered at once (not landed yet).
  chain.simulate(0n);
  chain.send("A", 0n);
  // Device B read the nonce before A landed and signed 0 too: its simulation still sees 0.
  chain.simulate(0n);
  chain.send("B", 0n);
  chain.land();
  chain.land();
  assert.deepEqual(chain.sent, ["A", "B"]);
  assert.equal(chain.state("A"), "confirmed");
  assert.equal(chain.state("B"), "failed"); // BadNonce on-chain; the relayer paid its fee
  assert.deepEqual(chain.paid, ["A"]);
});

test("with the order: two requests with the same nonce at once, the second waits, is refused before sending, nothing is paid twice", async () => {
  const chain = new Chain();
  const lock = new Lock();
  const c = clock(() => chain.land());
  const [a, b] = await Promise.allSettled([relay(chain, lock, "A", 0n, c), relay(chain, lock, "B", 0n, c)]);
  assert.equal(a.status, "fulfilled");
  assert.equal(a.status === "fulfilled" && a.value.followed, "confirmed");
  assert.equal(b.status, "rejected");
  const e = (b as PromiseRejectedResult).reason;
  assert.ok(e instanceof RelayRejected);
  assert.equal(e.code, "stale-nonce");
  assert.equal(e.status, 409);
  assert.equal(e.message, STALE_NONCE_MESSAGE);
  assert.deepEqual(chain.sent, ["A"]); // B was never sent: no on-chain failure, no fee
  assert.deepEqual(chain.paid, ["A"]);
  assert.equal(chain.nonce, 1n);
  assert.equal(lock.holder, null);
});

test("device B confirms again with the new nonce: both payments land, each once", async () => {
  const chain = new Chain();
  const lock = new Lock();
  const c = clock(() => chain.land());
  const [, b] = await Promise.allSettled([relay(chain, lock, "A", 0n, c), relay(chain, lock, "B", 0n, c)]);
  assert.equal(b.status, "rejected");
  // The page re-reads the wallet (nonce 1) and the passkey signs again.
  const again = await relay(chain, lock, "B2", chain.nonce, c);
  assert.equal(again.followed, "confirmed");
  assert.deepEqual(chain.paid, ["A", "B2"]);
  assert.equal(chain.nonce, 2n);
});

test("a request signed after the previous action landed waits for it and goes through", async () => {
  const chain = new Chain();
  const lock = new Lock();
  const c = clock(() => chain.land());
  const first = relay(chain, lock, "A", 0n, c);
  const second = relay(chain, lock, "B", 1n, c); // B read the nonce at "processed" after A was counted
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.followed, "confirmed");
  assert.equal(b.followed, "confirmed");
  assert.deepEqual(chain.paid, ["A", "B"]);
});

test("busy: the previous action never settles in time, the request is refused before anything is sent", async () => {
  const chain = new Chain();
  const lock = new Lock();
  lock.holder = "someone-else";
  const c = clock(() => {});
  await assert.rejects(relay(chain, lock, "B", 0n, c), (e: unknown) => e instanceof RelayRejected && e.code === "busy" && e.status === 409 && e.message === BUSY_MESSAGE);
  assert.deepEqual(chain.sent, []);
  assert.equal(lock.holder, "someone-else");
});

test("a transaction still pending when the relayer stops following keeps the lock (until its TTL, past the blockhash's life)", async () => {
  const chain = new Chain();
  const lock = new Lock();
  const c = clock(() => {}); // never lands
  const out = await relay(chain, lock, "A", 0n, c);
  assert.equal(out.followed, "pending");
  assert.notEqual(lock.holder, null);
  assert.ok(OWNER_LOCK_TTL_SEC >= 90 + 20, "the TTL outlives a blockhash (150 blocks) and the time before the send");
});

test("failed or expired transactions free the lock; other send errors pass through and free it", async () => {
  for (const settled of ["failed", "expired"] as const) {
    const lock = new Lock();
    const c = clock(() => {});
    const out = await sendInOrder(
      { acquire: lock.acquire, release: lock.release, send: async () => ({ signature: "x", blockhash: "b", lastValidBlockHeight: 1 }), state: async () => settled, sleep: c.sleep, now: c.now },
      LIMITS,
    );
    assert.equal(out.followed, settled);
    assert.equal(lock.holder, null);
  }
  const lock = new Lock();
  const c = clock(() => {});
  const boom = new RelayRejected("too-expensive", "this transaction would cost the payer more than allowed", 422);
  await assert.rejects(
    sendInOrder({ acquire: lock.acquire, release: lock.release, send: async () => Promise.reject(boom), state: async () => "pending", sleep: c.sleep, now: c.now }, LIMITS),
    (e: unknown) => e === boom,
  );
  assert.equal(lock.holder, null);
});

test("the client: an on-chain BadNonce is its own outcome, any other failure stays 'failed'", () => {
  const stale = failedOnChain({ InstructionError: [1, { Custom: BAD_NONCE_CODE }] });
  assert.equal(stale.code, STALE_NONCE);
  assert.equal(failedOnChain({ InstructionError: [1, { Custom: 6000 }] }).code, "failed");
  assert.equal(failedOnChain("AccountInUse").code, "failed");
});

test("the page says plainly that nothing was sent and asks to confirm again (PT and EN)", () => {
  for (const t of [en, pt]) {
    const stale = new OwnerActionError("stale", "x");
    assert.equal(errorText(stale, t), t.errors.stale);
    assert.equal(errorText(new RelayError(STALE_NONCE, "x"), t), t.errors.stale);
    assert.equal(errorText(new RelayError("busy", "x"), t), t.errors.busy);
  }
  assert.match(en.errors.stale, /not sent and nothing moved/);
  assert.match(pt.errors.stale, /não foi enviada e nada saiu/);
});

test("the relay route sends every owner action through the order, and only owner actions", () => {
  const src = readFileSync(new URL("../src/app/api/relay/route.ts", import.meta.url), "utf8");
  assert.match(src, /if \(plan\.kind !== "execute"\) return json\(\{ ok: true, \.\.\.\(await send\(\)\) \}, 200\);/);
  assert.match(src, /await sendInOrder\(\{\s*acquire: \(\) => acquireLock\("owner", wallet, OWNER_LOCK_TTL_SEC\)/);
  const send = readFileSync(new URL("../src/lib/server/send.ts", import.meta.url), "utf8");
  assert.match(send, /commitment: "processed",/);
});

// ---- W7f task E: the relay function's own time limit

test("the relay route may run longer than its longest wait (25 s for the lock + 45 s following), with room for the reads around them", () => {
  const src = readFileSync(new URL("../src/app/api/relay/route.ts", import.meta.url), "utf8");
  const m = /^export const maxDuration = (\d+);$/m.exec(src);
  assert.ok(m, "the route pins its maximum duration (a literal: Next.js reads it at build time)");
  const max = Number(m![1]);
  const waits = Math.ceil((OWNER_ORDER.waitMs + OWNER_ORDER.followMs) / 1000);
  assert.equal(waits, 70);
  // Around the waits: the store, the devnet check, the plan's account reads, the rent marker, the
  // blockhash, balance and simulation, each with up to 4 retries capped at 8 s (rpc/backoff.ts).
  assert.ok(max >= waits + 60, `maxDuration ${max} s leaves at least 60 s beyond the ${waits} s of waiting`);
  assert.ok(max <= 300, "within Vercel's Hobby maximum with Fluid compute (300 s), so no plan refuses the deployment");
  assert.ok(OWNER_LOCK_TTL_SEC < max, "a request that holds the lock and is cut off frees the wallet by the TTL, not by the time limit");
});

test("a relay function cut off right after its send never releases the lock: the wallet waits for the TTL, and nothing executes twice", async () => {
  // Cut off after the send (time limit, crash, redeploy): the lock is held, nobody releases it.
  for (const outcome of ["lands", "expires", "still in flight when the lock is free"] as const) {
    const chain = new Chain();
    const lock = new Lock();
    await lock.acquire();
    chain.simulate(0n);
    chain.send("A", 0n);
    // Until the TTL, device B's request waits and is refused "busy" with nothing sent.
    const c = clock(() => {});
    await assert.rejects(relay(chain, lock, "B", 0n, c), (e: unknown) => e instanceof RelayRejected && e.code === "busy");
    assert.deepEqual(chain.sent, ["A"]);
    if (outcome === "lands") chain.land();
    if (outcome === "expires") chain.inFlight.shift(); // past its blockhash: it can never land
    lock.holder = null; // the TTL (120 s) ran out
    if (outcome === "still in flight when the lock is free") {
      // Only if A outlived the TTL (it cannot: a blockhash lives 150 blocks, about 60 to 90 s):
      // B's simulation still sees nonce 0 and B is sent too; the nonce rule executes one of them.
      const b = relay(chain, lock, "B", 0n, clock(() => chain.land()));
      await b.catch(() => undefined);
      assert.deepEqual(chain.paid, ["A"]);
      assert.equal(chain.state("B"), "failed");
      continue;
    }
    const b = relay(chain, lock, "B", 0n, clock(() => chain.land()));
    if (outcome === "lands") {
      await assert.rejects(b, (e: unknown) => e instanceof RelayRejected && e.code === "stale-nonce");
      assert.deepEqual(chain.paid, ["A"]);
    } else {
      assert.equal((await b).followed, "confirmed");
      assert.deepEqual(chain.paid, ["B"]);
    }
  }
});
