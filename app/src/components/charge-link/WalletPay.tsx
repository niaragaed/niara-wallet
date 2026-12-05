"use client";

// Every way to pay an open charge from /c/<reference>, ordered for this device (lib/wallets/platform.ts):
// connect a wallet in this browser (Wallet Standard; MWA on Android Chrome), open the page in a
// wallet app (browse links), a phone wallet over WalletConnect, the Solana Pay QR, Ledger over USB,
// Trezor, and the Niara Wallet. Rendered only after the browser read the charge on the chain itself.
// Every payment is /api/pay's transaction, unchanged (lib/wallets/pay.ts).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { connection } from "@/lib/chain";
import type { OpenChargeView } from "@/lib/charge-link";
import { BROWSE_NAMES, BROWSE_WALLETS, browseLink } from "@/lib/wallets/browse";
import { PayError, endpointOf, type PayErrorCode, type PayTarget } from "@/lib/wallets/pay";
import { detectPlatform, type PayOption, type Platform } from "@/lib/wallets/platform";
import { connectWallet, disconnectWallet, payWithStandardWallet, watchWallets } from "@/lib/wallets/standard";
import { useI18n } from "../providers";
import { QrCode } from "../qr";
import { Card, Mono, Notice, buttonClass, short } from "../ui";

/** A connected signer: its account, and how it pays /api/pay's transaction. */
interface Signer {
  name: string;
  address: string;
  pay: () => Promise<string>;
  disconnect?: () => Promise<void>;
}

type Phase = { kind: "idle" } | { kind: "busy" } | { kind: "connected"; signer: Signer } | { kind: "paying"; signer: Signer } | { kind: "sent"; signature: string };

const WALLETCONNECT_PROJECT_ID = (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "").trim();

/** Sends the signed /api/pay bytes through /api/rpc (it accepts only a charge payment of that shape). */
const sendRaw = (raw: Buffer) => connection().sendRawTransaction(raw, { preflightCommitment: "confirmed" });

export interface WalletPayProps {
  open: OpenChargeView;
  /** The solana: transaction request (the same string as the owner's QR). */
  requestUrl: string;
  amountText: string;
  alias: string | null;
  /** A Niara session exists in this browser: the Niara Wallet goes first, as in W3. */
  niaraFirst: boolean;
}

