// W6 task 6: the ecosystem language rule, in a real browser against the running app (no chain needed).
// English on a first visit even for a Portuguese browser; the switch stores the choice in the
// niara_lang cookie (1 year, Lax, Secure); the server renders in it with no flash, on every page.
import { test, expect, type Browser } from "@playwright/test";

const ORIGIN = "http://localhost:3000";

async function context(browser: Browser, lang?: "en" | "pt") {
  const ctx = await browser.newContext({ locale: "pt-BR" }); // a Portuguese browser
  if (lang) await ctx.addCookies([{ name: "niara_lang", value: lang, url: ORIGIN, secure: true, sameSite: "Lax" }]);
  return ctx;
}

test("first visit is English for a Portuguese browser, the switch stores a one-year cookie, and the server renders in it", async ({ browser, browserName }) => {
  // WebKit keeps no `Secure` cookie written by script on http://localhost (a secure context for
  // everything else; checked: a plain cookie is kept). Production is HTTPS. See docs/compatibility.md.
  test.skip(browserName === "webkit", "WebKit drops Secure cookies on http://localhost");
  const ctx = await context(browser);
  const page = await ctx.newPage();
  // The very first server response is English (no Accept-Language guessing).
  const first = await ctx.request.get("/");
  expect(await first.text()).toMatch(/<html lang="en"/);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByTestId("testnet-banner")).toContainText("TESTNET — no real value");
  expect((await ctx.cookies()).find((c) => c.name === "niara_lang")).toBeUndefined();

  // Switch to Portuguese: the cookie is written with its attributes.
  await page.getByRole("button", { name: "pt", exact: true }).click();
  await expect(page.getByTestId("testnet-banner")).toContainText("TESTNET — sem valor real");
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  const cookie = (await ctx.cookies()).find((c) => c.name === "niara_lang")!;
  expect(cookie.value).toBe("pt");
  expect(cookie.secure).toBe(true);
  expect(cookie.sameSite).toBe("Lax");
  const days = (cookie.expires - Date.now() / 1000) / 86_400;
  expect(days).toBeGreaterThan(364);
  expect(days).toBeLessThanOrEqual(366);

  // The next server render already uses it: the HTML itself is Portuguese (no flash), also after a reload.
  const html = await (await ctx.request.get("/")).text();
  expect(html).toMatch(/<html lang="pt-BR"/);
  expect(html).toContain("TESTNET — sem valor real");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");

  // And back: the choice is the user's to change.
  await page.getByRole("button", { name: "en", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect((await ctx.cookies()).find((c) => c.name === "niara_lang")!.value).toBe("en");
  await ctx.close();
});

for (const [lang, notFound, gone] of [
  ["en", "Page not found", /This link has expired|Try again in a moment/],
  ["pt", "Página não encontrada", /Este link expirou|Tente de novo em instantes/],
] as const) {
  test(`error pages, short links and the signing page follow the cookie (${lang})`, async ({ browser }) => {
    const ctx = await context(browser, lang);
    const page = await ctx.newPage();
    const missing = await page.goto("/this-page-does-not-exist");
    expect(missing!.status()).toBe(404);
    await expect(page.getByTestId("not-found")).toContainText(notFound);
    await expect(page.locator("html")).toHaveAttribute("lang", lang === "pt" ? "pt-BR" : "en");

    // /a/<id> is a raw route with its own HTML.
    const short = await ctx.request.get("/a/doesnotexist1");
    expect([404, 503]).toContain(short.status());
    expect(await short.text()).toMatch(gone);
    expect(await short.text()).toContain(`<html lang="${lang === "pt" ? "pt-BR" : "en"}"`);

    // /sign and /approve render under the same layout.
    for (const path of ["/sign", "/approve"]) {
      const body = await (await ctx.request.get(path)).text();
      expect(body, path).toContain(`<html lang="${lang === "pt" ? "pt-BR" : "en"}"`);
    }
    await ctx.close();
  });
}
