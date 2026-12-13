"use client";

// Permanent testnet banner + header with navigation, language switch and the
// connected wallet. The banner is not dismissible.
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FlaskConical, LogOut } from "lucide-react";
import { useI18n, useSession, type Lang } from "./providers";
import { NiaOrb } from "./icons/NiaOrb";
import { short } from "./ui";

export function TestnetBanner() {
  const { t } = useI18n();
  const { session } = useSession();
  return (
    <div role="status" data-testid="testnet-banner" className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs sm:text-sm">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="flex items-center gap-2 text-text-secondary">
          <FlaskConical className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="font-semibold tracking-wide text-warning">{t.testnet.label}</span>
          <span className="hidden sm:inline">— {t.testnet.text}</span>
        </p>
        <p className="text-text-secondary">
          Solana devnet
          {session ? (
            <>
              {" · "}
              <span className="font-mono tabular-nums text-text-primary">{short(session.wallet.toBase58())}</span>
            </>
          ) : null}
        </p>
      </div>
    </div>
  );
}

function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  return (
    <div role="group" aria-label={t.common.language} className="flex overflow-hidden rounded-md border border-border text-xs">
      {(["en", "pt"] as Lang[]).map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          className={`px-2 py-1 uppercase ${lang === l ? "bg-bg-elevated text-text-primary" : "text-text-muted hover:text-text-primary"}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

export function Shell() {
  const { t } = useI18n();
  const { session, signOut } = useSession();
  const path = usePathname();
  const links: { href: string; label: string; also?: string[] }[] = [
    { href: "/", label: t.nav.home },
    { href: "/pay", label: t.nav.pay },
    // Charges is a sub-area of Receive (ReceiveTabs); contacts live inside Pay (W7).
    { href: "/receive", label: t.nav.receive, also: ["/charges"] },
    { href: "/cards", label: t.nav.cards },
    { href: "/agents", label: t.nav.agents },
    { href: "/settings", label: t.nav.settings },
  ];
  return (
    <>
      <TestnetBanner />
      <header className="border-b border-border bg-bg-surface/80 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2">
            <Image src="/niara-mark.png" alt="Niara" width={36} height={30} priority className="h-[26px] w-auto" />
            <span className="font-display text-base tracking-widest text-text-primary">NIARA</span>
            <span className="text-sm text-text-muted">Wallet</span>
          </Link>
          <div className="flex items-center gap-3">
            <LangSwitch />
            {session ? (
              <button
                type="button"
                onClick={signOut}
                className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-primary"
                title={t.nav.signOut}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{t.nav.signOut}</span>
              </button>
            ) : null}
          </div>
          {session ? (
            <nav aria-label={t.nav.mainAriaLabel} className="w-full">
              <ul className="flex gap-1 overflow-x-auto">
                {links.map((l) => {
                  const active = l.href === "/" ? path === "/" : [l.href, ...(l.also ?? [])].some((h) => path.startsWith(h));
                  return (
                    <li key={l.href}>
                      <Link
                        href={l.href}
                        aria-current={active ? "page" : undefined}
                        data-testid={`nav-${l.href === "/" ? "home" : l.href.slice(1)}`}
                        className={`block rounded-md px-3 py-1.5 text-sm ${
                          active ? "bg-bg-elevated text-text-primary" : "text-text-secondary hover:text-text-primary"
                        }`}
                      >
                        {l.href === "/agents" ? (
                          <span className="inline-flex items-center gap-1.5">
                            <NiaOrb title={t.activity.agent} className="h-6 w-6 shrink-0" data-testid="nav-agents-orb" />
                            {l.label}
                          </span>
                        ) : (
                          l.label
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          ) : null}
        </div>
      </header>
    </>
  );
}
