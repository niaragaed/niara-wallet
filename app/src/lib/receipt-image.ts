// The receipt as a PNG, drawn on the client with a canvas (no server, no new origin, no image
// files). `layoutReceipt` turns the receipt into drawing operations (pure, testable);
// `renderReceiptPng` runs them on a canvas. While the app is on a testnet the picture carries the
// TESTNET mark (banner on top, banner at the bottom, diagonal watermark): nothing simulated may
// look real. Self-contained on purpose: only type imports.
import type { ReceiptData } from "./receipt.ts";
import { NIA_ORB_ICON_SVG } from "./nia-orb-svg.ts";

/** Texts of the picture, from the active language's dictionary (`t.receipt`). */
export interface ReceiptLabels {
  title: string;
  sent: string;
  received: string;
  byAgent: string;
  /** Under money another wallet's agent paid. */
  byAgentOther: string;
  /** Under a payment the owner approved at an agent's request (W7j): this wallet's agent, another wallet's. */
  requestedByAgent: string;
  requestedByAgentOther: string;
  from: string;
  to: string;
  date: string;
  network: string;
  networkNote: string;
  signature: string;
  /** The bilingual testnet mark (lib/receipt.ts TESTNET_MARK). */
  testnetMark: string;
}

export type DrawOp =
  | { op: "rect"; x: number; y: number; w: number; h: number; fill: string }
  | { op: "orb"; svg: string; x: number; y: number; size: number }
  | { op: "text"; text: string; x: number; y: number; font: string; fill: string; align?: "left" | "center"; rotate?: number; alpha?: number };

export interface ReceiptLayout {
  width: number;
  height: number;
  ops: DrawOp[];
}

const WIDTH = 720;
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const INK = "#f4f6fb";
const MUTED = "#9aa4bf";
const BG = "#0f1426";
const AMBER = "#f5a524";
const POSITIVE = "#16c784";
const NEGATIVE = "#f6465d";

/** `text` cut into lines of at most `max` characters (long unbroken strings are split). */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += max) lines.push(text.slice(i, i + max));
  return lines.length ? lines : [""];
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function layoutReceipt(r: ReceiptData, labels: ReceiptLabels): ReceiptLayout {
  const ops: DrawOp[] = [{ op: "rect", x: 0, y: 0, w: WIDTH, h: 0, fill: BG }]; // height patched below
  let y = 0;
  const banner = (at: number) => {
    ops.push({ op: "rect", x: 0, y: at, w: WIDTH, h: 64, fill: AMBER });
    ops.push({ op: "text", text: labels.testnetMark, x: WIDTH / 2, y: at + 41, font: `700 26px ${SANS}`, fill: "#1b1300", align: "center" });
  };
  if (r.testnet) {
    banner(0);
    y = 64;
  }
  y += 56;
  ops.push({ op: "text", text: labels.title, x: 40, y, font: `600 22px ${SANS}`, fill: MUTED });
  y += 64;
  ops.push({ op: "text", text: r.direction === "sent" ? labels.sent : labels.received, x: 40, y, font: `500 20px ${SANS}`, fill: MUTED });
  y += 52;
  ops.push({ op: "text", text: clip(r.amount, 26), x: 40, y, font: `700 44px ${SANS}`, fill: r.direction === "sent" ? NEGATIVE : POSITIVE });
  y += 46;
  if (r.counterpartyName) {
    ops.push({ op: "text", text: clip(r.counterpartyName, 44), x: 40, y, font: `600 26px ${SANS}`, fill: INK });
    y += 40;
  }
  if (r.byAgent) {
    // The Nia-Orb in its own colors at a size where the face reads, then the label beside it.
    ops.push({ op: "orb", svg: NIA_ORB_ICON_SVG, x: 40, y: y - 20, size: 44 });
    const label = r.agentRequested
      ? r.agentSide === "payee" ? labels.requestedByAgentOther : labels.requestedByAgent
      : r.agentSide === "payee" ? labels.byAgentOther : labels.byAgent;
    ops.push({ op: "text", text: label, x: 96, y: y + 8, font: `500 18px ${SANS}`, fill: MUTED });
    y += 50;
  }
  y += 14;
  const row = (label: string, lines: { text: string; mono?: boolean }[]) => {
    ops.push({ op: "rect", x: 40, y, w: WIDTH - 80, h: 1, fill: "#2a3350" });
    y += 34;
    ops.push({ op: "text", text: label, x: 40, y, font: `500 16px ${SANS}`, fill: MUTED });
    for (const l of lines) {
      y += 30;
      ops.push({ op: "text", text: l.text, x: 40, y, font: l.mono ? `500 18px ${MONO}` : `500 20px ${SANS}`, fill: INK });
    }
    y += 22;
  };
  row(labels.from, [{ text: clip(r.from.name, 44) }, { text: clip(r.from.id, 44), mono: true }]);
  row(labels.to, [{ text: clip(r.to.name, 44) }, { text: clip(r.to.id, 44), mono: true }]);
  row(labels.date, [{ text: r.when }]);
  row(labels.network, [{ text: r.testnet ? `${r.network} · ${labels.networkNote}` : r.network }]);
  row(labels.signature, wrapText(r.signature, 44).map((text) => ({ text, mono: true })));
  y += 12;
  if (r.testnet) {
    banner(y);
    y += 64;
  }
  const height = y;
  (ops[0] as { h: number }).h = height;
  if (r.testnet) {
    // A faint diagonal watermark over the whole picture, so a crop of any part still carries it.
    for (let wy = 140; wy < height; wy += 230) {
      ops.push({ op: "text", text: "TESTNET", x: WIDTH / 2, y: wy, font: `800 120px ${SANS}`, fill: AMBER, align: "center", rotate: -0.42, alpha: 0.09 });
    }
  }
  return { width: WIDTH, height, ops };
}

