// End to end on a local validator: the real MCP server over stdio (as Claude Desktop would run it), a real
// agent key it generated, and the real niara_wallet program with an owner passkey that sets the limits.
//
//   npm run test:integration        (starts the validator; see integration/run-local.sh)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { decodeProposal } from "../../../app/src/lib/approval.ts";
import { currencyOfCode, defaultCurrency } from "../../../app/src/lib/currencies.ts";
import { TOKEN_PROGRAM_ID } from "../../../app/src/lib/config.ts";
import { associatedTokenAddress, createAtaIdempotentIx, mintToIx } from "../../../app/src/lib/spl.ts";
const USDT_MINT = defaultCurrency().mint;
import { isOwnPayLink, parsePayQuery, payParams, transactionRequestLink } from "../../../app/src/lib/pay-request.ts";
import { parseSolanaPayUrl } from "../../../app/src/lib/solana-pay.ts";
import { fullPath, isShortLink, newShortId, parseFullLink, shortLinkTtl, type ShortTarget } from "../../../app/src/lib/short-link.ts";
import {
  RPC,
  USDT,
  addAgent,
  airdrop,
  ata,
  createWallet,
  loadKeypair,
  mintUsdt,
  ownerExecute,
  payWithReference,
  send,
  SoftPasskey,
  policyOf,
  revokeAgent,
  usdtBalance,
  type TestWallet,
} from "./helpers.ts";
import { terminalQr } from "../../src/qr.ts";
import { publicView, validateLabel, type ChargeIndex } from "../../../app/src/lib/charges.ts";
import { chargeState, labelHash, labelMatches, readCharge } from "../../../app/src/lib/charge-chain.ts";
import { buildPayTransaction } from "../../../app/src/lib/server/pay-transaction.ts";
import { PayRequestError } from "../../../app/src/lib/pay-request.ts";
import { encodeTransactionRequest } from "../../../app/src/lib/pay-request.ts";
import { Transaction } from "@solana/web3.js";

/** The `a` request of an /approve#a=... link. */
const fragmentParam = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get("a")!;

/**
 * A stand-in for the app's short-link routes (POST /api/short, GET /a/<id>), built on the same library
 * the app uses. `shortDown` makes /api/short fail, as an unreachable app would.
 * And for the charge list routes (POST /api/charges, GET /api/charges/<reference>): a charge is listed
 * only when it is open on-chain with exactly that label (the app's own rule, lib/charge-chain.ts),
 * read from the local validator. `chargesDown` makes them fail.
 */
const shortLinks = new Map<string, ShortTarget>();
let shortDown = false;
let chargesDown = false;
const chargeList = new Map<string, ChargeIndex>();
async function chargeRoute(method: string, pathname: string, body: Record<string, any>): Promise<[number, unknown]> {
  if (chargesDown) return [503, { ok: false, error: "The charges service could not answer; try again" }];
  if (method === "POST" && pathname === "/api/charges") {
    const w = new PublicKey(body.wallet);
    const ref = new PublicKey(body.reference);
    const { label, message } = validateLabel(body);
    const open = await readCharge(c, w, ref);
    if (!open) return [409, { ok: false, code: "not-on-chain", error: "This charge is not open on-chain" }];
    if (!(await labelMatches(open.labelHash, label, message))) return [409, { ok: false, code: "label-mismatch", error: "label mismatch" }];
    const entry: ChargeIndex = { v: 3, reference: ref.toBase58(), wallet: w.toBase58(), label, message, listedAt: Math.floor(Date.now() / 1000), deletedAt: null };
    chargeList.set(entry.reference, entry);
    return [200, { ok: true, charge: entry }];
  }
  const r = method === "GET" && pathname.startsWith("/api/charges/") ? chargeList.get(pathname.slice("/api/charges/".length)) : undefined;
  return r ? [200, { ok: true, charge: publicView(r), state: null }] : [404, { ok: false, code: "not-found", error: "No such charge" }];
}
const app: Server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (d: Buffer) => chunks.push(d));
  req.on("end", () => {
    const url = new URL(req.url ?? "/", APP);
    if (url.pathname.startsWith("/api/charges")) {
      const raw = Buffer.concat(chunks).toString();
      return void chargeRoute(req.method ?? "GET", url.pathname, raw ? JSON.parse(raw) : {}).then(
        ([status, out]) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out)),
        (e) => res.writeHead(500).end(String(e)),
      );
    }
    if (req.method === "POST" && url.pathname === "/api/short") {
      if (shortDown) return void res.writeHead(503).end();
      try {
        const t = parseFullLink((JSON.parse(Buffer.concat(chunks).toString()) as { link: string }).link);
        const ttl = shortLinkTtl(t, Math.floor(Date.now() / 1000));
        const id = newShortId();
        shortLinks.set(id, t);
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ ok: true, url: `${APP}/a/${id}`, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() }));
      } catch (e) {
        return void res.writeHead(400).end(String(e));
      }
    }
    const t = req.method === "GET" && url.pathname.startsWith("/a/") ? shortLinks.get(url.pathname.slice(3)) : undefined;
    if (t) return void res.writeHead(302, { location: `${APP}${fullPath(t)}` }).end();
    res.writeHead(404).end();
  });
});
await new Promise<void>((resolve) => app.listen(0, resolve)); // all interfaces: "localhost" may resolve to ::1
const APP = `http://localhost:${(app.address() as AddressInfo).port}`;

