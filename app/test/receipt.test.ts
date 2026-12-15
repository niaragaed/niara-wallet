// W6 task 5: the receipt's data, its PNG layout and render, and sharing it (Web Share with files, else a download).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import type { ActivityItem } from "../src/lib/activity.ts";
import { isTransfer, type TransferItem } from "../src/lib/activity-view.ts";
import { currencyOfCode } from "../src/lib/currencies.ts";
import type { NameBook } from "../src/lib/display-name.ts";
import { NETWORK, TESTNET_MARK, buildReceipt } from "../src/lib/receipt.ts";
import { layoutReceipt, receiptFileName, renderReceiptPng, shareOrDownload, wrapText, type CanvasLike, type Ctx2D, type ReceiptLabels, type ShareEnv } from "../src/lib/receipt-image.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

const wallet = Keypair.generate().publicKey;
const maria = Keypair.generate().publicKey;
const usdt = currencyOfCode("USDT")!.mint;
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrxVfq7HFyhi1M9CAL";
const decimals = new Map([[usdt.toBase58(), 6]]);
const book: NameBook = { contacts: [{ kind: "alias", name: "Maria da Padaria", target: "maria.silva", address: maria.toBase58() }], paymentKeys: new Map() };
const base = { signature: SIG, time: 1_800_000_000, ok: true };
const sent = { ...base, type: "sent", mint: usdt, amount: 12_500_000n, counterparty: maria, reference: null } as TransferItem;
const ctx = { wallet: wallet.toBase58(), ownKey: "joao.p" as string | null, book, decimals, lang: "en" as const, you: "You", unknown: "Unknown sender", agentOf: en.activity.agentOf, timeZone: "UTC" };

