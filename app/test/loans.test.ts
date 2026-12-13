// Niara Loans (Empréstimos), task B: the header tab and the honest /loans page (docs/lending-design.md).
// Rule: nothing simulated may look real. The page says the product is under construction and what it
// will do; it shows no number (no rate, amount or balance) and has nothing to press but navigation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { NAV } from "../src/lib/nav.ts";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

test("the header has a Loans / Empréstimos tab, right after Cards", () => {
  assert.deepEqual(
    NAV.map((l) => l.href),
    ["/", "/pay", "/receive", "/cards", "/loans", "/agents", "/settings"],
  );
  assert.equal(en.nav.loans, "Loans");
  assert.equal(pt.nav.loans, "Empréstimos");
  // Every tab has a label in both languages.
  for (const l of NAV) {
    assert.equal(typeof en.nav[l.key], "string", l.key);
    assert.equal(typeof pt.nav[l.key], "string", l.key);
  }
});

test("the Shell renders the tabs from NAV (one list, so the unit test sees what users see)", () => {
  const shell = src("components/Shell.tsx");
  assert.match(shell, /NAV\.map\(/);
  assert.doesNotMatch(shell, /href: "\/(pay|cards|loans|agents|settings)"/);
});

test("the Loans copy shows no number, rate, amount or currency sign, in English and in Portuguese", () => {
  for (const [lang, d] of [["en", en], ["pt", pt]] as const) {
    for (const [key, value] of Object.entries(d.loans)) {
      assert.equal(typeof value, "string", `${lang}.loans.${key}`);
      assert.doesNotMatch(value, /[0-9%$€£¥]/, `${lang}.loans.${key}: "${value}"`);
    }
  }
});

test("the Loans copy says plainly it is under construction and what it will do", () => {
  assert.equal(en.loans.status, "Under construction");
  assert.equal(pt.loans.status, "Em construção");
  assert.match(en.loans.intro, /not available yet/);
  assert.match(pt.loans.intro, /ainda não estão disponíveis/);
  // The founder's decisions, in plain words: both modes, the two currencies, the collateral, both
  // kinds of loan, the escrow and the freeze rule (D3, C1).
  const all = (d: typeof en) => Object.values(d.loans).join(" ");
  for (const word of ["Person to person", "Pool", "USDT", "USDC", "Bitcoin", "SOL", "Price-protected", "Fixed date", "escrow", "never freezes funds on its own"]) {
    assert.ok(all(en).includes(word), `en: ${word}`);
  }
  for (const word of ["De pessoa para pessoa", "Fundo", "USDT", "USDC", "Bitcoin", "SOL", "Protegido por preço", "Data fixa", "conta de garantia", "nunca congela fundos por conta própria"]) {
    assert.ok(all(pt).includes(word), `pt: ${word}`);
  }
});

test("the Loans page has nothing to press: no button, input, form or handler, and no link", () => {
  const screen = src("components/LoansScreen.tsx");
  assert.doesNotMatch(screen, /<(button|input|select|textarea|form|a|Link|Button|Input|TextArea)\b/);
  assert.doesNotMatch(screen, /\bon[A-Z][a-zA-Z]+=/); // no onClick, onChange, onSubmit...
  assert.doesNotMatch(screen, /\bhref=/);
  assert.doesNotMatch(screen, /role="(button|link|checkbox|switch|tab)"/);
  // It reads no wallet, balance or chain data.
  assert.doesNotMatch(screen, /useSession|connection|getBalance|fetch\(/);
  // The route renders it for everyone: it holds no wallet data, so it needs no session.
  const page = src("app/loans/page.tsx");
  assert.match(page, /LoansScreen/);
  assert.doesNotMatch(page, /WithSession/);
});