/** Where a short link redirects. */
async function follow(short: string): Promise<string> {
  const res = await fetch(short, { redirect: "manual" });
  assert.equal(res.status, 302);
  return res.headers.get("location")!;
}

const CLI = path.resolve(import.meta.dirname, "../../src/cli.ts");
const authorityPath = process.env.NIARA_TEST_MINT_AUTHORITY;
if (!authorityPath) throw new Error("set NIARA_TEST_MINT_AUTHORITY (run through `npm run test:integration`)");

const c = new Connection(RPC, "confirmed");
const home = mkdtempSync(path.join(tmpdir(), "niara-agent-it-"));
const env = {
  ...(process.env as Record<string, string>),
  NIARA_AGENT_HOME: home,
  NIARA_RPC_URL: RPC,
  NIARA_ALLOW_LOCAL_VALIDATOR: "1",
  NIARA_APP_URL: APP,
};
delete (env as Record<string, string | undefined>).NIARA_WALLET; // found on-chain from the agent key

const payer = Keypair.generate();
const outsider = Keypair.generate(); // an ordinary wallet that receives payments and pays charges
let wallet: TestWallet;
let agent: PublicKey;
let client: Client;

type Result = { isError?: boolean; text: string; data: Record<string, any> };
async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const res = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text?: string }[];
    structuredContent?: Record<string, any>;
  };
  const text = res.content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  return { isError: res.isError, text, data: res.structuredContent ?? {} };
}

before(async () => {
  const authority = loadKeypair(authorityPath);
  await airdrop(c, payer.publicKey, 20);
  await airdrop(c, outsider.publicKey, 2);

  // The agent key is created by the server's own CLI, exactly as an owner would do it.
  agent = new PublicKey(execFileSync("node", [CLI, "pubkey"], { env, stdio: ["ignore", "pipe", "ignore"] }).toString().trim());
  await airdrop(c, agent, 1);

  wallet = await createWallet(c, payer);
  await airdrop(c, wallet.address, 1);
  await mintUsdt(c, payer, authority, wallet.address, USDT(1000));
  await mintUsdt(c, payer, authority, outsider.publicKey, USDT(100));
  await addAgent(c, payer, wallet, agent, {
    mints: [{ mint: USDT_MINT, maxPerPayment: USDT(10), dailyCap: USDT(25) }],
    recipients: [],
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86_400),
  });

  client = new Client({ name: "niara-it", version: "0" });
  await client.connect(new StdioClientTransport({ command: "node", args: [CLI], env, stderr: "ignore" }));
});

after(async () => {
  await client?.close();
  app.close();
  rmSync(home, { recursive: true, force: true });
});

test("the agent key is in a 0600 file and `pubkey` shows only the public key", () => {
  const file = path.join(home, "key.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const out = execFileSync("node", [CLI, "pubkey"], { env, stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(out.toString().trim(), agent.toBase58());
});

test("the server lists the five tools", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["check_payment", "create_charge", "pay", "recent_activity", "wallet_status"]);
});

