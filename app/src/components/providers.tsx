"use client";

// Language (EN/PT) and the wallet session of this browser.
import { Buffer } from "buffer";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { browserBotIdDeps, refreshBotIdPass } from "@/lib/botid-client";
import { en, type Dictionary } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { hasLangCookie, htmlLang, langCookie, langFromCookieHeader, type Lang } from "@/lib/lang";
import { clearSession, parseSession, readSessionRaw, saveSession, type Session } from "@/lib/session";

// @solana/web3.js and the program client build instruction data with Buffer.
if (typeof window !== "undefined" && !(window as { Buffer?: unknown }).Buffer) {
  (window as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}

export type { Lang };
const DICTS: Record<Lang, Dictionary> = { en, pt };

interface I18n {
  lang: Lang;
  t: Dictionary;
  setLang: (l: Lang) => void;
}

const I18nContext = createContext<I18n>({ lang: "en", t: en, setLang: () => {} });

interface SessionState {
  ready: boolean;
  session: Session | null;
  setSession: (s: Session) => void;
  signOut: () => void;
}

const SessionContext = createContext<SessionState>({ ready: false, session: null, setSession: () => {}, signOut: () => {} });

// The session lives in localStorage, an external store: read it with useSyncExternalStore so the
// server render (no storage) and the first client render agree, then update.
const CHANGE_EVENT = "niara-wallet:storage";
const SERVER = "\u0000server";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}
const notify = () => window.dispatchEvent(new Event(CHANGE_EVENT));

// The language is the `niara_lang` cookie (lib/lang.ts): the server read it for this render and hands
// it in, so the first paint is already in the right language. Switching writes the cookie.
// One-time migration: a choice an earlier version kept in localStorage becomes the cookie.
const LEGACY_LANG_KEY = "niara-wallet:lang";

export function Providers({ children, initialLang }: { children: ReactNode; initialLang: Lang }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const sessionRaw = useSyncExternalStore(subscribe, readSessionRaw, () => SERVER);
  const ready = sessionRaw !== SERVER;
  const session = useMemo(() => (ready ? parseSession(sessionRaw) : null), [ready, sessionRaw]);

  useEffect(() => {
    document.documentElement.lang = htmlLang(lang);
  }, [lang]);

  useEffect(() => {
    // Another tab may have switched the language: follow the cookie when the tab is used again.
    const sync = () => {
      if (hasLangCookie(document.cookie)) setLangState(langFromCookieHeader(document.cookie));
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    const migrate = setTimeout(() => {
      if (hasLangCookie(document.cookie)) return;
      try {
        const old = localStorage.getItem(LEGACY_LANG_KEY);
        if (old === "en" || old === "pt") {
          document.cookie = langCookie(old);
          setLangState(old);
        }
        localStorage.removeItem(LEGACY_LANG_KEY);
      } catch {
        // storage unavailable
      }
    }, 0);
    return () => {
      clearTimeout(migrate);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  useEffect(() => {
    // The BotID pass (lib/botid-client.ts): in the background, never awaited by anything else; with no
    // pass this browser keeps the standard per-IP limits.
    const run = () => {
      if (document.visibilityState === "visible") void refreshBotIdPass(browserBotIdDeps());
    };
    const first = setTimeout(run, 3_000);
    const again = setInterval(run, 5 * 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, []);

  const setLang = useCallback((l: Lang) => {
    document.cookie = langCookie(l);
    setLangState(l);
  }, []);

  const setSession = useCallback((s: Session) => {
    saveSession(s);
    notify();
  }, []);

  const signOut = useCallback(() => {
    clearSession();
    notify();
  }, []);

  const i18n = useMemo(() => ({ lang, t: DICTS[lang], setLang }), [lang, setLang]);
  const sess = useMemo(() => ({ ready, session, setSession, signOut }), [ready, session, setSession, signOut]);

  return (
    <I18nContext.Provider value={i18n}>
      <SessionContext.Provider value={sess}>{children}</SessionContext.Provider>
    </I18nContext.Provider>
  );
}

export const useI18n = () => useContext(I18nContext);
export const useSession = () => useContext(SessionContext);
