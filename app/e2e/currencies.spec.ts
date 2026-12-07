// W4: charges in several currencies (local validator only), with the devnet allowlist's mints cloned
// by local-validator.sh. One owner wallet:
//   - Home lists a balance for each charge currency, USDT and USDC first; the faucet hands out the
//     test token picked, once per token per day (EURCV was removed on 2026-12-06: no row, no faucet);
//   - a classic-SPL USDC charge paid by an injected Wallet Standard wallet (signAndSendTransaction);
//   - a classic-SPL EURC charge paid through the sign-only path: the wallet only signs and the page
//     sends the bytes through /api/rpc (as Trezor and Ledger do);
//   - a Token-2022 USDT charge, still paid (sign-only path too: /api/rpc accepts both programs);
//   - a plain transfer of exactly a charge's amount, in its currency and carrying its reference, is
//     a deposit: the charge stays open (on-chain, /c/, the owner's list) and is then paid normally.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { expect, test, type Browser, type Page, type Request } from "@playwright/test";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { chargeCurrencies } from "../src/lib/currencies.ts";
import { TEST_WALLET_NAME, testWalletScript, withAuthenticator } from "./test-wallet.ts";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MINT = Object.fromEntries(chargeCurrencies("devnet").map((c) => [c.code, c.mint.toBase58()])) as Record<"USDT" | "USDC" | "EURC" | "BRS", string>;
const run = Date.now().toString(36).slice(-6);
const alias = `e2e-m-${run}`;