test("wallet_status shows the policy, balances and the wallet found from the agent key", async () => {
  const r = await call("wallet_status");
  assert.ok(!r.isError, r.text);
  assert.equal(r.data.wallet, wallet.address.toBase58());
  assert.equal(r.data.policy.registered, true);
  assert.equal(r.data.policy.revoked, false);
  const usdt = r.data.policy.mints[0];
  assert.deepEqual([usdt.maxPerPayment, usdt.dailyCap, usdt.spentToday, usdt.leftToday], ["10", "25", "0", "25"]);
  assert.ok(r.data.balances.some((b: any) => b.asset === "USDT" && b.amount === "1,000"));
  // No allowlist: any recipient.
  assert.deepEqual(r.data.policy.recipients, []);
  assert.equal(r.data.policy.anyRecipient, true);
  assert.match(r.text, /Allowed recipients: any recipient/);
});

test("within limits: pays, and the money moves", async () => {
  const before = { wallet: await usdtBalance(c, wallet.address), outsider: await usdtBalance(c, outsider.publicKey) };
  const r = await call("pay", { target: outsider.publicKey.toBase58(), amount: "4", note: "test" });
  assert.ok(!r.isError, r.text);
  assert.equal(r.data.status, "sent");
  assert.match(r.data.explorer, /^https:\/\/explorer\.solana\.com\/tx\//);
  assert.equal(await usdtBalance(c, wallet.address), before.wallet - USDT(4));
  assert.equal(await usdtBalance(c, outsider.publicKey), before.outsider + USDT(4));
  const policy = await policyOf(c, wallet.address, agent);
  assert.equal(policy!.mints[0]!.spentToday, USDT(4));
});

test("within limits, with a Solana Pay link: the reference is on the transaction", async () => {
  const reference = Keypair.generate().publicKey;
  const url = `solana:${outsider.publicKey.toBase58()}?amount=1.5&spl-token=${USDT_MINT.toBase58()}&reference=${reference.toBase58()}`;
  const r = await call("pay", { target: url, amount: "1.5" });
  assert.ok(!r.isError, r.text);
  assert.equal(r.data.status, "sent");
  assert.equal(r.data.reference, reference.toBase58());
  const seen = await c.getSignaturesForAddress(reference);
  assert.deepEqual(seen.map((s) => s.signature), [r.data.signature]);
});

test("a link whose amount disagrees with the argument is refused before anything is sent", async () => {
  const before = await usdtBalance(c, wallet.address);
  const url = `solana:${outsider.publicKey.toBase58()}?amount=2&spl-token=${USDT_MINT.toBase58()}`;
  const r = await call("pay", { target: url, amount: "9" });
  assert.equal(r.isError, true);
  assert.match(r.text, /link asks for 2/);
  assert.equal(await usdtBalance(c, wallet.address), before);
});

test("over the per-payment limit: no transfer, an approval link instead", async () => {
  const before = { wallet: await usdtBalance(c, wallet.address), outsider: await usdtBalance(c, outsider.publicKey) };
  const spentBefore = (await policyOf(c, wallet.address, agent))!.mints[0]!.spentToday;
  const r = await call("pay", { target: outsider.publicKey.toBase58(), amount: "11", note: "invoice 42" });
  assert.ok(!r.isError, r.text);
  assert.equal(r.data.status, "approval_required");
  assert.deepEqual(r.data.reasons, ["over-per-payment"]);
  assert.match(r.text, /NOT SENT/);
  assert.match(r.text, /Do not split/);

  // Nothing moved, and the policy counter did not change.
  assert.equal(await usdtBalance(c, wallet.address), before.wallet);
  assert.equal(await usdtBalance(c, outsider.publicKey), before.outsider);
  assert.equal((await policyOf(c, wallet.address, agent))!.mints[0]!.spentToday, spentBefore);

  // A short link that opens the full one: the agent's signed request for exactly this payment.
  assert.ok(isShortLink(r.data.approvalLink, APP), r.data.approvalLink);
  assert.ok(r.text.includes(r.data.approvalLink) && r.text.includes(r.data.fullApprovalLink));
  assert.ok(r.data.shortLinkExpiresAt);
  assert.equal(await follow(r.data.approvalLink), r.data.fullApprovalLink);
  // The short link as a text QR the owner can scan from the screen.
  assert.ok(r.text.includes(await terminalQr(r.data.approvalLink)));
  const link = new URL(r.data.fullApprovalLink);
  assert.equal(link.origin + link.pathname, `${APP}/approve`);
  assert.equal(link.search, "", "the request travels in the fragment only");
  const proposal = decodeProposal(fragmentParam(link.href), Math.floor(Date.now() / 1000));
  assert.ok(proposal.wallet.equals(wallet.address) && proposal.agent.equals(agent));
  assert.equal(proposal.note, "invoice 42");
  assert.ok(proposal.action.kind === "transferToken");
  assert.ok(proposal.action.mint.equals(USDT_MINT) && proposal.action.recipient.equals(outsider.publicKey));
  assert.equal(proposal.action.amount, USDT(11));

  // The owner approves it with the passkey (what the app does on /approve): now the money moves.
  await ownerExecute(c, payer, wallet, proposal.action, {
    source: ata(wallet.address),
    destination: ata(outsider.publicKey),
    tokenProgram: new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
  });
  assert.equal(await usdtBalance(c, wallet.address), before.wallet - USDT(11));
  assert.equal(await usdtBalance(c, outsider.publicKey), before.outsider + USDT(11));
});

test("over the daily cap: an approval link, and never a split into smaller payments", async () => {
  // Spent today so far: 4 + 1.5 = 5.5 of 25. A 10 payment fits; the next two do not both fit.
  assert.equal((await call("pay", { target: outsider.publicKey.toBase58(), amount: "10" })).data.status, "sent");
  assert.equal((await call("pay", { target: outsider.publicKey.toBase58(), amount: "9" })).data.status, "sent");
  const before = await usdtBalance(c, wallet.address);
  const r = await call("pay", { target: outsider.publicKey.toBase58(), amount: "5" });
  assert.equal(r.data.status, "approval_required");
  assert.deepEqual(r.data.reasons, ["over-daily-cap"]);
  assert.equal(await usdtBalance(c, wallet.address), before);
});

test("SOL always needs the owner: an approval link for a SOL transfer", async () => {
  const before = BigInt(await c.getBalance(wallet.address));
  const r = await call("pay", { target: outsider.publicKey.toBase58(), amount: "0.1", mint: "SOL" });
  assert.equal(r.data.status, "approval_required");
  const proposal = decodeProposal(fragmentParam(r.data.fullApprovalLink), Math.floor(Date.now() / 1000));
  assert.ok(proposal.action.kind === "transferSol" && proposal.action.lamports === 100_000_000n);
  // Every proposal is traceable: a reference (an account of the execute transaction) is always set.
  assert.ok(proposal.action.reference, "the proposal carries a reference");
  assert.equal(r.data.reference, proposal.action.reference.toBase58());
  assert.equal(BigInt(await c.getBalance(wallet.address)), before);
});

test("when the app cannot make a short link, the full approval link is used", async () => {
  shortDown = true;
  try {
    const r = await call("pay", { target: outsider.publicKey.toBase58(), amount: "0.2", mint: "SOL" });
    assert.equal(r.data.status, "approval_required");
    assert.equal(r.data.approvalLink, r.data.fullApprovalLink);
    assert.ok(r.data.approvalLink.startsWith(`${APP}/approve#a=`));
    assert.equal(r.data.shortLinkExpiresAt, null);
    assert.ok(r.text.includes(await terminalQr(r.data.fullApprovalLink)));
    assert.ok(new URL(r.data.whatsappLink).searchParams.get("text")!.includes(r.data.fullApprovalLink));
  } finally {
    shortDown = false;
  }
});

/** The payer's wallet (Phantom) asks the app for the transaction, signs and sends it. */
async function payByRequest(url: string, from: Keypair): Promise<string> {
  const params = parsePayQuery(transactionRequestLink(url)!.searchParams);
  const built = await buildPayTransaction(c, params, from.publicKey);
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  tx.partialSign(from);
  const sig = await c.sendRawTransaction(tx.serialize());
  await c.confirmTransaction(sig, "confirmed");
  return sig;
}

test("create_charge creates the charge on-chain with the agent's key and returns only the transaction request; it is paid once", async () => {
  const res = (await client.callTool({ name: "create_charge", arguments: { amount: "12.5", note: "coffee" } })) as {
    content: { type: string; data?: string; mimeType?: string; text?: string }[];
    structuredContent: Record<string, any>;
  };
  const d = res.structuredContent;
  // The only link: solana:<url-encoded <app>/api/pay?...>, as the app's Charge screen builds it.
  assert.equal(d.kind, "transaction-request");
  assert.equal(d.transferUrl, undefined, "no transfer link for a charge");
  assert.ok(d.url.startsWith(`solana:${encodeURIComponent(`${APP}/api/pay?`)}`), d.url);
  const link = transactionRequestLink(d.url)!;
  assert.ok(isOwnPayLink(link, [APP]));
  const pay = payParams(parsePayQuery(link.searchParams), 6);
  assert.ok(pay.recipient.equals(wallet.address));
  assert.equal(pay.amount, USDT(12.5));
  assert.equal(pay.reference.toBase58(), d.reference);
  assert.equal(pay.message, "coffee");
  assert.equal(pay.label, "Niara Wallet");
  // The Pay screen's parser reads the same link.
  const viaApp = parseSolanaPayUrl(d.url, [APP]);
  assert.ok(viaApp.recipient.equals(wallet.address) && viaApp.references[0]!.toBase58() === d.reference && viaApp.amount === "12.5");
  // The same link as a text QR, scannable from a terminal.
  const qr = await terminalQr(d.url);
  assert.ok(res.content.some((p) => p.type === "text" && p.text!.includes(qr)));
  assert.ok(!JSON.stringify(d).includes(qr), "the text QR is not in the structured data");
  assert.doesNotMatch(res.content.find((p) => p.type === "text")!.text!, /Transfer link/);
  assert.match(d.qrPngDataUrl, /^data:image\/png;base64,/);
  const image = res.content.find((p) => p.type === "image")!;
  assert.equal(image.mimeType, "image/png");

  // On-chain: created by the agent, which paid the rent; listed with its label.
  const onChain = (await readCharge(c, wallet.address, new PublicKey(d.reference)))!;
  assert.equal(onChain.amount, USDT(12.5));
  assert.equal(onChain.creatorKind, 1);
  assert.ok(onChain.creator.equals(agent) && onChain.rentPayer.equals(agent));
  assert.ok(await labelMatches(onChain.labelHash, "Niara Wallet", "coffee"));
  assert.equal(d.listed, true);
  assert.equal(d.chargeLink, `${APP}/c/${d.reference}`);
  assert.equal(chargeList.get(d.reference)?.message, "coffee");

  const unpaid = await call("check_payment", { reference: d.reference });
  assert.equal(unpaid.data.found, false);
  assert.equal(unpaid.data.state, "open");

  const agentBefore = await c.getBalance(agent);
  const sig = await payByRequest(d.url, outsider);
  const paid = await call("check_payment", { reference: d.reference });
  assert.equal(paid.data.found, true, paid.text);
  assert.equal(paid.data.state, "paid");
  assert.equal(paid.data.amount, "12.5");
  assert.equal(paid.data.asset, "USDT");
  assert.equal(paid.data.from, outsider.publicKey.toBase58());
  assert.equal(paid.data.signature, sig);
  assert.ok((await c.getBalance(agent)) > agentBefore, "the rent went back to the agent");

  // Paying again: the app builds nothing, and the program refuses a replayed pay_charge.
  await assert.rejects(buildPayTransaction(c, parsePayQuery(link.searchParams), outsider.publicKey), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid");
});

test("create_charge is in the allowlisted currencies only: SOL is refused (any amount or SOL is a deposit to the address)", async () => {
  const r = await call("create_charge", { amount: "0.25", currency: "SOL" });
  assert.equal(r.isError, true);
  assert.match(r.text, /deposit/);
});

test("create_charge in USDC (a classic SPL Token mint): created on-chain in that mint, paid once, reported as USDC", async () => {
  const usdc = currencyOfCode("USDC")!;
  // The outsider gets test USDC from the local mint authority (SPL Token: the mint account's owner).
  const authority = loadKeypair(authorityPath);
  assert.ok((await c.getAccountInfo(usdc.mint))!.owner.equals(TOKEN_PROGRAM_ID), "the test USDC is classic SPL Token");
  await send(
    c,
    [
      createAtaIdempotentIx({ payer: payer.publicKey, owner: outsider.publicKey, mint: usdc.mint, tokenProgram: TOKEN_PROGRAM_ID }),
      mintToIx({ mint: usdc.mint, destination: associatedTokenAddress(outsider.publicKey, usdc.mint, TOKEN_PROGRAM_ID), authority: authority.publicKey, amount: 20_000_000n, tokenProgram: TOKEN_PROGRAM_ID }),
    ],
    [payer, authority],
  );

  const r = await call("create_charge", { amount: "7.25", currency: "usdc", note: "tea" });
  assert.equal(r.isError, undefined, r.text);
  assert.equal(r.data.currency, "USDC");
  assert.equal(r.data.mint, usdc.mint.toBase58());
  const link = transactionRequestLink(r.data.url)!;
  assert.equal(link.searchParams.get("spl-token"), usdc.mint.toBase58());
  assert.equal(link.searchParams.get("amount"), "7.25");
  const onChain = (await readCharge(c, wallet.address, new PublicKey(r.data.reference)))!;
  assert.ok(onChain.mint.equals(usdc.mint));
  assert.equal(onChain.amount, 7_250_000n);

  await payByRequest(r.data.url, outsider);
  const paid = await call("check_payment", { reference: r.data.reference });
  assert.equal(paid.data.state, "paid", paid.text);
  assert.equal(paid.data.asset, "USDC");
  assert.equal(paid.data.amount, "7.25");
  const usdcAta = associatedTokenAddress(wallet.address, usdc.mint, TOKEN_PROGRAM_ID);
  assert.equal((await c.getTokenAccountBalance(usdcAta)).value.amount, "7250000");
  // The wallet's status lists every charge currency's balance, USDC included.
  const status = await call("wallet_status");
  assert.match(status.text, /USDC/);

  // Codes outside the allowlist, and a mainnet mint, are refused before anything is sent.
  for (const currency of ["BRLA", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]) {
    const bad = await call("create_charge", { amount: "1", currency });
    assert.equal(bad.isError, true, currency);
  }
});

test("a plain transfer with the reference is a deposit: the charge stays open", async () => {
  const d = (await call("create_charge", { amount: "3" })).data;
  await payWithReference(c, outsider, wallet.address, USDT(3), new PublicKey(d.reference));
  const r = await call("check_payment", { reference: d.reference });
  assert.equal(r.data.found, false);
  assert.equal(r.data.state, "open");
  // Only pay_charge closes it.
  await payByRequest(d.url, outsider);
  assert.equal((await call("check_payment", { reference: d.reference })).data.state, "paid");
});

test("the wallet's agent pays another Niara wallet's charge with agent_pay_charge, once; over its limits the owner pays it in the app", async () => {
  // Earlier tests spent 24.5 of the agent's 25 USDT daily cap.
  const merchant = await createWallet(c, payer);
  const charge = async (amount: number) => {
    const reference = Keypair.generate().publicKey;
    await ownerExecute(c, payer, merchant, { kind: "createCharge", reference, mint: USDT_MINT, amount: USDT(amount), labelHash: await labelHash("shop", "") });
    return { reference, url: encodeTransactionRequest(APP, { recipient: merchant.address, currency: defaultCurrency(), decimals: 6, amount: USDT(amount), reference, label: "shop" }) };
  };

  // Over the daily cap: no approval link for a plain transfer (it would only be a deposit); the charge link instead.
  const big = await charge(2);
  const over = await call("pay", { target: big.url, amount: "2" });
  assert.equal(over.isError, true);
  assert.equal(over.data.status, "approval_required");
  assert.equal(over.data.chargeLink, `${APP}/c/${big.reference.toBase58()}`);
  assert.equal(over.data.approvalLink, undefined);
  assert.equal((await chargeState(c, merchant.address, big.reference)).state, "open");

  const small = await charge(0.5);
  const before = await usdtBalance(c, wallet.address);
  const r = await call("pay", { target: small.url, amount: "0.5" });
  assert.ok(!r.isError, r.text);
  assert.equal(r.data.status, "sent");
  assert.equal(await usdtBalance(c, merchant.address), USDT(0.5));
  assert.equal(await usdtBalance(c, wallet.address), before - USDT(0.5));
  const s = await chargeState(c, merchant.address, small.reference);
  assert.equal(s.state, "paid");
  assert.ok(s.state === "paid" && s.path === 2 && s.payer.equals(wallet.address));
  // Again: refused before anything is sent.
  const again = await call("pay", { target: small.url, amount: "0.5" });
  assert.equal(again.isError, true);
  assert.equal(again.data.reason, "already-paid");
  assert.equal(await usdtBalance(c, wallet.address), before - USDT(0.5));
});

test("when the app cannot list the charge, it is still on-chain and payable, with a warning", async () => {
  chargesDown = true;
  try {
    const r = await call("create_charge", { amount: "6" });
    assert.ok(!r.isError, r.text);
    assert.equal(r.data.listed, false);
    assert.match(r.text, /not in the owner's charge list yet/);
    assert.ok(await readCharge(c, wallet.address, new PublicKey(r.data.reference)));
  } finally {
    chargesDown = false;
  }
});

test("recent_activity lists the agent's payments", async () => {
  const r = await call("recent_activity", { limit: 20 });
  assert.ok(!r.isError, r.text);
  const types = r.data.activity.map((a: any) => a.type);
  assert.ok(types.includes("agent"), r.text);
  assert.ok(types.includes("received"), r.text);
});

test("2-of-2 owner wallet with a daily allowance: pay says how many approvals the owner needs", async () => {
  // A second device, then threshold 2 with a 15 USDT daily single-device allowance.
  const second = new SoftPasskey();
  await ownerExecute(c, payer, wallet, { kind: "addPasskey", passkey: { pubkey: second.pubkey, credentialIdHash: new Uint8Array(32).fill(4) } });
  await ownerExecute(c, payer, wallet, { kind: "setPolicy", threshold: 2, solDailyAllowance: 0n, allowances: [{ mint: USDT_MINT, amount: USDT(15) }] });
  wallet.cosigners = [second];

  // Over the agent's limit but within the owner's daily single-device allowance: one device.
  const low = await call("pay", { target: outsider.publicKey.toBase58(), amount: "11" });
  assert.equal(low.data.status, "approval_required");
  assert.equal(low.data.approvalsRequired, 1);
  assert.match(low.text, /requires 1 approval/);

  // Over the owner's allowance: two devices, and the text says so.
  const before = await usdtBalance(c, wallet.address);
  const high = await call("pay", { target: outsider.publicKey.toBase58(), amount: "20", note: "server rack" });
  assert.equal(high.data.status, "approval_required");
  assert.equal(high.data.approvalsRequired, 2);
  assert.match(high.text, /requires 2 approvals \(2 of its 2 devices\)/);
  assert.match(high.text, /second link/);
  assert.ok(isShortLink(high.data.approvalLink, APP));
  assert.ok(high.data.fullApprovalLink.startsWith(`${APP}/approve#a=`));
  const wa = new URL(high.data.whatsappLink);
  assert.equal(wa.origin + wa.pathname, "https://wa.me/");
  // WhatsApp gets the short link.
  assert.ok(wa.searchParams.get("text")!.includes(high.data.approvalLink));
  assert.ok(!wa.searchParams.get("text")!.includes(high.data.fullApprovalLink));
  assert.equal(await usdtBalance(c, wallet.address), before);

  // Both devices approve the agent's request: the payment goes through.
  const proposal = decodeProposal(fragmentParam(high.data.fullApprovalLink), Math.floor(Date.now() / 1000));
  await ownerExecute(c, payer, wallet, proposal.action, {
    source: ata(wallet.address),
    destination: ata(outsider.publicKey),
    tokenProgram: new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
  });
  assert.equal(await usdtBalance(c, wallet.address), before - USDT(20));
});

test("revoked agent: refused, nothing moves, and no approval link", async () => {
  await revokeAgent(c, payer, wallet, agent);
  const before = { wallet: await usdtBalance(c, wallet.address), outsider: await usdtBalance(c, outsider.publicKey) };

  const within = await call("pay", { target: outsider.publicKey.toBase58(), amount: "1" });
  assert.equal(within.isError, true);
  assert.equal(within.data.status, "refused");
  assert.equal(within.data.reason, "revoked");
  assert.match(within.text, /revoked/i);

  const over = await call("pay", { target: outsider.publicKey.toBase58(), amount: "500" });
  assert.equal(over.isError, true);
  assert.equal(over.data.reason, "revoked");
  assert.equal(over.data.approvalLink, undefined);

  assert.equal(await usdtBalance(c, wallet.address), before.wallet);
  assert.equal(await usdtBalance(c, outsider.publicKey), before.outsider);

  const status = await call("wallet_status");
  assert.equal(status.data.policy.revoked, true);

  // create_charge fails closed: the program refuses a revoked agent, so no link or QR is returned.
  const charge = await call("create_charge", { amount: "2" });
  assert.equal(charge.isError, true);
  assert.match(charge.text, /The charge was not created[\s\S]*AgentRevoked/);
  assert.equal(charge.data.url, undefined);
});