/** The part of CanvasRenderingContext2D that is used. */
export interface Ctx2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  drawImage(image: CanvasImageSource, x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
}
export interface CanvasLike {
  width: number;
  height: number;
  getContext(id: "2d"): Ctx2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
}

const browserCanvas = (w: number, h: number): CanvasLike => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c as unknown as CanvasLike;
};

/** Loads markup as an image through a data: URL. */
export function browserLoadSvg(svg: string): Promise<CanvasImageSource> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("the receipt picture could not load the Nia-Orb"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/** Draws the layout at 2x and returns it as a PNG. Throws if the canvas cannot be used. */
export async function renderReceiptPng(
  layout: ReceiptLayout,
  createCanvas: (w: number, h: number) => CanvasLike = browserCanvas,
  scale = 2,
  loadSvg: (svg: string) => Promise<CanvasImageSource> = browserLoadSvg,
): Promise<Blob> {
  const canvas = createCanvas(layout.width * scale, layout.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas is not available");
  ctx.scale(scale, scale);
  // The orb's image is decoded before anything is drawn, so the drawing itself stays in order.
  const orbs = new Map<string, CanvasImageSource>();
  for (const op of layout.ops) {
    if (op.op !== "orb" || orbs.has(op.svg)) continue;
    // A browser that cannot decode the picture still gets the receipt, without the orb (the label stays).
    const img = await loadSvg(op.svg).catch(() => null);
    if (img) orbs.set(op.svg, img);
  }
  for (const op of layout.ops) {
    ctx.save();
    if (op.op === "orb") {
      const img = orbs.get(op.svg);
      if (img) ctx.drawImage(img, op.x, op.y, op.size, op.size);
      ctx.restore();
      continue;
    }
    ctx.fillStyle = op.fill;
    if (op.op === "rect") {
      ctx.fillRect(op.x, op.y, op.w, op.h);
    } else {
      ctx.font = op.font;
      ctx.textAlign = op.align ?? "left";
      ctx.globalAlpha = op.alpha ?? 1;
      ctx.translate(op.x, op.y);
      if (op.rotate) ctx.rotate(op.rotate);
      ctx.fillText(op.text, 0, 0);
    }
    ctx.restore();
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the receipt could not be encoded"))), "image/png");
  });
}

/** A file name for the picture: niara-receipt-<first 8 characters of the signature>.png. */
export function receiptFileName(signature: string): string {
  return `niara-receipt-${signature.slice(0, 8)}.png`;
}

/** The part of the browser's navigator and document the share step uses (injectable for tests). */
export interface ShareEnv {
  nav: {
    canShare?: (data: { files: File[] }) => boolean;
    share?: (data: { files: File[]; title?: string }) => Promise<void>;
  };
  download: (blob: Blob, name: string) => void;
}

/**
 * Shares the PNG with the Web Share API (with files) where the browser supports it, otherwise
 * downloads it. The user dismissing the share sheet is not an error ("cancelled").
 */
export async function shareOrDownload(blob: Blob, name: string, title: string, env: ShareEnv): Promise<"shared" | "downloaded" | "cancelled"> {
  const file = new File([blob], name, { type: "image/png" });
  if (env.nav.share && env.nav.canShare?.({ files: [file] })) {
    try {
      await env.nav.share({ files: [file], title });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      // Any other failure (not allowed, no target): fall back to a download.
    }
  }
  env.download(blob, name);
  return "downloaded";
}

/** The browser's share environment: `<a download>` on an object URL. */
export function browserShareEnv(): ShareEnv {
  return {
    nav: navigator as unknown as ShareEnv["nav"],
    download: (blob, name) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  };
}
