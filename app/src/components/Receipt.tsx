"use client";

// The receipt of one transfer (opened by tapping a row of the activity list): amount, direction, the
// other side's name, payment key or short address of both sides, date and time, network and the
// transaction signature with its explorer link. "Share receipt" draws the receipt as a PNG on a
// canvas (lib/receipt-image.ts) and shares it with the Web Share API where the browser can share
// files, otherwise downloads it. The picture carries the TESTNET mark while the app is on devnet.
import { useEffect, useId, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Share2, X } from "lucide-react";
import { isOutgoing, paymentKeyOf, type Decimals, type TransferItem } from "@/lib/activity-view";
import { aliasesOf } from "@/lib/chain";
import type { NameBook } from "@/lib/display-name";
import { buildReceipt, TESTNET_MARK } from "@/lib/receipt";
import { browserShareEnv, layoutReceipt, receiptFileName, renderReceiptPng, shareOrDownload } from "@/lib/receipt-image";
import { NiaOrb } from "./icons/NiaOrb";
import { useI18n } from "./providers";
import { Button, Mono } from "./ui";

export function ReceiptDialog({
  item,
  wallet,
  ownKey,
  book,
  decimals,
  onClose,
}: {
  item: TransferItem;
  wallet: string;
  ownKey: string | null;
  book: NameBook;
  decimals: Decimals;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [looked, setLooked] = useState<{ address: string; key: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // The payment key of the other side, when the list did not know it yet.
  const address = item.counterparty?.toBase58() ?? null;
  useEffect(() => {
    if (!address || paymentKeyOf(address, book)) return;
    let live = true;
    aliasesOf(new PublicKey(address)).then(
      (list) => live && setLooked({ address, key: list[0]?.handle ?? null }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [address, book]);

  const known: NameBook =
    looked && looked.key && address === looked.address ? { contacts: book.contacts, paymentKeys: new Map(book.paymentKeys).set(looked.address, looked.key) } : book;
  const receipt = buildReceipt(item, { wallet, ownKey, book: known, decimals, lang, you: t.receipt.you, unknown: t.activity.unknownSender, agentOf: t.activity.agentOf });

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Tab" && dialogRef.current) {
        // Keep focus inside the dialog.
        const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function share() {
    setBusy(true);
    setMessage(null);
    try {
      const png = await renderReceiptPng(layoutReceipt(receipt, { ...t.receipt, testnetMark: TESTNET_MARK }));
      const result = await shareOrDownload(png, receiptFileName(receipt.signature), t.receipt.title, browserShareEnv());
      if (result === "shared") setMessage({ kind: "success", text: t.receipt.shared });
      else if (result === "downloaded") setMessage({ kind: "success", text: t.receipt.downloaded });
    } catch {
      setMessage({ kind: "error", text: t.receipt.failed });
    } finally {
      setBusy(false);
    }
  }

  const party = (p: { name: string; id: string }) => (
    <>
      <span className="block text-sm text-text-primary">{p.name}</span>
      <Mono className="block text-xs text-text-muted">{p.id}</Mono>
    </>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()} data-testid="receipt-backdrop">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="max-h-[92vh] w-full max-w-md overflow-auto rounded-lg border border-border bg-bg-surface" data-testid="receipt">
        {receipt.testnet ? (
          <div className="bg-warning px-4 py-2 text-center text-xs font-bold tracking-wide text-black" data-testid="receipt-testnet">
            {TESTNET_MARK}
          </div>
        ) : null}
        <div className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 id={titleId} className="text-sm font-semibold text-text-secondary">
              {t.receipt.title}
            </h2>
            <button ref={closeRef} type="button" onClick={onClose} aria-label={t.receipt.close} className="rounded-sm p-1 text-text-muted hover:text-text-primary" data-testid="receipt-close">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div>
            <p className="text-sm text-text-muted" data-testid="receipt-direction" data-direction={receipt.direction}>
              {receipt.direction === "sent" ? t.receipt.sent : t.receipt.received}
            </p>
            <p className={`text-3xl font-semibold ${isOutgoing(item) ? "text-negative" : "text-positive"}`} data-testid="receipt-amount">
              <Mono>{receipt.amount}</Mono>
            </p>
            {receipt.counterpartyName ? (
              <p className="mt-1 text-lg text-text-primary" data-testid="receipt-name">
                {receipt.counterpartyName}
              </p>
            ) : null}
            {receipt.agentSide ? (
              <p className="mt-1 flex items-center gap-2 text-sm text-text-secondary" data-testid="receipt-agent" data-side={receipt.agentSide}>
                <NiaOrb title={t.activity.agent} className="h-9 w-9" data-testid="receipt-agent-orb" />
                {receipt.agentRequested
                  ? receipt.agentSide === "payee" ? t.receipt.requestedByAgentOther : t.receipt.requestedByAgent
                  : receipt.agentSide === "payee" ? t.receipt.byAgentOther : t.receipt.byAgent}
              </p>
            ) : null}
          </div>
          <dl className="space-y-3 border-t border-border pt-3 text-sm">
            <div>
              <dt className="text-xs text-text-muted">{t.receipt.from}</dt>
              <dd data-testid="receipt-from">{party(receipt.from)}</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">{t.receipt.to}</dt>
              <dd data-testid="receipt-to">{party(receipt.to)}</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">{t.receipt.date}</dt>
              <dd data-testid="receipt-when">{receipt.when}</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">{t.receipt.network}</dt>
              <dd data-testid="receipt-network">
                {receipt.network}
                {receipt.testnet ? ` · ${t.receipt.networkNote}` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">{t.receipt.signature}</dt>
              <dd>
                <Mono className="block break-all text-xs" data-testid="receipt-signature">
                  {receipt.signature}
                </Mono>
                <a href={receipt.explorerUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-accent-cyan hover:underline" data-testid="receipt-explorer">
                  {t.receipt.explorer}
                </a>
              </dd>
            </div>
          </dl>
          {message ? (
            <p role={message.kind === "error" ? "alert" : "status"} className={`text-sm ${message.kind === "error" ? "text-negative" : "text-positive"}`} data-testid="receipt-message">
              {message.text}
            </p>
          ) : null}
          <Button onClick={share} busy={busy} className="w-full" data-testid="receipt-share">
            <Share2 className="h-4 w-4" aria-hidden="true" />
            {busy ? t.receipt.preparing : t.receipt.share}
          </Button>
          {receipt.testnet ? <p className="text-center text-xs text-text-muted">{t.receipt.testnetNote}</p> : null}
        </div>
      </div>
    </div>
  );
}