export default function WalletPay({ open, requestUrl, amountText, alias, niaraFirst }: WalletPayProps) {
  const { t } = useI18n();
  const c = t.chargeLink;
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<PayErrorCode | null>(null);
  const [detail, setDetail] = useState("");

  const target: PayTarget = useMemo(
    () => ({ endpoint: endpointOf(requestUrl), amount: BigInt(open.amount), reference: new PublicKey(open.reference) }),
    [requestUrl, open.amount, open.reference],
  );

  // MWA (Android Chrome only) registers itself as a Wallet Standard wallet; then discovery.
  useEffect(() => {
    let stop = () => {};
    let live = true;
    const ua = navigator.userAgent;
    void (async () => {
      const first = detectPlatform({ userAgent: ua, webHid: "hid" in navigator, maxTouchPoints: navigator.maxTouchPoints });
      if (first.mwa) {
        const { registerMobileWalletAdapter } = await import("@/lib/wallets/mwa");
        registerMobileWalletAdapter(window.location.origin);
      }
      if (!live) return;
      stop = watchWallets((ws) => {
        setWallets(ws);
        setPlatform(detectPlatform({ userAgent: ua, wallets: ws.length, webHid: "hid" in navigator, maxTouchPoints: navigator.maxTouchPoints }));
      });
    })();
    return () => {
      live = false;
      stop();
    };
  }, []);

  const fail = (e: unknown) => {
    setError(e instanceof PayError ? e.code : "failed");
    setDetail(e instanceof Error ? e.message.slice(0, 200) : "");
    setPhase((p) => (p.kind === "paying" ? { kind: "connected", signer: p.signer } : { kind: "idle" }));
  };

  const connectWith = async (make: () => Promise<Signer>) => {
    setError(null);
    setPhase({ kind: "busy" });
    try {
      setPhase({ kind: "connected", signer: await make() });
    } catch (e) {
      fail(e);
    }
  };

  const standardSigner = async (wallet: Wallet): Promise<Signer> => {
    const account: WalletAccount = await connectWallet(wallet);
    return {
      name: wallet.name,
      address: account.address,
      pay: () => payWithStandardWallet(wallet, account, target, sendRaw),
      disconnect: () => disconnectWallet(wallet),
    };
  };

  const pay = async (signer: Signer) => {
    setError(null);
    setPhase({ kind: "paying", signer });
    try {
      setPhase({ kind: "sent", signature: await signer.pay() });
    } catch (e) {
      fail(e);
    }
  };

  if (!platform) {
    return (
      <p className="flex items-center gap-2 text-sm text-text-secondary">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {c.checking}
      </p>
    );
  }

  const errorNotice = error ? (
    <Notice kind={error === "rejected" ? "warning" : "error"}>
      <span data-testid="charge-link-pay-error" data-code={error} data-detail={detail}>
        {c.errors[error]}
      </span>
    </Notice>
  ) : null;

  // A signer is connected: the chain-read amount and recipient next to the account, then sign.
  if (phase.kind === "connected" || phase.kind === "paying") {
    const s = phase.signer;
    return (
      <Card>
        <p className="mb-3 text-sm font-medium text-text-primary">{c.confirmTitle}</p>
        <dl className="space-y-2 text-sm" data-testid="charge-link-confirm">
          <div className="flex justify-between gap-3">
            <dt className="text-text-muted">{c.title}</dt>
            <dd data-testid="charge-link-confirm-amount">
              <Mono>{amountText}</Mono>
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-text-muted">{c.to}</dt>
            <dd className="text-right font-mono text-xs" data-testid="charge-link-confirm-recipient" title={open.wallet}>
              {alias ? <span className="block text-sm">{alias}</span> : null}
              {short(open.wallet, 6)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-text-muted">{c.yourAccount}</dt>
            <dd className="text-right font-mono text-xs" data-testid="charge-link-confirm-account" title={s.address}>
              <span className="block text-sm">{s.name}</span>
              {short(s.address, 6)}
            </dd>
          </div>
        </dl>
        <div className="mt-4 space-y-3">
          {errorNotice}
          <button type="button" className={`${buttonClass("primary")} w-full`} disabled={phase.kind === "paying"} onClick={() => void pay(s)} data-testid="charge-link-sign">
            {phase.kind === "paying" ? c.waitingWallet : c.signPay}
          </button>
          <button
            type="button"
            className={`${buttonClass("secondary")} w-full`}
            disabled={phase.kind === "paying"}
            onClick={() => {
              void s.disconnect?.();
              setError(null);
              setPhase({ kind: "idle" });
            }}
          >
            {c.switchWallet}
          </button>
        </div>
      </Card>
    );
  }

  if (phase.kind === "sent") {
    return (
      <Notice kind="success">
        <span data-testid="charge-link-sent" data-signature={phase.signature}>
          {c.sent}
        </span>
      </Notice>
    );
  }

  const busy = phase.kind === "busy";
  const order: PayOption[] = niaraFirst ? ["niara", ...platform.order.filter((o) => o !== "niara")] : platform.order;
  const pageUrl = typeof window === "undefined" ? "" : window.location.href;

  const sections: Record<PayOption, ReactNode> = {
    connect: (
      <Section title={c.connectTitle} testId="charge-link-opt-connect">
        {wallets.length === 0 ? (
          <p className="text-sm text-text-muted">{c.connectNone}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {wallets.map((w) => (
              <button key={w.name} type="button" disabled={busy} className={`${buttonClass("secondary")} flex items-center justify-center gap-2`} onClick={() => void connectWith(() => standardSigner(w))} data-testid="charge-link-connect" data-wallet={w.name}>
                {/* eslint-disable-next-line @next/next/no-img-element -- the wallet's own data: icon */}
                {w.icon.startsWith("data:image/") ? <img src={w.icon} alt="" width={20} height={20} /> : null}
                {c.connectWith.replace("{name}", w.name)}
              </button>
            ))}
          </div>
        )}
      </Section>
    ),
    browse: (
      <Section title={c.browseTitle} testId="charge-link-opt-browse">
        <p className="mb-2 text-xs text-text-muted">{c.browseHint}</p>
        <div className="flex flex-col gap-2">
          {BROWSE_WALLETS.map((w) => (
            <a key={w} href={browseLink(w, pageUrl)} className={buttonClass("secondary")} data-testid="charge-link-browse" data-wallet={w}>
              {c.openIn.replace("{name}", BROWSE_NAMES[w])}
            </a>
          ))}
        </div>
      </Section>
    ),
    walletconnect: (
      <Section title={c.wcTitle} testId="charge-link-opt-walletconnect">
        <p className="mb-2 text-xs text-text-muted">{c.wcHint}</p>
        {WALLETCONNECT_PROJECT_ID ? (
          <button
            type="button"
            disabled={busy}
            className={`${buttonClass("secondary")} w-full`}
            data-testid="charge-link-walletconnect"
            onClick={() =>
              void connectWith(async () => {
                const { connectWalletConnect } = await import("@/lib/wallets/walletconnect");
                return connectWalletConnect({ projectId: WALLETCONNECT_PROJECT_ID, origin: window.location.origin, target, send: sendRaw });
              })
            }
          >
            {c.wcButton}
          </button>
        ) : (
          <p className="text-sm text-text-muted" data-testid="charge-link-walletconnect-off">
            {c.wcOff}
          </p>
        )}
      </Section>
    ),
    qr: (
      <Section title={c.qrTitle} testId="charge-link-opt-qr">
        <div className="flex flex-col items-center gap-2 text-center">
          {platform.kind === "qr-first" ? <p className="text-sm text-text-primary">{c.qrFirst}</p> : null}
          <QrCode value={requestUrl} label={c.scan} size={platform.kind === "qr-first" ? 300 : 220} ecl={requestUrl.length > 300 ? "L" : "M"} />
          <p className="text-sm text-text-secondary">{c.scan}</p>
          <a href={requestUrl} className={`${buttonClass("secondary")} w-full`} data-testid="charge-link-pay-other">
            {c.payOther}
          </a>
          <p className="text-xs text-text-muted" data-testid="charge-link-phone-hint">
            {c.phoneHint}
          </p>
        </div>
      </Section>
    ),
    ledger: (
      <Section title={c.ledgerTitle} testId="charge-link-opt-ledger">
        {platform.ledgerUsb ? (
          <>
            <p className="mb-2 text-xs text-text-muted">{c.ledgerHint}</p>
            <button
              type="button"
              disabled={busy}
              className={`${buttonClass("secondary")} w-full`}
              data-testid="charge-link-ledger"
              onClick={() =>
                void connectWith(async () => {
                  const { connectLedger } = await import("@/lib/wallets/hardware");
                  return connectLedger(target, sendRaw);
                })
              }
            >
              {c.ledgerButton}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled className={`${buttonClass("secondary")} w-full opacity-50`} data-testid="charge-link-ledger" aria-describedby="ledger-off">
              {c.ledgerButton}
            </button>
            <p id="ledger-off" className="mt-2 text-xs text-text-muted" data-testid="charge-link-ledger-off">
              {c.ledgerOff}
            </p>
          </>
        )}
      </Section>
    ),
    trezor: (
      <Section title={c.trezorTitle} testId="charge-link-opt-trezor">
        <p className="mb-2 text-xs text-text-muted">{c.trezorHint}</p>
        <button
          type="button"
          disabled={busy}
          className={`${buttonClass("secondary")} w-full`}
          data-testid="charge-link-trezor"
          onClick={() =>
            void connectWith(async () => {
              const { connectTrezor } = await import("@/lib/wallets/hardware");
              return connectTrezor(target, sendRaw, window.location.origin);
            })
          }
        >
          {c.trezorButton}
        </button>
      </Section>
    ),
    niara: (
      <Section title="Niara Wallet" testId="charge-link-opt-niara">
        <Link href={`/pay?charge=${encodeURIComponent(open.reference)}`} className={`${buttonClass("secondary")} w-full`} data-testid="charge-link-pay-niara">
          {c.payNiara}
        </Link>
      </Section>
    ),
  };

  return (
    <Card>
      <p className="mb-1 text-sm font-medium text-text-primary">{c.walletsTitle}</p>
      <p className="mb-1 text-xs text-text-muted" data-testid="charge-link-devnet">
        {c.devnet}
      </p>
      <p className="mb-4 text-xs text-text-muted" data-testid="charge-link-no-devnet">
        {c.noDevnet}
      </p>
      {errorNotice}
      <div className="mt-3 space-y-4" data-testid="charge-link-options" data-platform={platform.kind} data-order={order.join(",")}>
        {order.map((o, i) => (
          <div key={o} data-primary={i === 0} className={i === 0 ? "rounded-md ring-2 ring-accent-blue/70 p-3" : "p-3"}>
            {sections[o]}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={testId}>
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">{title}</p>
      {children}
    </section>
  );
}
