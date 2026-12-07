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

const ts = createRequire(import.meta.url)("../node_modules/typescript") as typeof import("typescript");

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
  const js = ts.transpileModule(readFileSync(new URL("../src/lib/receipt-image.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  await page.goto("about:blank");
  const out = await page.evaluate(
    async ({ js, layout }) => {
      const mod = await import(URL.createObjectURL(new Blob([js], { type: "text/javascript" })));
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
    { js, layout },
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
