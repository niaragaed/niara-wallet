"use client";

// A link to hand to another device or person: QR code, copy button and the
// official WhatsApp share link (https://wa.me/?text=...).
import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { cosignUrl, whatsappShareUrl } from "@/lib/cosign";
import type { NeedsApproval } from "@/lib/owner";
import { SHORT_LINK_BROWSER_TIMEOUT_MS, requestShortLink } from "@/lib/short-link";
import { useI18n } from "./providers";
import { QrCode } from "./qr";
import { CopyButton, Notice } from "./ui";

/**
 * An approval or multi-device link shortened by /api/short, or the full link
 * when that fails. `state` is "pending" until the answer (or the timeout); the full link is shown meanwhile.
 */
function useShortLink(full: string, enabled: boolean): { url: string; state: "pending" | "short" | "full" } {
  const [got, setGot] = useState<{ full: string; short: string | null } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // The full link is shown while this waits, so a slow answer costs nothing (short-link.ts).
    void requestShortLink(window.location.origin, full, { timeoutMs: SHORT_LINK_BROWSER_TIMEOUT_MS }).then((r) => {
      if (live) setGot({ full, short: r?.url ?? null });
    });
    return () => {
      live = false;
    };
  }, [full, enabled]);
  if (!enabled) return { url: full, state: "full" };
  if (got?.full !== full) return { url: full, state: "pending" };
  return got.short ? { url: got.short, state: "short" } : { url: full, state: "full" };
}

export function ShareLink({
  url: fullUrl,
  message,
  qr = true,
  shorten = false,
  testId = "share",
}: {
  url: string;
  message: string;
  qr?: boolean;
  /** Ask the server for a short link (approval and multi-device links only). */
  shorten?: boolean;
  testId?: string;
}) {
  const { t } = useI18n();
  const { url, state } = useShortLink(fullUrl, shorten);
  return (
    <div className="space-y-3" data-testid={testId} data-link={state}>
      {qr ? <QrCode value={url} size={260} label={t.share.qrLabel} ecl="L" /> : null}
      <p className="break-all rounded-md border border-border bg-bg-base px-3 py-2 font-mono text-xs text-text-secondary" data-testid={`${testId}-url`}>
        {url}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <CopyButton value={url} label={t.share.copyLink} />
        <a
          href={whatsappShareUrl(`${message} ${url}`)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-text-secondary hover:text-text-primary"
          data-testid={`${testId}-whatsapp`}
        >
          <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
          {t.share.whatsapp}
        </a>
      </div>
    </div>
  );
}

/** Shown when an action needs more devices: this device approved, the link goes to the next one. */
export function CosignPanel({ pending }: { pending: Pick<NeedsApproval, "request" | "required"> }) {
  const { t } = useI18n();
  const have = pending.request.approvals.length;
  const url = cosignUrl(window.location.origin, pending.request);
  return (
    <div className="space-y-3" data-testid="cosign-panel" data-have={have} data-need={pending.required}>
      <Notice kind="info">
        <strong className="block">{t.cosign.needs(have, pending.required)}</strong>
        {t.cosign.needsMore(pending.required - have)}
      </Notice>
      <ShareLink url={url} message={t.cosign.shareText} shorten testId="cosign-link" />
      <p className="text-xs text-text-muted">{t.cosign.linkHelp}</p>
    </div>
  );
}
