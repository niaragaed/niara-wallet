// W6 task 6: the ecosystem language rule. English on a first visit whatever the browser says, the
// user's choice in a first-party cookie (niara_lang, 1 year, Lax, Secure) that the server reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LANG, LANGS, LANG_COOKIE, LANG_COOKIE_MAX_AGE, hasLangCookie, htmlLang, langCookie, langFromCookieHeader, parseLang } from "../src/lib/lang.ts";
import { requestLang } from "../src/lib/server/request-lang.ts";
import { closedPage } from "../src/lib/server/charge-link.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

test("first visit: English, whatever the browser's language", () => {
  assert.equal(DEFAULT_LANG, "en");
  assert.equal(langFromCookieHeader(null), "en");
  assert.equal(langFromCookieHeader(""), "en");
  assert.equal(langFromCookieHeader("theme=dark; other=1"), "en");
  // A Portuguese browser sends Accept-Language: pt-BR and gets English until the user chooses.
  assert.equal(requestLang(new Headers({ "accept-language": "pt-BR,pt;q=0.9", cookie: "theme=dark" })), "en");
  assert.equal(requestLang(new Headers({ "accept-language": "pt-BR" })), "en");
});

test("the choice persists in the niara_lang cookie and the server renders in it", () => {
  assert.equal(LANG_COOKIE, "niara_lang");
  assert.equal(langFromCookieHeader("niara_lang=pt"), "pt");
  assert.equal(langFromCookieHeader("a=1; niara_lang=pt; b=2"), "pt");
  assert.equal(langFromCookieHeader("niara_lang=en"), "en");
  assert.equal(requestLang(new Headers({ cookie: "niara_lang=pt" })), "pt");
  assert.ok(hasLangCookie("a=1; niara_lang=en") && !hasLangCookie("a=1") && !hasLangCookie("xniara_lang=pt"));
  // Round trip: what the switch writes is what the server reads.
  for (const l of LANGS) assert.equal(langFromCookieHeader(langCookie(l).split(";")[0]), l);
});

test("the cookie lasts one year, is first-party on the whole site, SameSite=Lax and Secure", () => {
  const c = langCookie("pt");
  assert.equal(c, "niara_lang=pt; Max-Age=31536000; Path=/; SameSite=Lax; Secure");
  assert.equal(LANG_COOKIE_MAX_AGE, 365 * 24 * 3600);
  assert.doesNotMatch(c, /Domain=/i, "no Domain attribute: first-party, this host only");
});

test("an unknown or tampered value is English, never an injection into the page", () => {
  for (const bad of ["fr", "PT", "pt ", "pt;en", "<script>", "", "undefined", "pt-BR"]) assert.equal(parseLang(bad), "en", bad);
  assert.equal(parseLang(null), "en");
  assert.equal(langFromCookieHeader("niara_lang=fr"), "en");
  assert.equal(langFromCookieHeader("niara_lang=<script>"), "en");
});

test("html lang attribute", () => {
  assert.equal(htmlLang("en"), "en");
  assert.equal(htmlLang("pt"), "pt-BR");
});

test("server pages that are not React (closed charge, short links) follow the cookie language", () => {
  assert.match(closedPage("missing", requestLang(new Headers())).html, /This charge does not exist/);
  assert.match(closedPage("missing", requestLang(new Headers({ cookie: "niara_lang=pt" }))).html, /Esta cobrança não existe/);
  assert.equal(typeof en.shortLink.goneTitle, "string");
  assert.equal(typeof pt.shortLink.goneTitle, "string");
  assert.equal(typeof en.notFound.title, "string");
  assert.equal(typeof pt.errorPage.title, "string");
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?)$/.test(f) ? [p] : [];
  });
}

test("no code chooses the language from Accept-Language or navigator.language", () => {
  const src = new URL("../src", import.meta.url).pathname;
  for (const f of files(src)) {
    const code = readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.doesNotMatch(code, /navigator\.language|accept-language|acceptLanguage/i, f);
  }
});

test("every page goes through the root layout that reads the cookie; the layout and providers use it", () => {
  const layout = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /requestLang\(await headers\(\)\)/);
  assert.match(layout, /<html lang=\{htmlLang\(lang\)\}/);
  assert.match(layout, /<Providers initialLang=\{lang\}>/);
  const providers = readFileSync(new URL("../src/components/providers.tsx", import.meta.url), "utf8");
  assert.match(providers, /document\.cookie = langCookie\(l\)/);
  assert.doesNotMatch(providers, /localStorage\.setItem\(LANG/);
  // Pages that would bypass the layout's language: none defines its own <html> except the last-resort error page and the raw routes.
  const own = files(new URL("../src/app", import.meta.url).pathname).filter((f) => /<html/.test(readFileSync(f, "utf8"))).map((f) => f.replace(src(), ""));
  assert.deepEqual(own.sort(), ["/app/a/[id]/route.ts", "/app/global-error.tsx", "/app/layout.tsx"]);
  for (const f of ["a/[id]/route.ts", "global-error.tsx"]) assert.match(readFileSync(new URL(`../src/app/${f}`, import.meta.url), "utf8"), /requestLang|langFromCookieHeader/);
});
function src() {
  return new URL("../src", import.meta.url).pathname;
}
