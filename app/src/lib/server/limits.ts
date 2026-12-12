// Rate limits (W7e task B). Mobile carriers put many users behind one public IP (CGNAT), so a
// per-IP limit tight enough to matter for one user locks out everyone else on that address. Writes
// signed by a wallet's owner are therefore limited PER WALLET, counted only once the owner's
// signature has been checked (so nobody can use up another wallet's budget by naming it), and the
// per-IP limits are only a high ceiling against one source flooding the server.
//
// Which IP: env.ts clientIp (on Vercel only x-forwarded-for, which Vercel overwrites).
import "server-only";
import { hit } from "./rate-limit.ts";

const TEN_MIN = 600;

/**
 * Per wallet, after the owner's signature verified: contacts vault writes, enrollments, "Delete all",
 * the plaintext clean-up, agent names, the charges list session, listing and hiding charges. 60 per
 * 10 minutes covers a full contacts sync of four devices (each write needs one nonce and one write;
 * nonces are not counted) with room to spare, and still stops a script holding a session key from
 * writing without end.
 */
export const OWNER_WRITES_PER_WALLET = { max: 60, windowSec: TEN_MIN };

/** Owner actions (execute) relayed per wallet, counted once the simulation passed (the passkey signature checked). */
export const RELAY_PER_WALLET = { max: 20, windowSec: TEN_MIN };
/** A charges session's create_charge / revoke_charge per wallet, counted once the simulation passed. */
export const RELAY_CHARGE_PER_WALLET = { max: 30, windowSec: TEN_MIN };

/**
 * Per-IP ceilings: about one request a second sustained from one address. Far above what one person
 * does (so a carrier address shared by dozens of active users still works), low enough that one
 * source cannot make the server do unbounded store and RPC work.
 */
export const IP_CEILING = {
  /** /api/charges/* writes (nonces included), before any parsing. */
  chargesWrite: { max: 600, windowSec: TEN_MIN },
  /** /api/charges/* reads. */
  chargesRead: { max: 1200, windowSec: TEN_MIN },
  /** Every /api/relay request, before any parsing or chain lookup. */
  relayAny: { max: 600, windowSec: TEN_MIN },
  /** Relayed owner actions and charges-session instructions. */
  relay: { max: 300, windowSec: TEN_MIN },
};

/** Thrown when a wallet used up its owner-write budget; answered 429. */
export class WalletRateLimited extends Error {
  constructor() {
    super("Too many requests for this wallet; wait a few minutes");
  }
}

/** Counts one verified owner write of `wallet`; throws WalletRateLimited past the budget. */
export async function countOwnerWrite(wallet: string): Promise<void> {
  if (await hit([{ name: "owner-write:wallet", key: wallet, ...OWNER_WRITES_PER_WALLET }])) throw new WalletRateLimited();
}