test("receipt data: amount with formatAsset and its sign, name, both sides, date, network, signature and explorer link", () => {
  const r = buildReceipt(sent, ctx);
  assert.equal(r.direction, "sent");
  assert.match(r.amount, /^−/);
  assert.match(r.amount, /12\.50/);
  assert.equal(r.counterpartyName, "Maria da Padaria");
  assert.deepEqual(r.from, { name: "You", id: "@joao.p", address: wallet.toBase58() });
  assert.deepEqual(r.to, { name: "Maria da Padaria", id: "@maria.silva", address: maria.toBase58() });
  assert.match(r.when, /2027|2026/);
  assert.equal(r.network, NETWORK.name);
  assert.equal(r.testnet, true);
  assert.equal(r.signature, SIG);
  assert.equal(r.explorerUrl, `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
});

test("receipt data: a received payment flips the sides; no payment key means the short address; an unknown sender is named as such", () => {
  const stranger = Keypair.generate().publicKey;
  const rec = { ...base, type: "received", mint: usdt, amount: 1_000_000n, counterparty: stranger, reference: null } as TransferItem;
  const r = buildReceipt(rec, { ...ctx, ownKey: null });
  assert.equal(r.direction, "received");
  assert.match(r.amount, /^\+/);
  assert.equal(r.to.id, `${wallet.toBase58().slice(0, 4)}…${wallet.toBase58().slice(-4)}`);
  assert.equal(r.from.id, `${stranger.toBase58().slice(0, 4)}…${stranger.toBase58().slice(-4)}`);
  assert.equal(r.counterpartyName, r.from.id, "no nickname, no key: the short address names them");
  const unknown = buildReceipt({ ...rec, counterparty: null } as TransferItem, ctx);
  assert.equal(unknown.counterpartyName, "Unknown sender");
  assert.equal(unknown.from.id, "—");
});

test("receipt data: an agent payment is marked, and the receipt holds nothing beyond the row's data", () => {
  const agent: ActivityItem = { ...base, type: "agent", mint: usdt, amount: 1n, counterparty: maria, reference: Keypair.generate().publicKey, agent: Keypair.generate().publicKey };
  assert.ok(isTransfer(agent));
  const r = buildReceipt(agent, ctx);
  assert.equal(r.byAgent, true);
  assert.equal(r.agentRequested, false, "the agent paid on its own: not an owner-approved proposal");
  assert.deepEqual(Object.keys(r).sort(), ["agentRequested", "agentSide", "amount", "byAgent", "counterpartyName", "direction", "explorerUrl", "from", "network", "signature", "testnet", "to", "when"]);
  // W7j: an owner-approved payment an agent proposed (AgentProposalExecuted) is marked on the payer's
  // receipt; a plain owner payment is not.
  const proposed = buildReceipt({ ...sent, proposedBy: Keypair.generate().publicKey } as TransferItem, ctx);
  assert.deepEqual([proposed.byAgent, proposed.agentRequested, proposed.agentSide], [true, true, "payer"]);
  assert.deepEqual([buildReceipt(sent, ctx).byAgent, buildReceipt(sent, ctx).agentRequested], [false, false]);
});

const labels = (d: typeof en.receipt): ReceiptLabels => ({ ...d, testnetMark: TESTNET_MARK });

test("the PNG layout carries the TESTNET mark (top, bottom and as a watermark) while on devnet", () => {
  const layout = layoutReceipt(buildReceipt(sent, ctx), labels(en.receipt));
  const texts = layout.ops.flatMap((o) => (o.op === "text" ? [o.text] : []));
  assert.equal(TESTNET_MARK, "TESTNET — sem valor real / no real value");
  assert.equal(texts.filter((x) => x === TESTNET_MARK).length, 2, "a banner on top and one at the bottom");
  assert.ok(layout.ops.some((o) => o.op === "text" && o.text === "TESTNET" && o.rotate && o.alpha), "a diagonal watermark");
  assert.ok(texts.includes("Maria da Padaria") && texts.includes("@maria.silva") && texts.includes("@joao.p"));
  assert.ok(texts.join("").includes(SIG), "the whole signature is drawn (wrapped)");
  const first = layout.ops.find((o) => o.op === "text");
  assert.equal(first && first.op === "text" ? first.text : "", TESTNET_MARK, "the mark is the first thing drawn");
  // PT labels draw the same mark.
  assert.ok(layoutReceipt(buildReceipt(sent, ctx), labels(pt.receipt as typeof en.receipt)).ops.some((o) => o.op === "text" && o.text === TESTNET_MARK));
  // A non-testnet receipt would have no mark (the future mainnet case).
  const live = layoutReceipt({ ...buildReceipt(sent, ctx), testnet: false }, labels(en.receipt));
  assert.ok(!live.ops.some((o) => o.op === "text" && (o.text === TESTNET_MARK || o.text === "TESTNET")));
});

test("wrapText splits a long string without losing characters", () => {
  assert.deepEqual(wrapText("abcdefg", 3), ["abc", "def", "g"]);
  assert.equal(wrapText(SIG, 44).join(""), SIG);
});

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function fakeCanvas(log: string[]): (w: number, h: number) => CanvasLike {
  return (w, h) => {
    const ctx: Ctx2D = {
      fillStyle: "", font: "", textAlign: "left", globalAlpha: 1,
      fillRect: (x, y, ww, hh) => void log.push(`rect ${x},${y},${ww},${hh}`),
      fillText: (text) => void log.push(`text ${text}`),
      drawImage: (_i, x, y, w) => void log.push(`image ${x},${y},${w}`),
      save() {}, restore() {}, scale: (x) => void log.push(`scale ${x}`), translate() {}, rotate() {},
    };
    return {
      width: w, height: h,
      getContext: () => ctx,
      // What a canvas returns for image/png: a blob that starts with the PNG signature.
      toBlob: (cb, type) => cb(new Blob([new Uint8Array(PNG_MAGIC), new TextEncoder().encode(String(type))], { type })),
    };
  };
}

test("rendering draws every operation at 2x and returns a PNG blob", async () => {
  const layout = layoutReceipt(buildReceipt(sent, ctx), labels(en.receipt));
  const log: string[] = [];
  const blob = await renderReceiptPng(layout, fakeCanvas(log), 2, async () => ({}) as CanvasImageSource);
  assert.equal(blob.type, "image/png");
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer()).slice(0, 8)], PNG_MAGIC);
  assert.equal(log[0], "scale 2");
  assert.equal(log.filter((l) => l === `text ${TESTNET_MARK}`).length, 2);
  await assert.rejects(renderReceiptPng(layout, () => ({ width: 1, height: 1, getContext: () => null, toBlob() {} })), /canvas is not available/);
  await assert.rejects(renderReceiptPng(layout, () => ({ ...fakeCanvas([])(1, 1), toBlob: (cb: (b: Blob | null) => void) => cb(null) })), /could not be encoded/);
});

test("sharing: Web Share with the file where it is supported, else a download; dismissing the sheet is not an error", async () => {
  const blob = new Blob([new Uint8Array(PNG_MAGIC)], { type: "image/png" });
  const name = receiptFileName(SIG);
  assert.equal(name, "niara-receipt-5VERv8NM.png");
  const calls: string[] = [];
  const env = (nav: ShareEnv["nav"]): ShareEnv => ({ nav, download: (_b, n) => void calls.push(`download ${n}`) });

  assert.equal(await shareOrDownload(blob, name, "T", env({ canShare: () => true, share: async (d) => void calls.push(`share ${d.files[0]!.name} ${d.files[0]!.type}`) })), "shared");
  assert.deepEqual(calls, [`share ${name} image/png`]);

  calls.length = 0;
  assert.equal(await shareOrDownload(blob, name, "T", env({})), "downloaded", "no Web Share: download");
  assert.equal(await shareOrDownload(blob, name, "T", env({ canShare: () => false, share: async () => {} })), "downloaded", "files not shareable: download");
  assert.equal(await shareOrDownload(blob, name, "T", env({ canShare: () => true, share: async () => { throw new Error("denied"); } })), "downloaded", "share failed: download");
  assert.deepEqual(calls, [`download ${name}`, `download ${name}`, `download ${name}`]);

  calls.length = 0;
  assert.equal(await shareOrDownload(blob, name, "T", env({ canShare: () => true, share: async () => { throw new DOMException("x", "AbortError"); } })), "cancelled");
  assert.deepEqual(calls, []);
});

test("the receipt texts exist in both languages and the picture's mark is bilingual", () => {
  for (const d of [en, pt]) for (const k of ["title", "sent", "received", "byAgent", "from", "to", "date", "network", "signature", "share", "close"] as const) assert.ok(d.receipt[k].length > 1, k);
  assert.equal(en.receipt.share, "Share receipt");
  assert.equal(pt.receipt.share, "Compartilhar comprovante");
});

test("the receipt PNG shows the Nia-Orb for a transfer an agent made, and only for those", () => {
  const byAgentItem = { ...base, type: "agent", mint: usdt, amount: 1_000_000n, counterparty: maria, reference: Keypair.generate().publicKey, agent: Keypair.generate().publicKey } as TransferItem;
  const withOrb = layoutReceipt(buildReceipt(byAgentItem, ctx), labels(en.receipt));
  const orb = withOrb.ops.filter((o) => o.op === "orb");
  assert.equal(orb.length, 1);
  assert.ok(orb[0]!.op === "orb" && orb[0]!.size >= 40 && orb[0]!.svg.startsWith("<svg"), "big enough for the face to read, vector markup");
  assert.ok(withOrb.ops.some((o) => o.op === "text" && o.text === en.receipt.byAgent));
  assert.equal(layoutReceipt(buildReceipt(sent, ctx), labels(en.receipt)).ops.filter((o) => o.op === "orb").length, 0);
  // the PNG render draws it, once, at 2x
  const log: string[] = [];
  return renderReceiptPng(withOrb, fakeCanvas(log), 2, async () => ({}) as CanvasImageSource).then(async () => {
    assert.equal(log.filter((l) => l.startsWith("image ")).length, 1);
    // a browser that cannot decode the picture still gets the receipt, without the orb
    const log2: string[] = [];
    await renderReceiptPng(withOrb, fakeCanvas(log2), 2, async () => { throw new Error("no"); });
    assert.equal(log2.filter((l) => l.startsWith("image ")).length, 0);
  });
});
