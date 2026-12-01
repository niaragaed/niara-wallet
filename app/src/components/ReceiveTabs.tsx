"use client";

// The Receive area's sub-navigation: Receive ("Cobrar") and its Charges list ("Cobranças").
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "./providers";

export function ReceiveTabs() {
  const { t } = useI18n();
  const path = usePathname();
  const tabs = [
    { href: "/receive", label: t.nav.receive },
    { href: "/charges", label: t.nav.charges },
  ];
  return (
    <nav aria-label={t.nav.receiveAriaLabel} className="mb-2">
      <ul className="inline-flex gap-1 rounded-md bg-bg-base p-1">
        {tabs.map((tab) => {
          const active = path.startsWith(tab.href);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`block rounded-sm px-3 py-1.5 text-sm ${active ? "bg-bg-elevated text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                data-testid={`receive-tab-${tab.href.slice(1)}`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
