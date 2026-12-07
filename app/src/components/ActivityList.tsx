"use client";

// The activity list on Home. A transfer row shows who the other side is (the contact's nickname, else
// the payment key, else the short address: lib/display-name.ts), the date and time in the user's
// locale, and the amount with its sign and colour (+ received, − sent). Direction is shown by the
// arrow icon, never by a word. A transfer an AI agent executed carries the Nia-Orb instead of the
// arrow. System events (charges session opened, agent limits updated, ...) keep their descriptive
// titles.
import { useEffect, useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Sparkles } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { SOL_DECIMALS } from "@/lib/config";
import { formatAsset } from "@/lib/currencies";
import { aliasesOf } from "@/lib/chain";
import type { ActivityItem } from "@/lib/activity";
import { byAgent, isOutgoing, isTransfer, signOf } from "@/lib/activity-view";
import { EMPTY_BOOK, displayName, formatWhen, type NameBook } from "@/lib/display-name";
import { browserStore, loadLocalContacts } from "@/lib/local-contacts";
import { NiaOrb } from "./icons/NiaOrb";
import { useI18n } from "./providers";
import { Mono, short } from "./ui";

/** Decimals by mint, read from the mint accounts (the Home balances read every allowlisted one). */
export type Decimals = ReadonlyMap<string, number>;

/**
 * SOL; an allowlisted currency with its symbol (US$, €, R$) and the mint's decimals; any other token
 * in base units with its short address (never named as a currency).
 */
export function amountText(mint: PublicKey | null, amount: bigint, decimals: Decimals, lang: "en" | "pt"): string {
  if (mint === null) return formatAsset(amount, SOL_DECIMALS, null, lang);
  const d = decimals.get(mint.toBase58());
  return d !== undefined ? formatAsset(amount, d, mint, lang) : `${amount} ${short(mint.toBase58())}`;
}

/** The contacts on this device plus the payment keys of the counterparties on screen (looked up a few at a time). */
export function useNameBook(wallet: string, items: readonly ActivityItem[] | null): NameBook {
  const [contacts, setContacts] = useState<NameBook["contacts"]>([]);
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const counterparties = useMemo(() => {
    const seen = new Set<string>();
    for (const i of items ?? []) if (isTransfer(i) && i.counterparty) seen.add(i.counterparty.toBase58());
    return [...seen].slice(0, 12);
  }, [items]);

  useEffect(() => {
    const id = setTimeout(() => {
      const store = browserStore();
      setContacts(store ? loadLocalContacts(store, wallet) : []);
    }, 0);
    return () => clearTimeout(id);
  }, [wallet, items]);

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

export function ActivityRow({ item, decimals, book }: { item: ActivityItem; decimals: Decimals; book: NameBook }) {
  const { t, lang } = useI18n();
  const when = formatWhen(item.time);
  if (!isTransfer(item)) {
    // A system event: its descriptive title, with the date and time.
    const title = item.type === "action" ? t.activity.actions[item.kind] : t.activity.created;
    return (
      <li className="flex items-center gap-3 border-b border-border/60 py-3 last:border-0" data-testid="activity-item" data-type={item.type}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-elevated">
          <Sparkles className="h-4 w-4 text-accent-violet" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-text-primary">{title}</p>
          <p className="truncate text-xs text-text-muted">{when}</p>
        </div>
      </li>
    );
  }
  const out = isOutgoing(item);
  const name = item.counterparty ? displayName(item.counterparty.toBase58(), book).text : t.activity.unknownSender;
  const tone = out ? "text-negative" : "text-positive";
  const direction = out ? t.activity.sent : t.activity.received;
  const Arrow = out ? ArrowUpRight : ArrowDownLeft;
  return (
    <li className="flex items-center gap-3 border-b border-border/60 py-3 last:border-0" data-testid="activity-item" data-type={item.type} data-direction={out ? "out" : "in"}>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-elevated ${tone}`}>
        {byAgent(item) ? (
          <NiaOrb title={t.activity.agent} className="h-4 w-4" data-testid="activity-agent" />
        ) : (
          <Arrow className="h-4 w-4" role="img" aria-label={direction} />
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
        {amountText(item.mint, item.amount, decimals, lang)}
      </Mono>
    </li>
  );
}

export function ActivityList({ items, decimals, wallet }: { items: readonly ActivityItem[]; decimals: Decimals; wallet: string }) {
  const book = useNameBook(wallet, items);
  return (
    <ul>
      {items.map((item, i) => (
        <ActivityRow key={`${item.signature}-${i}`} item={item} decimals={decimals} book={book} />
      ))}
    </ul>
  );
}
