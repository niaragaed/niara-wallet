// Owner actions (execute) of one wallet reach the chain one at a time.
//
// The program accepts an owner action only at the wallet's current nonce and consumes it in the same
// transaction (execute.rs: `require!(nonce == wallet.nonce)`, then `wallet.nonce += 1`). Two devices
// of a wallet that read the nonce close together both sign nonce N; at most one of the two can ever
// execute, and the other fails with BadNonce having moved nothing. Before this module the relayer
// simulated at "confirmed" and returned as soon as it had sent, so while device A's transaction was
// on its way (sent, not yet confirmed) device B's simulation still saw nonce N, passed, and B's
// transaction was sent too and failed on-chain (the relayer paid its fee, and the page only said
// "The transaction failed on-chain").
//
// Now the relayer holds a per-wallet lock (shared by every server instance) from before the
// simulation until the transaction is confirmed, failed, or can no longer land (blockhash expired).
// A second request for the same wallet waits for that lock, then simulates against a state that
// includes the first transaction: if its nonce is now stale it is refused before anything is sent
// (409 "stale-nonce", no fee), and the page asks the user to confirm again with the new nonce.
//
// W7j: that 409 also carries the wallet's nonce read under the lock after the winner settled (same
// commitment as the simulation, no older than the winner's slot) and, for the owner's own refused
// request, the next turn: the lock stays held for RETRY_TURN_SEC and its token goes to the refused
// device, whose retry takes the lock over and is the next owner action of the wallet. Without it the
// retry raced the wallet's NEXT action, e.g. the winning device's contacts opening a charges session
// (owner-turn.ts has the W6e evidence and the checks a request passes to earn a turn).
import "server-only";
import { RelayRejected } from "./relay-policy.ts";
import { RETRY_TURN_SEC } from "./owner-turn.ts";

export interface Sent {
  signature: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Where a sent transaction stands: settled ones no longer hold the wallet's order. */
export type SendState = "pending" | "confirmed" | "failed" | "expired";

export interface OrderedSendDeps {
  /** Takes the wallet's lock: a token, or null while another request holds it. */
  acquire: () => Promise<string | null>;
  release: (token: string) => Promise<void>;
  /** Everything done under the lock, up to and including the simulation and the send. */
  send: () => Promise<Sent>;
  state: (sent: Sent) => Promise<SendState>;
  /** The turn this request carries (the token of its refused request's lock): the lock if that turn still holds it, else null. */
  claimTurn?: () => Promise<string | null>;
  /** Keeps the lock `ttlSec` more if `token` still holds it. */
  keep?: (token: string, ttlSec: number) => Promise<boolean>;
  /**
   * After a stale-nonce refusal, still under the lock: the wallet's nonce now and the slot of that read,
   * and whether the refused request is the owner's own (it earns the next turn).
   */
  afterStale?: () => Promise<{ nonce: bigint; slot: number; turn: boolean }>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface OrderLimits {
  /** How long a request waits for the wallet's previous owner action to settle. */
  waitMs: number;
  /** How long the relayer follows its own transaction before answering (the lock stays held after that, until its TTL). */
  followMs: number;
  pollMs: number;
}

/**
 * Lock TTL. Longer than a blockhash's life (150 blocks, about 60 to 90 s) plus the time before the
 * send, so a transaction the relayer stopped following can no longer land once the lock is free.
 */
export const OWNER_LOCK_TTL_SEC = 120;
export const OWNER_ORDER: OrderLimits = { waitMs: 25_000, followMs: 45_000, pollMs: 400 };

export const STALE_NONCE_MESSAGE =
  "Another device of this wallet sent an action first, so this one was not sent and nothing moved. Review it and confirm again.";
export const BUSY_MESSAGE = "Another action of this wallet is still being confirmed; nothing was sent. Try again in a moment.";

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What a stale-nonce refusal tells the refused device for its retry. */
export interface StaleRetry {
  /** The wallet's nonce once the winner settled (decimal string). */
  nonce: string;
  /** The slot of that read: the device reads the wallet no older than this. */
  slot: number;
  /** The wallet's next owner action is reserved for this device's retry for `turnSec` (owner-turn.ts). */
  turn?: string;
  turnSec?: number;
}

export class StaleNonce extends RelayRejected {
  retry?: StaleRetry;
}

/** BadNonce from the simulation: the wallet moved on since this request was signed. */
export function staleNonce(e: unknown): StaleNonce | null {
  if (e instanceof RelayRejected && e.code === "BadNonce") {
    const out = new StaleNonce("stale-nonce", STALE_NONCE_MESSAGE, 409);
    out.logs = e.logs;
    return out;
  }
  return null;
}

/**
 * Sends one owner action of a wallet in order with the others (see the top of this file). Throws
 * RelayRejected "busy" (409) if the previous one has not settled in `waitMs`, and "stale-nonce" (409)
 * if the simulation finds the request's nonce already used; in both cases nothing was sent.
 */
export async function sendInOrder(deps: OrderedSendDeps, limits: OrderLimits = OWNER_ORDER): Promise<Sent & { followed: SendState }> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;

  const waitUntil = now() + limits.waitMs;
  // A retry that carries its turn takes the lock over; otherwise (no turn, or it ran out) it queues.
  let token = (await deps.claimTurn?.().catch(() => null)) ?? (await deps.acquire());
  while (!token) {
    if (now() >= waitUntil) throw new RelayRejected("busy", BUSY_MESSAGE, 409);
    await sleep(limits.pollMs);
    token = await deps.acquire();
  }

  let sent: Sent;
  try {
    sent = await deps.send();
  } catch (e) {
    const stale = staleNonce(e);
    if (!stale) {
      await deps.release(token);
      throw e;
    }
    let kept = false;
    try {
      const after = await deps.afterStale?.();
      if (after) {
        stale.retry = { nonce: after.nonce.toString(), slot: after.slot };
        if (after.turn && deps.keep && (await deps.keep(token, RETRY_TURN_SEC))) {
          stale.retry.turn = token;
          stale.retry.turnSec = RETRY_TURN_SEC;
          kept = true;
        }
      }
    } catch (err) {
      // Without the fresh read the device still retries (it reads the wallet itself); the lock is freed.
      console.error("relay: no retry turn after a stale nonce", err);
    }
    if (!kept) await deps.release(token);
    throw stale;
  }

  // Follow the transaction while holding the lock. Settled (confirmed, failed, expired): release.
  // Still pending when we stop following: keep the lock until its TTL, which outlives the blockhash.
  const followUntil = now() + limits.followMs;
  let state: SendState = "pending";
  try {
    for (;;) {
      state = await deps.state(sent);
      if (state !== "pending" || now() >= followUntil) break;
      await sleep(limits.pollMs);
    }
  } catch {
    state = "pending";
  }
  if (state !== "pending") await deps.release(token);
  return { ...sent, followed: state };
}
