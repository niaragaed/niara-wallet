// The language of a request on the server: the `niara_lang` cookie, else English. NEVER Accept-Language.
import { langFromCookieHeader, type Lang } from "../lang.ts";

export function requestLang(headers: Headers): Lang {
  return langFromCookieHeader(headers.get("cookie"));
}
