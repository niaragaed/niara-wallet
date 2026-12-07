// The ecosystem language rule: on a first visit the language is ENGLISH, whatever the browser's
// language (Accept-Language and navigator.language are never used to choose). The user may switch;
// the choice is kept in a first-party cookie, `niara_lang`, that the server reads, so server
// rendering uses it with no flash. It lasts one year (until the user clears browsing data), is
// SameSite=Lax and Secure, and is readable by the page (the switch writes it from the browser).
// More languages will be added to LANGS later.

export const LANGS = ["en", "pt"] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = "en";
export const LANG_COOKIE = "niara_lang";
/** One year, in seconds. */
export const LANG_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** The language a cookie value names; anything else (missing, unknown, tampered) is English. */
export function parseLang(value: string | null | undefined): Lang {
  return (LANGS as readonly string[]).includes(value ?? "") ? (value as Lang) : DEFAULT_LANG;
}

/** The language from a `Cookie` request header (or `document.cookie`): the `niara_lang` cookie, else English. */
export function langFromCookieHeader(header: string | null | undefined): Lang {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === LANG_COOKIE) return parseLang(part.slice(eq + 1).trim());
  }
  return DEFAULT_LANG;
}

/** Is there a `niara_lang` cookie at all (a choice was made)? */
export function hasLangCookie(header: string | null | undefined): boolean {
  return (header ?? "").split(";").some((p) => p.trim().startsWith(`${LANG_COOKIE}=`));
}

/** The cookie string for `document.cookie` that stores the choice for a year: first-party, Lax, Secure, whole site. */
export function langCookie(lang: Lang): string {
  return `${LANG_COOKIE}=${lang}; Max-Age=${LANG_COOKIE_MAX_AGE}; Path=/; SameSite=Lax; Secure`;
}

/** The `lang` attribute of <html> for a language. */
export function htmlLang(lang: Lang): string {
  return lang === "pt" ? "pt-BR" : "en";
}
