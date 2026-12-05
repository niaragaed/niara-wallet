// Server-rendered, for browsers without JavaScript only (<noscript>): the server's read of the
// charge as a Solana Pay QR (inline SVG, no script, no request), and a plain link that reloads
// the page to check the payment (a paid charge then answers 410 "Payment already made").
import { en } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import type { ServerQr } from "@/lib/server/charge-qr";

export function NoScriptPay({ qr, lang, reference }: { qr: ServerQr; lang: "en" | "pt"; reference: string }) {
  const c = (lang === "pt" ? pt : en).chargeLink;
  return (
    <noscript>
      {/* Lines that only JavaScript completes (the browser's chain check) are hidden here. */}
      <style>{"[data-js-only]{display:none!important}"}</style>
      <div className="rounded-lg border border-border bg-bg-surface p-4 text-center" data-testid="charge-link-nojs">
        <p className="mb-3 text-sm text-text-secondary">{c.noJs}</p>
        <div
          className="mx-auto w-72 max-w-full rounded-md bg-white p-2"
          role="img"
          aria-label={c.scan}
          data-testid="charge-link-nojs-qr"
          data-value={qr.request}
          // Trusted markup: the SVG the qrcode package renders on this server.
          dangerouslySetInnerHTML={{ __html: qr.svg }}
        />
        <a href={`/c/${encodeURIComponent(reference)}`} className="mt-4 inline-block rounded-md border border-border px-4 py-2 text-sm font-medium text-text-primary" data-testid="charge-link-check">
          {c.checkPayment}
        </a>
      </div>
    </noscript>
  );
}
