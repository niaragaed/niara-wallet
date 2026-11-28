// QR codes as text, for clients that show tool results in a terminal: a phone can scan the link from
// the screen. Each character holds two rows of modules (▀ ▄ █ or a space).
import QRCode from "qrcode";

export async function terminalQr(text: string): Promise<string> {
  const qr = await QRCode.toString(text, { type: "utf8", errorCorrectionLevel: "L", margin: 2 });
  return qr.replace(/\n+$/, "");
}

/** The tool-result block: a caption and the QR in a code fence, so markdown clients keep it monospaced. */
export async function qrBlock(caption: string, text: string): Promise<string> {
  return `${caption}\n\`\`\`\n${await terminalQr(text)}\n\`\`\``;
}