const node = (args: string[]) => execFileSync(process.execPath, ["--no-warnings", ...args], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
const json = <T = Record<string, unknown>>(args: string[]) => JSON.parse(node(args)) as T;
const balanceOf = (owner: string, mint: string) => json<{ amount: string | null; tokenProgram: string }>(["charge-pay.ts", "balance", owner, mint, RPC]);

/** A charge in `code`, created from Receive with the currency picker. */
async function createCharge(owner: Page, code: string, amount: string, message: string) {
  await owner.goto("/receive");
  const option = owner.getByTestId(`charge-currency-${code}`);
  if (!(await option.isVisible())) await owner.getByTestId("charge-currency-more").click();
  await option.click();
  await expect(option).toHaveAttribute("aria-pressed", "true");
  await expect(owner.getByTestId("charge-currency-hint")).toContainText(`pays in ${code} only`);
  await owner.getByTestId("charge-amount").fill(amount);
  await owner.getByTestId("charge-message").fill(message);
  await owner.getByTestId("charge-create").click();
  await expect(owner.getByTestId("charge-waiting")).toBeVisible();
  const request = await owner.getByTestId("charge-url").inputValue();
  const link = (await owner.getByTestId("charge-short-link-url").textContent())!.trim();
  const api = new URL(decodeURIComponent(request.slice("solana:".length)));
  expect(api.searchParams.get("spl-token")).toBe(MINT[code as keyof typeof MINT]);
  return { request, link, reference: link.split("/c/")[1]! };
}

/** A payer browser with an injected test wallet ("send" or "sign") for `kp`, and what reached the chain. */
async function payerBrowser(browser: Browser, kp: Keypair, mode: "send" | "sign") {
  const conn = new Connection(RPC, "confirmed");
  const ctx = await browser.newContext();
  const seen: string[] = [];
  if (mode === "send") {
    await ctx.exposeFunction("__e2eWalletSend", async (b64: string) => {
      const tx = Transaction.from(Buffer.from(b64, "base64"));
      seen.push(b64);
      tx.partialSign(kp);
      const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
      await conn.confirmTransaction(sig, "confirmed");
      return Array.from(tx.signatures[0]!.signature!);
    });
  } else {
    // Sign only: nothing is sent from Node; the page must send it (through /api/rpc).
    await ctx.exposeFunction("__e2eWalletSign", async (b64: string) => {
      const tx = Transaction.from(Buffer.from(b64, "base64"));
      seen.push(b64);
      tx.partialSign(kp);
      return Array.from(tx.serialize());
    });
  }
  await ctx.addInitScript(testWalletScript(Array.from(kp.publicKey.toBytes()), kp.publicKey.toBase58(), mode));
  const page = await ctx.newPage();
  // Every sendTransaction the page posts to /api/rpc, with its answer.
  const sends: { request: Request; status: number; body: string }[] = [];
  page.on("requestfinished", async (request) => {
    if (!request.url().endsWith("/api/rpc") || !(request.postData() ?? "").includes('"sendTransaction"')) return;
    const res = await request.response();
    sends.push({ request, status: res?.status() ?? 0, body: (await res?.text().catch(() => "")) ?? "" });
  });
  return { ctx, page, seen, sends };
}

/** Connect the injected wallet on the charge's page, check what it shows, and pay. */
async function payOnPage(page: Page, link: string, walletName: string, amountText: string, code: string) {
  expect((await page.goto(link))!.status()).toBe(200);
  await expect(page.getByTestId("charge-link-amount")).toHaveText(amountText);
  await expect(page.getByTestId("charge-link-currency")).toHaveAttribute("data-code", code);
  await expect(page.getByTestId("charge-link-currency")).toContainText(`Pay in ${code} only`);
  await page.locator(`[data-testid="charge-link-connect"][data-wallet="${walletName}"]`).click();
  await expect(page.getByTestId("charge-link-confirm-amount")).toHaveText(amountText);
  await page.getByTestId("charge-link-sign").click();
  await expect(page.getByTestId("charge-link-paid")).toBeVisible({ timeout: 60_000 });
}

/** The pay_charge transaction the wallet signed: ATA create + pay_charge, with this token program. */
function expectPayCharge(b64: string, payer: PublicKey, mint: string, tokenProgram: string) {
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  expect(tx.feePayer!.equals(payer)).toBe(true);
  expect(tx.instructions.map((i) => i.programId.toBase58()).slice(-2)).toEqual(["ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA"]);
  const [create, pay] = tx.instructions.slice(-2);
  expect(create!.keys[3]!.pubkey.toBase58()).toBe(mint);
  expect(create!.keys[5]!.pubkey.toBase58()).toBe(tokenProgram);
  expect(pay!.keys[3]!.pubkey.toBase58()).toBe(mint);
  expect(pay!.keys[7]!.pubkey.toBase58()).toBe(tokenProgram);
  return tx;
}

async function chargeRow(owner: Page, reference: string) {
  await owner.goto("/charges");
  if (await owner.getByTestId("charges-open").isVisible().catch(() => false)) await owner.getByTestId("charges-open").click();
  return owner.locator(`[data-testid="charge-row"][data-reference="${reference}"]`);
}

test("charges in several currencies: USDC by an injected wallet, EURC and USDT sign-only through /api/rpc, a plain transfer stays a deposit", async ({ browser }, testInfo) => {
  test.skip(!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC), "local validator only (payers get test tokens from the local mint authority)");
  test.setTimeout(25 * 60_000); // one owner wallet and four payments; this machine is slow under load
  const mintAuthority = `${process.env.HOME}/niara-logs/e2e-local/local-mint-authority.json`;
  expect(existsSync(mintAuthority), mintAuthority).toBe(true);
  // The local copies keep each mint's token program: the mock USDT is Token-2022, the test mints SPL Token.
  for (const [code, program] of [["USDT", TOKEN_2022], ["USDC", TOKEN], ["EURC", TOKEN], ["BRS", TOKEN]] as const) {
    expect(balanceOf(Keypair.generate().publicKey.toBase58(), MINT[code]).tokenProgram, code).toBe(program);
  }

  // The owner.
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await withAuthenticator(ownerCtx, owner);
  await owner.goto("/");
  await owner.getByTestId("start-create").click();
  await owner.getByTestId("create-wallet").click();
  await owner.getByTestId("alias-input").fill(alias);
  await owner.getByTestId("alias-register").click();
  await owner.getByTestId("go-home").click();
  const wallet = (await owner.getByTestId("wallet-address").textContent())!.trim();

  // 1. Home: a balance per charge currency, USDT and USDC first; the faucet per token.
  const rows = owner.getByTestId("token-balance");
  await expect(rows).toHaveCount(4);
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-code")))).toEqual(["USDT", "USDC", "EURC", "BRS"]);
  await expect(owner.getByTestId("usdc-balance")).toHaveText("US$ 0.00 USDC");
  await expect(owner.getByTestId("eurcv-balance")).toHaveCount(0);
  await expect(owner.getByTestId("faucet-currency").locator('option[value="EURCV"]')).toHaveCount(0);
  await expect(owner.getByTestId("brs-balance")).toHaveText("R$ 0.00 BRS");
  await owner.getByTestId("faucet-currency").selectOption("USDC");
  await owner.getByTestId("faucet").click();
  await expect(owner.getByText("100 test USDC received")).toBeVisible({ timeout: 60_000 });
  await expect(owner.getByTestId("usdc-balance")).toHaveText("US$ 100.00 USDC", { timeout: 30_000 });
  // Once per token per day: USDC again is refused; BRS is still given.
  await owner.getByTestId("faucet").click();
  await expect(owner.getByText(/already received test USDC today/)).toBeVisible({ timeout: 60_000 });
  await owner.getByTestId("faucet-currency").selectOption("BRS");
  await owner.getByTestId("faucet").click();
  await expect(owner.getByText("100 test BRS received")).toBeVisible({ timeout: 60_000 });
  await expect(owner.getByTestId("brs-balance")).toHaveText("R$ 100.00 BRS", { timeout: 30_000 });
  expect(balanceOf(wallet, MINT.BRS).amount).toBe("100000000");

  // 2. USDC (classic SPL) paid by an injected Wallet Standard wallet that signs and sends.
  const usdc = await createCharge(owner, "USDC", "1.5", "Tea");
  await expect(owner.getByText("US$ 1.50 USDC")).toBeVisible();
  expect(json<{ mint: string }>(["charge-pay.ts", "onchain", "-", usdc.request, RPC]).mint).toBe(MINT.USDC);
  const kpA = Keypair.generate();
  const fileA = testInfo.outputPath("payer-usdc.json");
  writeFileSync(fileA, JSON.stringify(Array.from(kpA.secretKey)));
  expect(json(["charge-pay.ts", "fund", fileA, mintAuthority, "10", RPC, "--mint", "USDC"]).tokenProgram).toBe(TOKEN);
  const a = await payerBrowser(browser, kpA, "send");
  await payOnPage(a.page, usdc.link, TEST_WALLET_NAME.send, "US$ 1.50 USDC", "USDC");
  expect(a.seen).toHaveLength(1);
  expect(a.sends).toHaveLength(0); // the wallet sent it, not the page
  expectPayCharge(a.seen[0]!, kpA.publicKey, MINT.USDC, TOKEN);
  expect(json(["charge-pay.ts", "onchain", "-", usdc.request, RPC]).open).toBe(false);
  expect(balanceOf(wallet, MINT.USDC).amount).toBe("101500000");
  expect(balanceOf(kpA.publicKey.toBase58(), MINT.USDC).amount).toBe("8500000");
  const usdcRow = await chargeRow(owner, usdc.reference);
  await expect(usdcRow).toHaveAttribute("data-code", "USDC");
  await expect(usdcRow.getByTestId("charge-status")).toHaveText("Paid", { timeout: 30_000 });
  await expect(usdcRow.getByTestId("charge-amount-text")).toHaveText("US$ 1.50 USDC");
  await a.ctx.close();

  // 3. EURC (classic SPL) through the sign-only path: the wallet signs, the page sends through /api/rpc.
  const eurc = await createCharge(owner, "EURC", "2.25", "");
  await expect(owner.getByText("€ 2.25 EURC")).toBeVisible();
  const kpB = Keypair.generate();
  const fileB = testInfo.outputPath("payer-eurc.json");
  writeFileSync(fileB, JSON.stringify(Array.from(kpB.secretKey)));
  expect(json(["charge-pay.ts", "fund", fileB, mintAuthority, "10", RPC, "--mint", "EURC"]).tokenProgram).toBe(TOKEN);
  const b = await payerBrowser(browser, kpB, "sign");
  await payOnPage(b.page, eurc.link, TEST_WALLET_NAME.sign, "€ 2.25 EURC", "EURC");
  expect(b.seen).toHaveLength(1);
  const signedEurc = expectPayCharge(b.seen[0]!, kpB.publicKey, MINT.EURC, TOKEN);
  await expect.poll(() => b.sends.length).toBe(1);
  expect(b.sends[0]!.status, b.sends[0]!.body).toBe(200);
  // The page sent the wallet's exact bytes: the transaction /api/rpc forwarded is the signed one.
  const forwarded = JSON.parse(b.sends[0]!.request.postData()!) as { params: [string, unknown] };
  const sentTx = Transaction.from(Buffer.from(forwarded.params[0], "base64"));
  expect(sentTx.serializeMessage().equals(signedEurc.serializeMessage())).toBe(true);
  // /api/rpc answered with the transaction's signature, and that transaction succeeded on chain.
  const rpcSig = (JSON.parse(b.sends[0]!.body) as { result: string }).result;
  const landed = await new Connection(RPC, "confirmed").getTransaction(rpcSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  expect(landed, `transaction ${rpcSig} on chain`).not.toBeNull();
  expect(landed!.meta!.err).toBeNull();
  expect(landed!.transaction.signatures[0]).toBe(rpcSig);
  expect(sentTx.signatures[0]!.publicKey.equals(kpB.publicKey)).toBe(true);
  expect(json(["charge-pay.ts", "onchain", "-", eurc.request, RPC]).open).toBe(false);
  expect(balanceOf(wallet, MINT.EURC).amount).toBe("2250000");
  const eurcRow = await chargeRow(owner, eurc.reference);
  await expect(eurcRow).toHaveAttribute("data-code", "EURC");
  await expect(eurcRow.getByTestId("charge-status")).toHaveText("Paid", { timeout: 30_000 });
  await b.ctx.close();

  // 4. Token-2022 USDT, still paid (sign-only too: /api/rpc takes either token program).
  const usdt = await createCharge(owner, "USDT", "3", "");
  const kpC = Keypair.generate();
  const fileC = testInfo.outputPath("payer-usdt.json");
  writeFileSync(fileC, JSON.stringify(Array.from(kpC.secretKey)));
  expect(json(["charge-pay.ts", "fund", fileC, mintAuthority, "10", RPC]).tokenProgram).toBe(TOKEN_2022);
  const c = await payerBrowser(browser, kpC, "sign");
  await payOnPage(c.page, usdt.link, TEST_WALLET_NAME.sign, "US$ 3.00 USDT", "USDT");
  expectPayCharge(c.seen[0]!, kpC.publicKey, MINT.USDT, TOKEN_2022);
  await expect.poll(() => c.sends.length).toBe(1);
  expect(c.sends[0]!.status, c.sends[0]!.body).toBe(200);
  expect(json(["charge-pay.ts", "onchain", "-", usdt.request, RPC]).open).toBe(false);
  expect(balanceOf(wallet, MINT.USDT).amount).toBe("3000000");
  await c.ctx.close();

  // 5. A plain transfer of exactly the charge's amount, in its currency, with its reference: a
  //    deposit. The charge stays open everywhere, and is then paid the only way there is.
  const open = await createCharge(owner, "USDC", "4", "Deposit test");
  const kpD = Keypair.generate();
  const fileD = testInfo.outputPath("payer-deposit.json");
  writeFileSync(fileD, JSON.stringify(Array.from(kpD.secretKey)));
  json(["charge-pay.ts", "fund", fileD, mintAuthority, "10", RPC, "--mint", "USDC"]);
  expect(json(["charge-pay.ts", "transfer", fileD, open.request, RPC]).ok).toBe(true);
  expect(balanceOf(wallet, MINT.USDC).amount).toBe("105500000"); // the deposit arrived
  expect(json(["charge-pay.ts", "onchain", "-", open.request, RPC]).open).toBe(true); // the charge did not close
  await expect(owner.getByTestId("charge-waiting")).toBeVisible(); // Receive still waits
  await expect(owner.getByTestId("charge-paid")).toHaveCount(0);
  const openRow = await chargeRow(owner, open.reference);
  await expect(openRow.getByTestId("charge-status")).toHaveText("Open");
  // The page is still payable, in Portuguese once the niara_lang cookie says so (a Portuguese
  // browser alone gets English on a first visit).
  const ptCtx = await browser.newContext({ locale: "pt-BR" });
  await ptCtx.addCookies([{ name: "niara_lang", value: "pt", url: "http://localhost:3000", secure: true, sameSite: "Lax" }]);
  const pt = await ptCtx.newPage();
  expect((await pt.goto(open.link))!.status()).toBe(200);
  await expect(pt.getByTestId("charge-link-amount")).toHaveText("US$ 4,00 USDC");
  await expect(pt.getByTestId("charge-link-currency")).toContainText("USDC (teste). Pague só em USDC");
  await expect(pt.getByTestId("charge-link-pay-other")).toBeVisible();
  await ptCtx.close();
  // Paid the real way (pay_charge through /api/pay): now it closes.
  expect(json(["charge-pay.ts", "request", fileD, open.request, RPC]).ok).toBe(true);
  expect(json(["charge-pay.ts", "onchain", "-", open.request, RPC]).open).toBe(false);
  await expect(openRow.getByTestId("charge-status")).toHaveText("Paid", { timeout: 60_000 });

  // 6. Home: the received amounts, per currency.
  await owner.goto("/");
  await expect(owner.getByTestId("usdc-balance")).toHaveText("US$ 109.50 USDC", { timeout: 30_000 });
  await expect(owner.getByTestId("eurc-balance")).toHaveText("€ 2.25 EURC");
  await expect(owner.getByTestId("usdt-balance")).toHaveText("US$ 3.00 USDT");

  await ownerCtx.close();
});
