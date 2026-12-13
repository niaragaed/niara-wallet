// POST /api/faucet { wallet, currency? }: sends 100 units of one devnet test token of the charge
// allowlist (currencies.ts; default USDT, the Exchange's mock USDT; the others are the "Niara test"
// mints) to a Niara wallet. No real value. At most once per wallet per token per UTC day, and the
// per-IP limit is shared by every token. The faucet key only holds balances: it is never a mint
// authority (the test mints' authority is the devnet deployer, which funds the faucet off-server).
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { NotAMintError, chargeCurrencies, currencyOfCode, defaultCurrency, readMintMeta, type Currency } from "@/lib/currencies";
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount, transferCheckedIx } from "@/lib/spl";
import type { RelayResponse } from "@/lib/wire";
import { RelayRejected } from "@/lib/server/relay-policy";
import { clientIp, ensureDevnet, isNiaraWallet, secretKeypair, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { IP_TIERS, ipLimit } from "@/lib/server/limits";
import { verifiedRequest } from "@/lib/server/botid-pass";
import { freeMarker, markerInstruction, type MarkerPurpose } from "@/lib/server/markers";
import { simulateAndSend } from "@/lib/server/send";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whole units sent per request; base units use the decimals read from the mint. */
const FAUCET_AMOUNT = 100;
/** Fee + one token account's rent. */
const MAX_SPEND_LAMPORTS = 5_000_000;

const inflight = new Set<string>();

/**
 * One daily marker per token. USDT keeps the purpose "faucet" it had before W4, so a wallet that
 * already took test USDT today stays capped across the change.
 */
function faucetPurpose(c: Currency): MarkerPurpose {
  return c.code === "USDT" ? "faucet" : `faucet:${c.code}`;
}

function fail(code: string, error: string, status: number) {
  return NextResponse.json({ ok: false, code, error } satisfies RelayResponse, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  const faucet = secretKeypair("FAUCET_SECRET_KEY");
  return NextResponse.json(
    {
      faucet: faucet?.publicKey.toBase58() ?? null,
      amount: FAUCET_AMOUNT,
      currencies: chargeCurrencies().map((c) => ({ code: c.code, mint: c.mint.toBase58() })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const faucet = secretKeypair("FAUCET_SECRET_KEY");
  if (!faucet) return fail("not-configured", "The faucet is not configured on this server", 503);

  const ip = clientIp(request.headers);
  // A BotID pass (botid-pass.ts) lifts the per-IP ceiling; without one the standard limit applies.
  if (await hit([ipLimit("faucet:ip", ip, IP_TIERS.faucet, verifiedRequest(request))])) {
    return fail("rate-limited", "Too many faucet requests from this address; try again later", 429);
  }

  let wallet: PublicKey;
  let currency: Currency;
  try {
    const body = (await request.json()) as { wallet?: unknown; currency?: unknown };
    if (typeof body.wallet !== "string") throw new Error();
    wallet = new PublicKey(body.wallet);
    if (body.currency !== undefined && typeof body.currency !== "string") throw new Error();
    const c = body.currency === undefined ? defaultCurrency() : currencyOfCode(body.currency);
    if (!c) return fail("bad-currency", "currency must be one of the charge currencies' codes", 400);
    currency = c;
  } catch {
    return fail("bad-request", "Body must be JSON: { wallet: <address>, currency?: <code> }", 400);
  }
  const mint = currency.mint;
  const name = `test ${currency.code}`;

  const key = `${wallet.toBase58()}:${currency.code}`;
  if (inflight.has(key)) return fail("busy", "A faucet request for this wallet is in progress", 409);
  inflight.add(key);
  try {
    await ensureDevnet();
    const connection = serverConnection();
    if (!(await isNiaraWallet(wallet))) return fail("not-a-wallet", "The faucet only funds Niara wallets", 400);

    const marker = await freeMarker(connection, faucetPurpose(currency), wallet, 1);
    if (!marker) return fail("daily-cap", `This wallet already received ${name} today; come back tomorrow (UTC)`, 429);

    let meta;
    try {
      meta = await readMintMeta(connection, mint);
    } catch (e) {
      if (e instanceof NotAMintError) return fail("bad-mint", `The ${name} mint was not found on devnet`, 502);
      throw e;
    }
    const { tokenProgram, decimals } = meta;
    const AMOUNT = BigInt(FAUCET_AMOUNT) * 10n ** BigInt(decimals);
    const source = associatedTokenAddress(faucet.publicKey, mint, tokenProgram);
    const sourceInfo = await connection.getAccountInfo(source);
    if (!sourceInfo || decodeTokenAccount(sourceInfo.data).amount < AMOUNT) {
      return fail("faucet-empty", `The faucet is out of ${name}; please try again later`, 503);
    }

    const sent = await simulateAndSend(
      faucet,
      [
        createAtaIdempotentIx({ payer: faucet.publicKey, owner: wallet, mint, tokenProgram }),
        transferCheckedIx({
          source,
          mint,
          destination: associatedTokenAddress(wallet, mint, tokenProgram),
          owner: faucet.publicKey,
          amount: AMOUNT,
          decimals,
          tokenProgram,
        }),
        markerInstruction(faucet.publicKey, marker),
      ],
      MAX_SPEND_LAMPORTS,
    );
    return NextResponse.json({ ok: true, ...sent } satisfies RelayResponse, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NotDevnetError) return fail("not-devnet", NOT_DEVNET_MESSAGE, 503);
    if (e instanceof RelayRejected) return fail(e.code, e.message, e.status);
    console.error("faucet error", e);
    return fail("internal", "The faucet could not process this request", 502);
  } finally {
    inflight.delete(key);
  }
}
