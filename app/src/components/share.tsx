"use client";

// A link to hand to another device or person: QR code, copy button and the
// official WhatsApp share link (https://wa.me/?text=...).
import { MessageCircle } from "lucide-react";
import { whatsappShareUrl } from "@/lib/cosign";
import type { NeedsApproval } from "@/lib/owner";
import { cosignUrl } from "@/lib/cosign";
import { useI18n } from "./providers";
import { QrCode } from "./qr";
import { CopyButton, Notice } from "./ui";

export function ShareLink({ url, message, qr = true, testId = "share" }: { url: string; message: string; qr?: boolean; testId?: string }) {
  const { t } = useI18n();
  return (
    <div className="space-y-3" data-testid={testId}>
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
      <ShareLink url={url} message={t.cosign.shareText} testId="cosign-link" />
      <p className="text-xs text-text-muted">{t.cosign.linkHelp}</p>
    </div>
  );
}
