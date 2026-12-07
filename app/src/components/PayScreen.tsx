"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AtSign, ClipboardPaste, ScanLine, Users } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { SOL_DECIMALS } from "@/lib/config";
import { chargeCurrencies, currencyOfCode, currencyOfMint, formatAsset, type CurrencyCode } from "@/lib/currencies";
import { aliasesOf, fetchBalances, fetchMint, resolveAlias, connection, type TokenMeta } from "@/lib/chain";
import { errorText } from "@/lib/error-text";
import { associatedTokenAddress, decodeTokenAccount } from "@/lib/spl";
import { normalizeHandle, type WalletAction } from "@/lib/niara";
import { NeedsApproval, runOwnerAction, tokenTransferPlan } from "@/lib/owner";
import { parseSolanaPayUrl, SolanaPayError, type TransferRequest } from "@/lib/solana-pay";
import { PAY_ORIGIN } from "@/lib/pay-request";
import { chargeBlock, paidSignatureOf, referenceMisused, type RefState } from "@/lib/approval-gate";
import { verifyPayment } from "@/lib/payment-proof";
import { ChargesApiError, fetchContacts, fetchPublicCharge, openChargesSession } from "@/lib/charges-client";
import { contactCheck, type Contact, type ContactFields } from "@/lib/contacts";
import { browserStore, addLocalContact, findContact, loadLocalContacts, validateNickname, type LocalContact } from "@/lib/local-contacts";
import { chargeState } from "@/lib/charge-chain";
import { formatUnits, toBaseUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { QrScanner } from "./qr";
import { AliasWarningNotice } from "./AliasWarning";
import { ContactSearch } from "./ContactSearch";
import { CosignPanel } from "./share";
import { Button, Card, Input, Mono, Notice, PageTitle, Row, TxLink, short } from "./ui";

type Tab = "scan" | "paste" | "alias" | "contact";

interface Draft {
  request: TransferRequest;
  /** Payment key the user typed, or the recipient's own key if it has one. */
  recipientAlias: string | null;
  token: TokenMeta | null; // null = SOL
  /** Amount fixed by the link (base units), if any. */
  fixedAmount: bigint | null;
  /** The saved contact this payment goes to (its name is the owner's own label). */
  contactName?: string;
  /** The payment key was typed (or picked as one) rather than a link or a saved contact: it can be added to the contacts. */
  viaPaymentKey: boolean;
}

function symbolOf(token: TokenMeta | null): string {
  if (!token) return "SOL";
  return currencyOfMint(token.mint)?.code ?? short(token.mint.toBase58());
}

/** An amount of the draft's asset: money for an allowlisted currency ("US$ 12.50 USDC"), else "1.5 SOL". */
function amountText(units: bigint, decimals: number, token: TokenMeta | null, lang: "en" | "pt"): string {
  return formatAsset(units, decimals, token ? token.mint : null, lang);
}

/** SOL, or the mint of an allowlisted currency (lib/currencies.ts). */
function assetMint(asset: CurrencyCode | "SOL") {
  return asset === "SOL" ? undefined : currencyOfCode(asset)?.mint;
}

/** The assets a payment to a payment key or contact can be in: the allowlisted currencies (USDT and USDC first), then SOL. */
const assetOptions = [
  ...chargeCurrencies().map((c) => (
    <option key={c.code} value={c.code}>
      {c.code}
    </option>
  )),
  <option key="SOL" value="SOL">
    SOL
  </option>,
];

export function PayScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<Tab>("paste");
  const [link, setLink] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [aliasAsset, setAliasAsset] = useState<CurrencyCode | "SOL">("USDT");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [amountInput, setAmountInput] = useState("");
  const [balance, setBalance] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [recheck, setRecheck] = useState(0);
  /** The owner's verified contacts (null: not loaded; "session": the charges session must be opened first). */
  const [contacts, setContacts] = useState<Contact[] | "session" | null>(null);
  const [contactId, setContactId] = useState("");
  const [contactAsset, setContactAsset] = useState<CurrencyCode | "SOL">("USDT");
  /** Contacts kept on this device (lib/local-contacts.ts). */
  const [localContacts, setLocalContacts] = useState<LocalContact[]>([]);
  const [addToContacts, setAddToContacts] = useState(true);
  const [nickname, setNickname] = useState("");
  const [contactSaved, setContactSaved] = useState<{ ok: boolean; name?: string } | null>(null);
  const [contactBlocked, setContactBlocked] = useState<"alias-changed" | "alias-gone" | null>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      const store = browserStore();
      setLocalContacts(store ? loadLocalContacts(store, session.wallet.toBase58()) : []);
    }, 0);
    return () => clearTimeout(id);
  }, [session.wallet]);

  /** What the search offers: the contacts on this device, and the synced ones once they are loaded. */
  const searchable: ContactFields[] = useMemo(() => {
    const synced = Array.isArray(contacts) ? contacts : [];
    const seen = new Set(localContacts.map((c) => `${c.kind}:${c.target}`));
    return [...localContacts, ...synced.filter((c) => !seen.has(`${c.kind}:${c.target}`))];
  }, [localContacts, contacts]);

  // A charge carries a reference AND a fixed amount. A Niara charge lives on-chain: the charge
  // account says whether it is open, and its closing event whether it was paid or cancelled (fails
  // closed). An open charge must match the link exactly and is paid with PayCharge, which closes it.
  // A reference with no on-chain charge is an old Niara charge (never payable) when the list knows
  // it, otherwise an ordinary Solana Pay request from elsewhere (the shared paid rule then applies).
  // A link that fixes no amount is not a charge, so no "already paid" check applies.
  const reference = useMemo(() => (draft && draft.fixedAmount !== null ? (draft.request.references[0] ?? null) : null), [draft]);
  const lookupKey = `${reference?.toBase58() ?? ""}:${recheck}`;
  const [lookup, setLookup] = useState<{ key: string; value: RefState } | null>(null);
  const current = lookup && lookup.key === lookupKey ? lookup : null;
  const ref: RefState = !reference ? { kind: "na" } : current ? current.value : { kind: "checking" };
  useEffect(() => {
    if (!reference) return;
    let live = true;
    const d = draft!;
    (async (): Promise<{ value: RefState }> => {
      const s = await chargeState(connection(), d.request.recipient, reference);
      if (s.state === "open") {
        const matches = s.amount === d.fixedAmount && !!d.token && s.mint.equals(d.token.mint);
        return { value: matches ? { kind: "charge", rentPayer: s.rentPayer } : { kind: "record-invalid" } };
      }
      if (s.state === "paid") return { value: { kind: "result", state: "paid", signature: s.signature, payments: [], invalid: [] } };
      if (s.state === "revoked") return { value: { kind: "cancelled" } };
      if (await fetchPublicCharge(reference)) return { value: { kind: "old-charge" } };
      const v = await verifyPayment(connection(), {
        reference,
        recipient: d.request.recipient,
        asset: d.token ? { kind: "token", mint: d.token.mint, tokenProgram: d.token.tokenProgram } : { kind: "sol" },
        amount: d.fixedAmount,
      });
      return { value: { kind: "result", ...v } };
    })().then(
      (r) => live && setLookup({ key: lookupKey, ...r }),
      () => live && setLookup({ key: lookupKey, value: { kind: "error" } }),
    );
    return () => {
      live = false;
    };
  }, [reference, lookupKey, draft]);
  const block = chargeBlock(ref);
  const paidSignature = paidSignatureOf(ref);

  const openRequest = useCallback(
    async (request: TransferRequest, typedAlias: string | null, contactName?: string) => {
      setError(null);
      setSent(null);
      try {
        if (request.references.length > 1) throw new Error(t.pay.multipleReferences);
        if (request.recipient.equals(session.wallet)) throw new Error(t.pay.selfPayment);
        let token: TokenMeta | null = null;
        if (request.splToken) {
          try {
            token = await fetchMint(request.splToken);
          } catch {
            throw new Error(t.pay.unsupportedToken);
          }
        }
        const decimals = token ? token.decimals : SOL_DECIMALS;
        const fixedAmount = request.amount !== undefined ? toBaseUnits(request.amount, decimals) : null;
        const recipientAlias = typedAlias ?? (await aliasesOf(request.recipient).catch(() => []))[0]?.handle ?? null;
        setDraft({ request, recipientAlias, token, fixedAmount, contactName, viaPaymentKey: typedAlias !== null && contactName === undefined });
        setAmountInput("");
        setAddToContacts(true);
        setNickname("");
        setContactSaved(null);
      } catch (e) {
        setError(errorText(e, t));
      }
    },
    [session.wallet, t],
  );

  // /c/<reference> (a charge's short link, no expiry) opens /pay?charge=<reference>: the wallet,
  // label and message come from the list, the amount and token from the chain (the lookup above then
  // checks the open charge again).
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get("charge");
    if (!ref) return;
    let live = true;
    fetchPublicCharge(ref)
      .then(async (found) => {
        if (!live) return;
        if (!found) {
          setError(t.pay.invalidLink);
          return;
        }
        const c = found.charge;
        if (c.old) {
          setError(t.pay.oldChargeText);
          return;
        }
        const s = await chargeState(connection(), new PublicKey(c.wallet), new PublicKey(c.reference));
        if (!live) return;
        if (s.state === "none") {
          setError(t.pay.invalidLink);
          return;
        }
        const token = await fetchMint(s.mint);
        openRequest(
          {
            recipient: new PublicKey(c.wallet),
            amount: formatUnits(s.amount, token.decimals).replace(/,/g, ""),
            splToken: s.mint,
            references: [new PublicKey(c.reference)],
            label: c.label || undefined,
            message: c.message || undefined,
          },
          null,
        );
      })
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [openRequest, t]);

  const loadContacts = useCallback(async () => {
    try {
      setContacts(await fetchContacts(session, connection()));
    } catch (e) {
      if (e instanceof ChargesApiError && e.status === 401) setContacts("session");
      else setError(errorText(e, t));
    }
  }, [session, t]);

  // /pay?contact=<id> (from Contacts) opens the Contact tab with that contact chosen.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("contact");
    if (!id) return;
    const timer = setTimeout(() => {
      setTab("contact");
      setContactId(id);
      void loadContacts();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadContacts]);

  /**
   * Pays a saved contact. A payment-key contact is resolved again now: if the key points to another
   * address than when it was saved (or to none), payment is blocked (contactCheck).
   */
  async function payContact(c: ContactFields, asset: CurrencyCode | "SOL" = contactAsset) {
    setError(null);
    setContactBlocked(null);
    if (c.kind === "alias") {
      let resolved: PublicKey | null = null;
      try {
        resolved = (await resolveAlias(c.target))?.wallet ?? null;
      } catch (e) {
        setError(errorText(e, t));
        return;
      }
      const verdict = contactCheck(c, resolved);
      if (verdict !== "ok") {
        setContactBlocked(verdict);
        return;
      }
    }
    await openRequest({ recipient: new PublicKey(c.address), references: [], splToken: assetMint(asset) }, c.kind === "alias" ? c.target : null, c.name);
  }

  function readLink(text: string) {
    try {
      // Transaction requests: only Niara's own /api/pay (production, or this app's origin in development).
      openRequest(parseSolanaPayUrl(text, [PAY_ORIGIN, window.location.origin]), null);
    } catch (e) {
      if (e instanceof SolanaPayError) {
        setError(e.code === "transaction-request" ? t.pay.transactionRequest : t.pay.invalidLink);
      } else setError(t.pay.invalidLink);
    }
  }

  const onScan = useCallback((text: string) => {
    setTab("paste");
    setLink(text);
    readLink(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onCameraError = useCallback(() => setCameraFailed(true), []);

  async function findAlias() {
    setError(null);
    setContactBlocked(null);
    let handle: string;
    try {
      handle = normalizeHandle(aliasInput.trim().replace(/^@/, ""));
    } catch {
      setError(t.onboarding.aliasInvalid);
      return;
    }
    const a = await resolveAlias(handle).catch(() => null);
    if (!a) {
      setError(t.pay.aliasNotFound);
      return;
    }
    openRequest({ recipient: a.wallet, references: [], splToken: assetMint(aliasAsset) }, handle);
  }

  // Balance of the asset being paid.
  useEffect(() => {
    if (!draft) return;
    let live = true;
    (async () => {
      if (draft.token) {
        const ata = associatedTokenAddress(session.wallet, draft.token.mint, draft.token.tokenProgram);
        const info = await connection().getAccountInfo(ata);
        if (live) setBalance(info ? decodeTokenAccount(info.data).amount : 0n);
      } else {
        const b = await fetchBalances(session.wallet);
        if (live) setBalance(b.lamports > b.rentReserve ? b.lamports - b.rentReserve : 0n);
      }
    })().catch(() => live && setBalance(null));
    return () => {
      live = false;
    };
  }, [draft, session.wallet]);

  const decimals = draft ? (draft.token ? draft.token.decimals : SOL_DECIMALS) : 0;
  let amount: bigint | null = draft?.fixedAmount ?? null;
  if (draft && draft.fixedAmount === null && amountInput.trim() !== "") {
    try {
      amount = toBaseUnits(amountInput.replace(",", "."), decimals);
    } catch {
      amount = null;
    }
  }
  const insufficient = amount !== null && balance !== null && amount > balance;

  /** Offered only for a payment key that is not a contact yet; the box is ticked by default. */
  const canAddContact = !!draft && draft.viaPaymentKey && !!draft.recipientAlias && !findContact(localContacts, { address: draft.request.recipient.toBase58(), handle: draft.recipientAlias });
  let nicknameOk = true;
  if (nickname.trim()) {
    try {
      validateNickname(nickname);
    } catch {
      nicknameOk = false;
    }
  }

  /** After a payment that went through: the contact is saved on this device (never blocks or fails the payment). */
  function saveContactAfterPayment() {
    if (!draft || !canAddContact || !addToContacts || !nicknameOk || !draft.recipientAlias) return;
    const store = browserStore();
    const wallet = session.wallet.toBase58();
    const saved = store ? addLocalContact(store, wallet, { kind: "alias", handle: draft.recipientAlias, address: draft.request.recipient, nickname }, Math.floor(Date.now() / 1000)) : null;
    setContactSaved(saved ? { ok: true, name: saved.name } : { ok: false });
    if (store) setLocalContacts(loadLocalContacts(store, wallet));
  }

  async function pay() {
    if (!draft || amount === null || amount <= 0n) return;
    setBusy(true);
    setError(null);
    setPending(null);
    try {
      const reference = draft.request.references[0] ?? null;
      const recipient: PublicKey = draft.request.recipient;
      let sig: string;
      if (ref.kind === "charge" && draft.token && reference) {
        // An open on-chain charge: PayCharge pays it exactly and closes it (a second payment fails on-chain).
        const plan = await tokenTransferPlan(session.wallet, recipient, draft.token.mint);
        const action: WalletAction = { kind: "payCharge", recipient, reference, mint: draft.token.mint, amount };
        sig = await runOwnerAction(session, action, { accounts: { ...plan.accounts, rentPayer: ref.rentPayer }, before: plan.before });
      } else if (draft.token) {
        const plan = await tokenTransferPlan(session.wallet, recipient, draft.token.mint);
        const action: WalletAction = {
          kind: "transferToken",
          mint: draft.token.mint,
          recipient,
          amount,
          decimals: draft.token.decimals,
          reference,
        };
        sig = await runOwnerAction(session, action, { accounts: plan.accounts, before: plan.before });
      } else {
        sig = await runOwnerAction(session, { kind: "transferSol", recipient, lamports: amount, reference });
      }
      setSent(sig);
      saveContactAfterPayment();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const tabs: { key: Tab; label: string; icon: typeof ScanLine }[] = [
    { key: "scan", label: t.pay.scan, icon: ScanLine },
    { key: "paste", label: t.pay.paste, icon: ClipboardPaste },
    { key: "alias", label: t.pay.alias, icon: AtSign },
    { key: "contact", label: t.pay.contact, icon: Users },
  ];

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle>{t.pay.title}</PageTitle>

      {!draft ? (
        <Card>
          <div role="tablist" className="mb-5 grid grid-cols-2 gap-1 rounded-md bg-bg-base p-1 sm:grid-cols-4">
            {tabs.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setError(null);
                  setCameraFailed(false);
                  if (key === "contact" && contacts === null) void loadContacts();
                }}
                className={`flex items-center justify-center gap-1.5 rounded-sm px-2 py-2 text-sm ${
                  tab === key ? "bg-bg-elevated text-text-primary" : "text-text-muted hover:text-text-primary"
                }`}
                data-testid={`pay-tab-${key}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>

          {tab === "scan" ? (
            <div className="space-y-3">
              <p className="text-sm text-text-secondary">{t.pay.scanHelp}</p>
              {cameraFailed ? <Notice kind="warning">{t.pay.cameraError}</Notice> : <QrScanner onResult={onScan} onError={onCameraError} />}
            </div>
          ) : null}

          {tab === "paste" ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                readLink(link);
              }}
            >
              <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder={t.pay.pastePlaceholder} className="font-mono text-sm" data-testid="pay-link" />
              <Button type="submit" disabled={!link.trim()} data-testid="pay-link-continue">
                {t.pay.readLink}
              </Button>
            </form>
          ) : null}

          {tab === "alias" ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                findAlias();
              }}
            >
              <div className="grid grid-cols-[1fr_auto] items-start gap-2">
                <ContactSearch
                  contacts={searchable}
                  value={aliasInput}
                  onChange={setAliasInput}
                  onPickContact={(c) => void payContact(c, aliasAsset)}
                  onPickKey={(handle, wallet) => void openRequest({ recipient: wallet, references: [], splToken: assetMint(aliasAsset) }, handle)}
                />
                <select
                  value={aliasAsset}
                  onChange={(e) => setAliasAsset(e.target.value as CurrencyCode | "SOL")}
                  className="mt-7 rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                  aria-label={t.common.token}
                  data-testid="pay-alias-asset"
                >
                  {assetOptions}
                </select>
              </div>
              <Button type="submit" disabled={aliasInput.trim().length < 3} data-testid="pay-alias-find">
                {t.pay.findAlias}
              </Button>
              {contactBlocked ? (
                <Notice kind="error">
                  <span data-testid="pay-contact-blocked" data-reason={contactBlocked}>
                    {contactBlocked === "alias-changed" ? t.pay.contactChanged : t.pay.contactGone}
                  </span>
                </Notice>
              ) : null}
            </form>
          ) : null}

          {tab === "contact" ? (
            <div className="space-y-3">
              {contacts === "session" ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void openChargesSession(session).then(loadContacts, (e) => setError(errorText(e, t)))
                  }
                  data-testid="pay-contacts-open"
                >
                  {t.contacts.open}
                </Button>
              ) : contacts === null ? (
                <p className="text-sm">{t.common.loading}</p>
              ) : contacts.length === 0 ? (
                <p className="text-sm text-text-secondary" data-testid="pay-contacts-empty">{t.pay.contactNone}</p>
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const c = Array.isArray(contacts) ? contacts.find((x) => x.id === contactId) : undefined;
                    if (c) void payContact(c);
                  }}
                >
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <select
                      value={contactId}
                      onChange={(e) => {
                        setContactId(e.target.value);
                        setContactBlocked(null);
                      }}
                      className="rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                      aria-label={t.pay.contactPick}
                      data-testid="pay-contact"
                    >
                      <option value="">{t.pay.contactPick}</option>
                      {contacts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.kind === "alias" ? c.target : short(c.address)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={contactAsset}
                      onChange={(e) => setContactAsset(e.target.value as CurrencyCode | "SOL")}
                      className="rounded-md border border-border bg-bg-base px-3 text-text-primary"
                      aria-label={t.common.token}
                      data-testid="pay-contact-asset"
                    >
                      {assetOptions}
                    </select>
                  </div>
                  <Button type="submit" disabled={!contactId} data-testid="pay-contact-use">
                    {t.pay.contactUse}
                  </Button>
                </form>
              )}
              {contactBlocked ? (
                <Notice kind="error">
                  <span data-testid="pay-contact-blocked" data-reason={contactBlocked}>
                    {contactBlocked === "alias-changed" ? t.pay.contactChanged : t.pay.contactGone}
                  </span>
                </Notice>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <div className="mt-4">
              <Notice kind="error">{error}</Notice>
            </div>
          ) : null}
        </Card>
      ) : (
        <Card title={t.pay.review}>
          <dl>
            <Row label={t.pay.youPay}>
              {draft.fixedAmount !== null ? (
                <Mono className="text-2xl font-semibold" data-testid="pay-amount">
                  {amountText(draft.fixedAmount, decimals, draft.token, lang)}
                </Mono>
              ) : (
                <span className="flex items-center justify-end gap-2">
                  <Input
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="0.00"
                    aria-label={t.pay.enterAmount}
                    className="max-w-40 text-right"
                    data-testid="pay-amount-input"
                  />
                  <span>{symbolOf(draft.token)}</span>
                </span>
              )}
            </Row>
            {draft.contactName ? (
              <Row label={t.pay.contact}>
                <span data-testid="pay-contact-name">{draft.contactName}</span>
              </Row>
            ) : null}
            <Row label={t.pay.to}>
              {draft.recipientAlias ? <span className="block font-mono text-base" data-testid="pay-recipient-alias">{draft.recipientAlias}</span> : null}
              {/* The full address is always shown, next to the alias when there is one. */}
              <Mono className="text-xs break-all" data-testid="pay-recipient">
                {draft.request.recipient.toBase58()}
              </Mono>
            </Row>
            {draft.request.label ? <Row label={t.common.label}>{draft.request.label}</Row> : null}
            {draft.request.message ? <Row label={t.common.message}><span data-testid="pay-message">{draft.request.message}</span></Row> : null}
            {draft.request.memo ? (
              <Row label={t.common.memo}>
                {draft.request.memo}
                <span className="block text-xs text-text-muted">{t.pay.memoNote}</span>
              </Row>
            ) : null}
            {draft.request.references[0] ? (
              <Row label={t.common.reference}>
                <Mono className="text-xs">{draft.request.references[0].toBase58()}</Mono>
              </Row>
            ) : null}
            {balance !== null ? (
              <Row label={t.home.balances}>
                <Mono>
                  {amountText(balance, decimals, draft.token, lang)}
                </Mono>
              </Row>
            ) : null}
          </dl>

          <div className="mt-5 space-y-3">
            <AliasWarningNotice handle={draft.recipientAlias} testId="pay-alias-warning" />
            {draft.fixedAmount === null ? (
              <p className="text-xs text-text-muted" data-testid="pay-no-amount">
                {t.pay.noAmountNote}
              </p>
            ) : null}
            {insufficient ? <Notice kind="warning">{t.pay.insufficient}</Notice> : null}
            {canAddContact && !sent && !pending ? (
              <div className="space-y-2 rounded-md border border-border/60 px-3 py-2.5">
                <label className="flex items-center gap-2 text-sm text-text-primary">
                  <input type="checkbox" checked={addToContacts} onChange={(e) => setAddToContacts(e.target.checked)} className="h-4 w-4 accent-accent-blue" data-testid="pay-add-contact" />
                  {t.pay.addToContacts}
                </label>
                {addToContacts ? (
                  <div className="space-y-1">
                    <label className="block text-xs text-text-secondary" htmlFor="pay-add-contact-name">
                      {t.pay.contactNickname}
                    </label>
                    <Input
                      id="pay-add-contact-name"
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder={draft?.recipientAlias ?? ""}
                      maxLength={32}
                      aria-invalid={!nicknameOk}
                      data-testid="pay-add-contact-name"
                    />
                    <p className={`text-xs ${nicknameOk ? "text-text-muted" : "text-negative"}`}>{nicknameOk ? t.pay.contactNicknameHint : t.pay.contactNicknameBad}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            {sent && contactSaved ? (
              <Notice kind={contactSaved.ok ? "success" : "warning"}>
                <span data-testid="pay-contact-saved">{contactSaved.ok ? t.pay.contactSaved(contactSaved.name ?? "") : t.pay.contactNotSaved}</span>
              </Notice>
            ) : null}
            {error ? <Notice kind="error">{error}</Notice> : null}
            {!sent && block === "paid" && paidSignature ? (
              <Notice kind="warning">
                <span data-testid="pay-already-paid">
                  <strong>{t.common.alreadyPaid}.</strong> {t.pay.alreadyPaidText} <TxLink signature={paidSignature} />
                </span>
              </Notice>
            ) : null}
            {!sent && block === "record-invalid" ? (
              <Notice kind="error">
                <span data-testid="pay-record-invalid">
                  <strong>{t.common.recordInvalid}.</strong> {t.pay.recordInvalidText}
                </span>
              </Notice>
            ) : null}
            {!sent && block === "old-charge" ? (
              <Notice kind="error">
                <span data-testid="pay-old-charge">
                  <strong>{t.common.oldCharge}.</strong> {t.pay.oldChargeText}
                </span>
              </Notice>
            ) : null}
            {!sent && block === "cancelled" ? (
              <Notice kind="error">
                <span data-testid="pay-charge-cancelled">
                  <strong>{t.common.chargeCancelled}.</strong> {t.pay.chargeCancelledText}
                </span>
              </Notice>
            ) : null}
            {!sent && referenceMisused(ref) ? (
              <Notice kind="warning">
                <span data-testid="pay-reference-misused">{t.common.referenceMisused}</span>
              </Notice>
            ) : null}
            {!sent && block === "check-failed" ? (
              <Notice kind="error">
                <span data-testid="pay-ref-error">{t.pay.checkFailed}</span>{" "}
                <Button variant="ghost" onClick={() => setRecheck((n) => n + 1)} data-testid="pay-retry">
                  {t.pay.checkAgain}
                </Button>
              </Notice>
            ) : null}
            {!sent && block === "loading" ? <p className="text-sm text-text-muted">{t.pay.checkingPaid}</p> : null}
            {sent ? (
              <Notice kind="success">
                <span data-testid="pay-sent">{t.pay.paid}</span> · <TxLink signature={sent} />
              </Notice>
            ) : pending ? (
              <CosignPanel pending={pending} />
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button onClick={pay} busy={busy} disabled={amount === null || amount <= 0n || insufficient || block !== null || (canAddContact && addToContacts && !nicknameOk)} data-testid="pay-confirm">
                  {busy ? t.common.signing : t.common.signWithPasskey}
                </Button>
                <Button variant="ghost" onClick={() => setDraft(null)} disabled={busy}>
                  {t.common.cancel}
                </Button>
              </div>
            )}
            {sent || pending ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setDraft(null);
                  setSent(null);
                  setPending(null);
                  setLink("");
                }}
              >
                {t.common.done}
              </Button>
            ) : null}
          </div>
        </Card>
      )}
    </div>
  );
}
