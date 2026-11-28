"use client";

// Language (EN/PT) and the wallet session of this browser.
import { Buffer } from "buffer";
import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { en, type Dictionary } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { clearSession, parseSession, readSessionRaw, saveSession, type Session } from "@/lib/session";

// @solana/web3.js and the program client build instruction data with Buffer.
if (typeof window !== "undefined" && !(window as { Buffer?: unknown }).Buffer) {
  (window as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}

export type Lang = "en" | "pt";
const DICTS: Record<Lang, Dictionary> = { en, pt };
const LANG_KEY = "niara-wallet:lang";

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

// localStorage is an external store: read it with useSyncExternalStore so the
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

function readLang(): string {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "pt") return saved;
  } catch {
    // storage unavailable
  }
  return navigator.language.toLowerCase().startsWith("pt") ? "pt" : "en";
}

export function Providers({ children }: { children: ReactNode }) {
  const langRaw = useSyncExternalStore(subscribe, readLang, () => "en");
  const sessionRaw = useSyncExternalStore(subscribe, readSessionRaw, () => SERVER);
  const lang: Lang = langRaw === "pt" ? "pt" : "en";
  const ready = sessionRaw !== SERVER;
  const session = useMemo(() => (ready ? parseSession(sessionRaw) : null), [ready, sessionRaw]);

  useEffect(() => {
    document.documentElement.lang = lang === "pt" ? "pt-BR" : "en";
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // ignore
    }
    notify();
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
