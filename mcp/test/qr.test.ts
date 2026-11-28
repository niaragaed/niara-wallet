import { test } from "node:test";
import assert from "node:assert/strict";
import QRCode from "qrcode";
import { qrBlock, terminalQr } from "../src/qr.ts";

/** Reads the text QR back into a module matrix (true = dark). */
function modules(text: string): boolean[][] {
  const rows: boolean[][] = [];
  for (const line of text.split("\n")) {
    const top: boolean[] = [];
    const bottom: boolean[] = [];
    for (const ch of line) {
      top.push(ch === "█" || ch === "▀");
      bottom.push(ch === "█" || ch === "▄");
    }
    rows.push(top, bottom);
  }
  return rows;
}

for (const link of ["https://wallet.niaraglobal.com/a/Ab3dE6gH", `solana:${encodeURIComponent("https://wallet.niaraglobal.com/api/pay?recipient=x&amount=12.5")}`]) {
  test(`the text QR holds exactly the modules of the link's QR code (${link.length} characters)`, async () => {
    const want = QRCode.create(link, { errorCorrectionLevel: "L" }).modules;
    const got = modules(await terminalQr(link));
    const margin = 2;
    for (let y = 0; y < want.size; y++) {
      for (let x = 0; x < want.size; x++) {
        assert.equal(got[y + margin]![x + margin], Boolean(want.get(y, x)), `module ${x},${y}`);
      }
    }
    // Quiet zone around it.
    assert.ok(got[0]!.every((d) => !d));
  });
}

test("the block has a caption and a code fence", async () => {
  const b = await qrBlock("Scan:", "https://wallet.niaraglobal.com/a/Ab3dE6gH");
  assert.match(b, /^Scan:\n```\n[\s\S]+\n```$/);
});
