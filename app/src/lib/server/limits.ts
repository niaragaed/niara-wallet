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

/**
 * Per-IP limits of the routes with no owner signature (W7f task C). `standard` is what every request
 * gets, the limit these routes had before; `verified` is the ceiling for a request carrying a BotID
 * pass for its own IP (botid-pass.ts). One counter per route and IP: a verified request counts in the
 * same window as the standard ones, so the pass lifts the ceiling, it does not add a second budget.
 * A request without a pass is never refused for that alone.
 */
export const IP_TIERS = {
  /** New wallets per IP per day (the relayer pays their rent; see pre-mainnet D2). */
  createWallet: { standard: 5, verified: 20, windowSec: 86_400 },
  /** Faucet requests per IP per hour (each wallet and token is also capped once a day on-chain). */
  faucet: { standard: 5, verified: 20, windowSec: 3_600 },
  /** Solana Pay transaction requests per IP (wallet apps call it without the browser's cookie). */
  pay: { standard: 30, verified: 120, windowSec: 600 },
  /** Short links per IP. */
  short: { standard: 30, verified: 120, windowSec: 600 },
  /** /api/rpc chain reads per IP per minute. */
  rpcRead: { standard: 240, verified: 960, windowSec: 60 },
  /** External-wallet payments sent through /api/rpc per IP (the payer's own budget is separate). */
  rpcSend: { standard: 10, verified: 40, windowSec: 600 },
} as const;

export type IpTier = (typeof IP_TIERS)[keyof typeof IP_TIERS];

/** The per-IP limit for one request: the tier's verified ceiling with a pass, else the standard one. */
export function ipLimit(name: string, ip: string, tier: IpTier, verified: boolean) {
  return { name, key: ip, max: verified ? tier.verified : tier.standard, windowSec: tier.windowSec };
}
