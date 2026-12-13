"use client";

// The activity list on Home. A transfer row shows who the other side is (the contact's nickname, else
// the payment key, else the short address: lib/display-name.ts), the date and time in the user's
// locale, and the amount with its sign and colour (+ received, − sent). Direction is shown by the
// arrow icon, never by a word. A transfer an AI agent executed carries the Nia-Orb instead of the
// arrow. System events (charges session opened, agent limits updated, ...) keep their descriptive
// titles.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Sparkles } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { aliasesOf } from "@/lib/chain";
import type { ActivityItem } from "@/lib/activity";
import { amountText, byAgent, isAgentRelated, isOutgoing, isTransfer, signOf, type Decimals, type TransferItem } from "@/lib/activity-view";
import { EMPTY_BOOK, displayName, formatWhen, type NameBook } from "@/lib/display-name";
import type { ContactFields } from "@/lib/contacts";
import type { Session } from "@/lib/session";
import { useContacts } from "./use-contacts";
import { NiaOrb } from "./icons/NiaOrb";
import { ReceiptDialog } from "./Receipt";
import { useI18n } from "./providers";
import { Mono } from "./ui";

/** The contacts this browser keeps (its encrypted cache: no session or network needed; none before the first unlock, and names then fall back to payment keys) plus the payment keys of the counterparties on screen (looked up a few at a time). */
export function useNameBook(synced: readonly ContactFields[] | null, items: readonly ActivityItem[] | null): NameBook {
  const contacts: NameBook["contacts"] = useMemo(() => synced ?? [], [synced]);
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const counterparties = useMemo(() => {
    const seen = new Set<string>();
    for (const i of items ?? []) if (isTransfer(i) && i.counterparty) seen.add(i.counterparty.toBase58());
    return [...seen].slice(0, 12);
  }, [items]);

  useEffect(() => {
    let live = true;
    (async () => {
      // Two lookups at a time: each is a getProgramAccounts call, and the activity load already made several RPC calls.
      const queue = [...counterparties];
      const worker = async () => {
        for (let a = queue.shift(); a !== undefined && live; a = queue.shift()) {
          const found = await aliasesOf(new PublicKey(a)).catch(() => []);
          if (live && found[0]) setKeys((prev) => new Map(prev).set(a, found[0]!.handle));
        }
      };
      await Promise.all([worker(), worker()]);
    })();
    return () => {
      live = false;
    };
  }, [counterparties]);

  return useMemo(() => (contacts.length === 0 && keys.size === 0 ? EMPTY_BOOK : { contacts, paymentKeys: keys }), [contacts, keys]);
}

export function ActivityRow({ item, decimals, book, onOpen }: { item: ActivityItem; decimals: Decimals; book: NameBook; onOpen?: (item: TransferItem, trigger: HTMLElement) => void }) {
  const { t, lang } = useI18n();
  const when = formatWhen(item.time);
  if (!isTransfer(item)) {
    // A system event: its descriptive title, with the date and time.
    const title = item.type === "action" ? t.activity.actions[item.kind] : t.activity.created;
    return (
      <li className="flex items-center gap-3 border-b border-border/60 py-3 last:border-0" data-testid="activity-item" data-type={item.type}>
        {isAgentRelated(item) ? (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center">
            <NiaOrb title={t.activity.agent} className="h-9 w-9" data-testid="activity-agent" />
          </span>
        ) : (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-bg-elevated">
              <Sparkles className="h-4 w-4 text-accent-violet" aria-hidden="true" />
            </span>
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm text-text-primary">{title}</p>
          <p className="truncate text-xs text-text-muted">{when}</p>
        </div>
      </li>
    );
  }
  const out = isOutgoing(item);
  const name = item.counterparty ? displayName(item.counterparty.toBase58(), book).text : t.activity.unknownSender;
  const amount = amountText(item.mint, item.amount, decimals, lang);
  const tone = out ? "text-negative" : "text-positive";
  const direction = out ? t.activity.sent : t.activity.received;
  const Arrow = out ? ArrowUpRight : ArrowDownLeft;
  return (
    <li className="border-b border-border/60 last:border-0" data-testid="activity-item" data-type={item.type} data-direction={out ? "out" : "in"}>
     <button
      type="button"
      onClick={(e) => onOpen?.(item, e.currentTarget)}
      aria-haspopup="dialog"
      aria-label={`${t.receipt.open}: ${name}, ${signOf(item)}${amount}, ${when}`}
      className="flex w-full items-center gap-3 rounded-sm py-3 text-left hover:bg-bg-elevated/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-blue"
      data-testid="activity-open"
     >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center">
        {byAgent(item) ? (
          // The orb in its own colors (not the sent/received tone); the sign and amount carry the direction.
          <NiaOrb title={t.activity.agent} className="h-9 w-9" data-testid="activity-agent" />
        ) : (
          <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-bg-elevated ${tone}`}>
            <Arrow className="h-4 w-4" role="img" aria-label={direction} />
          </span>
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-text-primary" data-testid="activity-name">
          {name}
        </p>
        <p className="truncate text-xs text-text-muted" data-testid="activity-when">
          {when}
        </p>
      </div>
      <Mono className={`shrink-0 text-sm ${tone}`} data-testid="activity-amount">
        {signOf(item)}
        {amount}
      </Mono>
     </button>
    </li>
  );
}

export function ActivityList({ items, decimals, session, ownKey }: { items: readonly ActivityItem[]; decimals: Decimals; session: Session; ownKey: string | null }) {
  // The encrypted local cache only: names show without the charges session and never prompt.
  const contacts = useContacts(session, { sync: false });
  const book = useNameBook(contacts.contacts, items);
  const [open, setOpen] = useState<TransferItem | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const close = useCallback(() => {
    setOpen(null);
    // Back to the row that opened the receipt.
    setTimeout(() => trigger.current?.focus(), 0);
  }, []);
  return (
    <>
      <ul>
        {items.map((item, i) => (
          <ActivityRow
            key={`${item.signature}-${i}`}
            item={item}
            decimals={decimals}
            book={book}
            onOpen={(it, el) => {
              trigger.current = el;
              setOpen(it);
            }}
          />
        ))}
      </ul>
      {open ? <ReceiptDialog item={open} wallet={session.wallet.toBase58()} ownKey={ownKey} book={book} decimals={decimals} onClose={close} /> : null}
    </>
  );
}
