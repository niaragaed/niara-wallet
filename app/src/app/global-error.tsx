"use client";

// The last-resort error page (the root layout itself failed): it has no providers, so it reads the
// `niara_lang` cookie directly. English on the server render and on a first visit. The error is
// reported, sanitized, to /api/client-error (W7g).
import { useEffect, useSyncExternalStore } from "react";
import { reportClientError } from "@/lib/client-error-report";
import { en } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { htmlLang, langFromCookieHeader, type Lang } from "@/lib/lang";

const subscribe = () => () => {};

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => reportClientError("global-boundary", error), [error]);
  const lang: Lang = useSyncExternalStore(subscribe, () => langFromCookieHeader(document.cookie), () => "en");
  const t = (lang === "pt" ? pt : en).errorPage;
  return (
    <html lang={htmlLang(lang)}>
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#05070e", color: "#a6b0c3", maxWidth: "32rem", margin: "3rem auto", padding: "0 1rem", lineHeight: 1.5 }}>
        <h1 style={{ color: "#f4f6fb", fontSize: "1.25rem" }}>{t.title}</h1>
        <p>{t.text}</p>
        <p>
          <button type="button" onClick={reset} style={{ marginRight: "0.75rem" }}>
            {t.retry}
          </button>
          {/* A plain link on purpose: this page replaces the root layout, so the router may not exist. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/" style={{ color: "#38bdf8" }}>
            {t.home}
          </a>
        </p>
      </body>
    </html>
  );
}
