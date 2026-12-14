// W6 task 5: the receipt PNG, drawn by a REAL browser canvas. Needs no app server and no chain: the
// module (lib/receipt-image.ts, type-only imports) is transpiled and loaded into an empty page.
import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { buildReceipt, TESTNET_MARK } from "../src/lib/receipt.ts";
import { layoutReceipt } from "../src/lib/receipt-image.ts";
import { currencyOfCode } from "../src/lib/currencies.ts";
import { en } from "../src/lib/i18n/en.ts";
import { execFileSync } from "node:child_process";
import { PublicKey } from "@solana/web3.js";

const ts = createRequire(import.meta.url)("../node_modules/typescript") as typeof import("typescript");

/** receipt-image.ts and the nia-orb-svg.ts it imports, transpiled for the page. */
function moduleSources() {
  const compile = (file: string) =>
    ts.transpileModule(readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return { js: compile("receipt-image.ts"), orbJs: compile("nia-orb-svg.ts") };
}

test("the receipt renders as a PNG with the testnet mark in a real canvas", async ({ page }) => {
  const usdt = currencyOfCode("USDT")!.mint;
  const sig = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrxVfq7HFyhi1M9CAL";
  const maria = Keypair.generate().publicKey;
  const receipt = buildReceipt(
    { signature: sig, time: 1_800_000_000, ok: true, type: "sent", mint: usdt, amount: 12_500_000n, counterparty: maria, reference: null },
    {
      wallet: Keypair.generate().publicKey.toBase58(),
      ownKey: "joao.p",
      book: { contacts: [{ kind: "alias", name: "Maria da Padaria", target: "maria.silva", address: maria.toBase58() }], paymentKeys: new Map() },
      decimals: new Map([[usdt.toBase58(), 6]]),
      lang: "en",
      you: "You",
      unknown: "Unknown sender",
      locale: "en-US",
    },
  );
  const layout = layoutReceipt(receipt, { ...en.receipt, testnetMark: TESTNET_MARK });
  const { js, orbJs } = moduleSources();

  await page.goto("about:blank");
  const out = await page.evaluate(
    async ({ js, orbJs, layout }) => {
      // The module imports ./nia-orb-svg.ts: served as its own module and referenced by URL.
      const orbUrl = URL.createObjectURL(new Blob([orbJs], { type: "text/javascript" }));
      const mod = await import(URL.createObjectURL(new Blob([js.replace("./nia-orb-svg.ts", orbUrl)], { type: "text/javascript" })));
      const blob: Blob = await mod.renderReceiptPng(layout);
      const bitmap = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const px = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
      return {
        type: blob.type,
        bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
        width: bitmap.width,
        height: bitmap.height,
        top: px(6, 6),
        bottom: px(6, bitmap.height - 6),
        body: px(6, Math.floor(bitmap.height / 2)),
      };
    },
    { js, orbJs, layout },
  );

  expect(out.type).toBe("image/png");
  expect(out.bytes.slice(0, 8)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(out.width).toBe(layout.width * 2);
  expect(out.height).toBe(layout.height * 2);
  // The amber TESTNET banners on top and at the bottom (245,165,36) over the dark body (15,20,38).
  expect(out.top.slice(0, 3)).toEqual([245, 165, 36]);
  expect(out.bottom.slice(0, 3)).toEqual([245, 165, 36]);
  expect(out.body[0]).toBeLessThan(40);
  if (process.env.RECEIPT_PNG_OUT) writeFileSync(process.env.RECEIPT_PNG_OUT, Buffer.from(out.bytes));
});

// W6c: the receipt PNG of a REAL devnet agent transfer (wallet 6h5vR4TL…, agent J9fgexv4…, recorded
// from the chain) carries the Nia-Orb, drawn by the browser's own canvas from the SVG, in its own colors.
test("the receipt PNG of a real devnet agent transfer shows the Nia-Orb in a real canvas", async ({ page, browserName }) => {
  // The item comes from the real transaction through the app's own describeTransaction (in node).
  const real = JSON.parse(execFileSync(process.execPath, ["real-agent-item.ts"], { cwd: import.meta.dirname, encoding: "utf8" })) as Record<string, string | number>;
  expect(real.agent).toBe("J9fgexv4e3C1fZzydzHA2z5AK1jhej8VV5W62AvbPpRR");
  expect(real.wallet).toBe("6h5vR4TLKRkeWGrMPGFvouGjq26jhCMDs9z4eeLJ3gzw");
  const item = {
    signature: real.signature as string,
    time: real.time as number,
    ok: true,
    type: "agent" as const,
    mint: new PublicKey(real.mint as string),
    amount: BigInt(real.amount as string),
    counterparty: new PublicKey(real.counterparty as string),
    reference: new PublicKey(real.reference as string),
    agent: new PublicKey(real.agent as string),
  };
  const usdt = currencyOfCode("USDT")!.mint;
  const receipt = buildReceipt(item, {
    wallet: real.wallet as string,
    ownKey: null,
    book: { contacts: [], paymentKeys: new Map() },
    decimals: new Map([[usdt.toBase58(), 6]]),
    lang: "en",
    you: "You",
    unknown: "Unknown sender",
    agentOf: en.activity.agentOf,
    timeZone: "UTC",
  });
  expect(receipt.byAgent).toBe(true);
  const layout = layoutReceipt(receipt, { ...en.receipt, testnetMark: TESTNET_MARK });
  const orb = layout.ops.find((o) => o.op === "orb");
  expect(orb && orb.op === "orb" ? orb.size : 0).toBeGreaterThanOrEqual(40);
  const { js, orbJs } = moduleSources();

  await page.goto("about:blank");
  const out = await page.evaluate(
    async ({ js, orbJs, layout }) => {
      const orbUrl = URL.createObjectURL(new Blob([orbJs], { type: "text/javascript" }));
      const mod = await import(URL.createObjectURL(new Blob([js.replace("./nia-orb-svg.ts", orbUrl)], { type: "text/javascript" })));
      const blob: Blob = await mod.renderReceiptPng(layout);
      const bitmap = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const o = layout.ops.find((x: { op: string }) => x.op === "orb");
      const data = ctx.getImageData(o.x * 2, o.y * 2, o.size * 2, o.size * 2).data;
      let cream = 0;
      let dark = 0;
      let teal = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
        if (a < 200) continue;
        if (r > 225 && g > 225 && b > 220) cream++;
        if (r < 20 && g < 20 && b < 24) dark++;
        if (r < 60 && g > 180 && b > 180) teal++;
      }
      return { bytes: Array.from(new Uint8Array(await blob.arrayBuffer())), cream, dark, teal, total: data.length / 4 };
    },
    { js, orbJs, layout },
  );
  expect(out.bytes.slice(0, 8)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // The orb's cream shell and near-black sphere are both in its box; the old cyan robot tone is not.
  expect(out.cream).toBeGreaterThan(out.total * 0.03);
  expect(out.dark).toBeGreaterThan(out.total * 0.03);
  expect(out.teal).toBe(0);
  if (process.env.E2E_SHOTS) writeFileSync(`${process.env.E2E_SHOTS}/w6c-${browserName}-receipt-png-agent.png`, Buffer.from(out.bytes));
});
