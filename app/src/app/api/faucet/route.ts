// POST /api/faucet { wallet }: sends 100 test USDT (the Exchange's mock USDT on
// devnet, no real value) to a Niara wallet, at most once per wallet per UTC day.
// The faucet key only holds a balance; it is never a mint authority.
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { NotAMintError, defaultCurrency, readMintMeta } from "@/lib/currencies";
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount, transferCheckedIx } from "@/lib/spl";
import type { RelayResponse } from "@/lib/wire";
import { RelayRejected } from "@/lib/server/relay-policy";
import { clientIp, ensureDevnet, isNiaraWallet, secretKeypair, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { freeMarker, markerInstruction } from "@/lib/server/markers";
import { simulateAndSend } from "@/lib/server/send";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whole units sent per request; base units use the decimals read from the mint. */
const FAUCET_AMOUNT = 100;
const USDT_MINT = defaultCurrency().mint;
/** Fee + one token account's rent. */
const MAX_SPEND_LAMPORTS = 5_000_000;

const inflight = new Set<string>();

function fail(code: string, error: string, status: number) {
  return NextResponse.json({ ok: false, code, error } satisfies RelayResponse, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  const faucet = secretKeypair("FAUCET_SECRET_KEY");
  return NextResponse.json(
    { faucet: faucet?.publicKey.toBase58() ?? null, amount: FAUCET_AMOUNT, mint: USDT_MINT.toBase58() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return fail("store-missing", STORE_MISSING_MESSAGE, 503);
  const faucet = secretKeypair("FAUCET_SECRET_KEY");
  if (!faucet) return fail("not-configured", "The faucet is not configured on this server", 503);

  const ip = clientIp(request.headers);
  if (await hit([{ name: "faucet:ip", key: ip, max: 5, windowSec: 3600 }])) {
    return fail("rate-limited", "Too many faucet requests from this address; try again later", 429);
  }

  let wallet: PublicKey;
  try {
    const body = (await request.json()) as { wallet?: unknown };
    if (typeof body.wallet !== "string") throw new Error();
    wallet = new PublicKey(body.wallet);
  } catch {
    return fail("bad-request", "Body must be JSON: { wallet: <address> }", 400);
  }

  const key = wallet.toBase58();
  if (inflight.has(key)) return fail("busy", "A faucet request for this wallet is in progress", 409);
  inflight.add(key);
  try {
    await ensureDevnet();
    const connection = serverConnection();
    if (!(await isNiaraWallet(wallet))) return fail("not-a-wallet", "The faucet only funds Niara wallets", 400);

    const marker = await freeMarker(connection, "faucet", wallet, 1);
    if (!marker) return fail("daily-cap", "This wallet already received test USDT today; come back tomorrow (UTC)", 429);

    let meta;
    try {
      meta = await readMintMeta(connection, USDT_MINT);
    } catch (e) {
      if (e instanceof NotAMintError) return fail("bad-mint", "Test USDT mint not found on devnet", 502);
      throw e;
    }
    const { tokenProgram, decimals } = meta;
    const AMOUNT = BigInt(FAUCET_AMOUNT) * 10n ** BigInt(decimals);
    const source = associatedTokenAddress(faucet.publicKey, USDT_MINT, tokenProgram);
    const sourceInfo = await connection.getAccountInfo(source);
    if (!sourceInfo || decodeTokenAccount(sourceInfo.data).amount < AMOUNT) {
      return fail("faucet-empty", "The faucet is out of test USDT; please try again later", 503);
    }

    const sent = await simulateAndSend(
      faucet,
      [
        createAtaIdempotentIx({ payer: faucet.publicKey, owner: wallet, mint: USDT_MINT, tokenProgram }),
        transferCheckedIx({
          source,
          mint: USDT_MINT,
          destination: associatedTokenAddress(wallet, USDT_MINT, tokenProgram),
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
