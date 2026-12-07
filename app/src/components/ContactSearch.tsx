"use client";

// Pay's contact search: an ARIA combobox (input + listbox) that filters the contacts while the user
// types (lib/contact-search.ts). A payment key typed in full that is not a contact is looked up
// on-chain and offered as one more option. The list floats over the page (position: absolute): taking
// it out of the flow when it closes would move the button under the field between a click's mouse
// down (which blurs the field) and its mouse up, and the click would be lost. Keyboard: Up/Down move, Enter chooses, Escape closes;
// the options are announced through aria-activedescendant and a polite live region.
import { useEffect, useId, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { resolveAlias } from "@/lib/chain";
import { filterContacts, keyToResolve } from "@/lib/contact-search";
import type { ContactFields } from "@/lib/contacts";
import { useI18n } from "./providers";
import { Input, short } from "./ui";

type Option = { kind: "contact"; contact: ContactFields } | { kind: "key"; handle: string; wallet: PublicKey };
type Lookup = { handle: string; state: "found"; wallet: PublicKey } | { handle: string; state: "none" };

export function ContactSearch({
  contacts,
  value,
  onChange,
  onPickContact,
  onPickKey,
}: {
  contacts: readonly ContactFields[];
  value: string;
  onChange: (v: string) => void;
  onPickContact: (c: ContactFields) => void;
  onPickKey: (handle: string, wallet: PublicKey) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [lookup, setLookup] = useState<Lookup | null>(null);

  const handle = keyToResolve(contacts, value);
  // Resolve a complete payment key that is not a contact, after the typing pauses.
  useEffect(() => {
    if (!handle) return;
    let live = true;
    const timer = setTimeout(() => {
      resolveAlias(handle).then(
        (a) => live && setLookup(a ? { handle, state: "found", wallet: a.wallet } : { handle, state: "none" }),
        () => live && setLookup({ handle, state: "none" }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [handle]);
  const current = handle && lookup?.handle === handle ? lookup : null;

  const options: Option[] = filterContacts(contacts, value).map((contact) => ({ kind: "contact", contact }));
  if (current?.state === "found") options.push({ kind: "key", handle: current.handle, wallet: current.wallet });
  const activeIndex = active >= 0 && active < options.length ? active : -1;
  const optionId = (i: number) => `${id}-opt-${i}`;

  function pick(o: Option) {
    setOpen(false);
    setActive(-1);
    if (o.kind === "contact") onPickContact(o.contact);
    else onPickKey(o.handle, o.wallet);
  }

  const status = handle && !current ? t.pay.searchResolving : current?.state === "none" ? t.pay.searchNoKey : t.pay.searchCount(options.length);

  return (
    <div
      className="relative space-y-1.5"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label htmlFor={`${id}-input`} className="block text-sm text-text-secondary">
        {t.pay.searchLabel}
      </label>
      <Input
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-describedby={`${id}-help`}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (options.length === 0) return;
            e.preventDefault();
            setOpen(true);
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive(activeIndex === -1 ? (step === 1 ? 0 : options.length - 1) : (activeIndex + step + options.length) % options.length);
          } else if (e.key === "Enter" && open && activeIndex >= 0) {
            e.preventDefault();
            pick(options[activeIndex]!);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            setOpen(false);
            setActive(-1);
          }
        }}
        placeholder={t.pay.aliasPlaceholder}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        data-testid="pay-alias"
      />
      <p id={`${id}-help`} className="text-xs text-text-muted">
        {t.pay.searchHelp}
      </p>
      <ul
        id={listId}
        role="listbox"
        aria-label={t.pay.searchLabel}
        hidden={!(open && options.length > 0)}
        className="absolute left-0 right-0 z-10 max-h-64 overflow-auto rounded-md border border-border bg-bg-elevated shadow-lg"
        data-testid="pay-search-list"
      >
        {options.map((o, i) => (
          <li
            key={o.kind === "contact" ? o.contact.id : `key:${o.handle}`}
            id={optionId(i)}
            role="option"
            aria-selected={i === activeIndex}
            // mousedown (not click) so the input keeps focus and the blur handler does not close the list first.
            onMouseDown={(e) => {
              e.preventDefault();
              pick(o);
            }}
            onMouseEnter={() => setActive(i)}
            className={`cursor-pointer px-3 py-2 text-sm ${i === activeIndex ? "bg-bg-surface" : ""}`}
            data-testid="pay-search-option"
            data-kind={o.kind}
          >
            {o.kind === "contact" ? (
              <>
                <span className="block text-text-primary">{o.contact.name}</span>
                <span className="block font-mono text-xs text-text-muted">
                  {o.contact.kind === "alias" ? `@${o.contact.target} · ${short(o.contact.address)}` : short(o.contact.address)}
                </span>
              </>
            ) : (
              <>
                <span className="block font-mono text-text-primary">@{o.handle}</span>
                <span className="block text-xs text-text-muted">
                  {t.pay.searchKeyOption} · <span className="font-mono">{short(o.wallet.toBase58())}</span>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <p role="status" aria-live="polite" className="sr-only" data-testid="pay-search-status">
        {open || value ? status : ""}
      </p>
      {current?.state === "none" ? <p className="text-xs text-warning">{t.pay.searchNoKey}</p> : null}
    </div>
  );
}
