"use client";

// Language (EN/PT) and the wallet session of this browser.
import { Buffer } from "buffer";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { en, type Dictionary } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { clearSession, loadSession, saveSession, type Session } from "@/lib/session";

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

export function Providers({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>("en");
  const [ready, setReady] = useState(false);
  const [session, setSessionState] = useState<Session | null>(null);

  useEffect(() => {
    let initial: Lang = "en";
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === "en" || saved === "pt") initial = saved;
      else if (navigator.language.toLowerCase().startsWith("pt")) initial = "pt";
    } catch {
      // storage unavailable: keep English
    }
    setLangState(initial);
    setSessionState(loadSession());
    setReady(true);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === "pt" ? "pt-BR" : "en";
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // ignore
    }
  }, []);

  const setSession = useCallback((s: Session) => {
    saveSession(s);
    setSessionState(s);
  }, []);

  const signOut = useCallback(() => {
    clearSession();
    setSessionState(null);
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
