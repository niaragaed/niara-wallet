"use client";

// Pay's contact search: an ARIA combobox (input + listbox) that filters the contacts while the user
// types (lib/contact-search.ts). A payment key typed in full that is not a contact is looked up
// on-chain and offered as one more option.
//
// The list is IN the page flow (it pushes the controls below it down; it never floats over them), so
// it can never cover or swallow a click meant for "Find" or any other control. Because it takes
// space, it must not collapse between a click's pointer down and its click (the control would move
// under the pointer and the click would be lost). So a pointer press outside the component does not
// close it on blur: it closes after that press's click has been delivered. Tab (keyboard) closes it
// on blur at once. Choosing an option works with mouse, touch and pen through `click` (the input
// keeps focus: pointer down is not allowed to move it). Keyboard: Up/Down move, Enter on the
// highlighted option chooses it, Escape closes; choosing closes. The options are announced through
// aria-activedescendant and a polite live region.
import { useEffect, useId, useRef, useState } from "react";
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
  const root = useRef<HTMLDivElement>(null);
  /** A pointer press that started outside the component and has not been clicked through yet. */
  const pressOutside = useRef(false);

  // While open: remember a press outside, and close once its click has been delivered (a timeout
  // after the capture phase, so the clicked control's own handler runs first, on the unmoved layout).
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      pressOutside.current = !root.current?.contains(e.target as Node | null);
    };
    const finish = () => {
      if (!pressOutside.current) return;
      pressOutside.current = false;
      setTimeout(() => setOpen(false), 0);
    };
    const key = () => {
      pressOutside.current = false;
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", finish, true);
    document.addEventListener("pointercancel", finish, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", finish, true);
      document.removeEventListener("pointercancel", finish, true);
    };
  }, [open]);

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
      ref={root}
      className="space-y-1.5"
      onBlur={(e) => {
        // Focus left by keyboard: close now. By a pointer press outside: the press's click closes it.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !pressOutside.current) setOpen(false);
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
        className="max-h-64 overflow-auto rounded-md border border-border bg-bg-elevated"
        data-testid="pay-search-list"
      >
        {options.map((o, i) => (
          <li
            key={o.kind === "contact" ? o.contact.id : `key:${o.handle}`}
            id={optionId(i)}
            role="option"
            aria-selected={i === activeIndex}
            // Pointer down must not move focus off the input; the choice is made on click (mouse, touch, pen).
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(o)}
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
