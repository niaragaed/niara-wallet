// Niara Loans (Empréstimos), task B (docs/lending-design.md): the header tab and the honest /loans page,
// in Chromium, Firefox and WebKit.
//
// 1. The page, with no wallet: English on a first visit, Portuguese with the niara_lang cookie (also in
//    the server's HTML, so no flash). It says the product is under construction and what it will do. It
//    shows no number at all (no rate, amount or balance), nothing on it looks or acts clickable, and it
//    has no control of any kind: only the header's navigation (and its language switch) remain.
// 2. The tab, with a wallet (a passkey from Playwright's cross-browser virtual authenticator, as in
//    nia-orb.spec.ts): "Loans" / "Empréstimos" right after "Cards", on the desktop and on small phones;
//    it opens /loans and is marked as the current page; the header fits every width (no sideways
//    scroll, every tab whole and on screen, no two tabs overlapping, none hidden in a scroller).
//
// Screenshots (when E2E_SHOTS is set): loans-<engine>-<lang>-<width>.png.
// Needs (e2e/README.md): test 1 the app on :3000; test 2 also the local validator and the fake store.
import { expect, test, type Browser, type Page } from "@playwright/test";

const ORIGIN = "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS ?? null;
const run = Date.now().toString(36).slice(-6);
let devices = 80;

const COPY = {
  en: {
    html: "en",
    title: "Loans",
    status: "Under construction",
    says: [
      "Niara Loans is not available yet",
      "there is nothing to sign",
      "Person to person",
      "Niara Exchange",
      "Pool",
      "USDT and USDC",
      "Bitcoin",
      "SOL",
      "Price-protected",
      "Fixed date",
      "never freezes funds on its own",
      "legal review",
    ],
  },
  pt: {
    html: "pt-BR",
    title: "Empréstimos",
    status: "Em construção",
    says: [
      "Os Empréstimos Niara ainda não estão disponíveis",
      "não há nada para assinar",
      "De pessoa para pessoa",
      "Niara Exchange",
      "Fundo",
      "USDT e USDC",
      "Bitcoin",
      "SOL",
      "Protegido por preço",
      "Data fixa",
      "nunca congela fundos por conta própria",
      "revisão jurídica",
    ],
  },
} as const;

const NAV_ORDER = ["nav-home", "nav-pay", "nav-receive", "nav-cards", "nav-loans", "nav-agents", "nav-settings"];
const WIDTHS = [
  { name: "320", width: 320, height: 568 },
  { name: "360", width: 360, height: 740 },
  { name: "375", width: 375, height: 667 },
  { name: "390", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 900 },
] as const;

async function shot(page: Page, engine: string, lang: string, size: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/loans-${engine}-${lang}-${size}.png`, fullPage: true });
}

/** Everything inside <main> that is a control, takes focus, or looks clickable. Links are reported apart. */
async function interactiveInMain(page: Page) {
  return page.locator("main").evaluate((main) => {
    const controls = Array.from(
      main.querySelectorAll(
        "button, input, select, textarea, form, details, summary, label, iframe, object, embed, [contenteditable], [tabindex], [onclick], " +
          "[role=button], [role=checkbox], [role=switch], [role=slider], [role=textbox], [role=combobox], [role=menuitem], [role=tab], [role=link]",
      ),
    ).map((e) => e.outerHTML.slice(0, 160));
    const links = Array.from(main.querySelectorAll("a")).map((a) => a.getAttribute("href") ?? "");
    const pointer = Array.from(main.querySelectorAll("*"))
      .filter((e) => getComputedStyle(e).cursor === "pointer" && !e.closest("a"))
      .map((e) => e.outerHTML.slice(0, 160));
    return { controls, links, pointer };
  });
}

async function checkPage(page: Page, lang: "en" | "pt") {
  const c = COPY[lang];
  await expect(page.locator("html")).toHaveAttribute("lang", c.html);
  const screen = page.getByTestId("loans-page");
  await expect(screen).toBeVisible();
  await expect(screen.getByRole("heading", { level: 1 })).toHaveText(c.title);
  await expect(page.getByTestId("loans-status")).toHaveText(c.status);
  const text = await page.locator("main").innerText();
  for (const s of c.says) expect(text, s).toContain(s);
  // Nothing simulated may look real: no digit, percentage or currency sign anywhere on the page body.
  expect(text).not.toMatch(/[0-9%$€£¥]/);
  // Nothing to press: no control, nothing that takes focus or shows a pointer; links only to pages of the app.
  const found = await interactiveInMain(page);
  expect(found.controls, "controls in <main>").toEqual([]);
  expect(found.pointer, "clickable-looking elements in <main>").toEqual([]);
  for (const href of found.links) expect(href, "a link in <main> must be navigation inside the app").toMatch(/^\/[a-z]*$/);
}

async function noSidewaysScroll(page: Page) {
  const { sw, vw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }));
  expect(sw, "page wider than the screen").toBeLessThanOrEqual(vw);
}

test("the /loans page: under construction, English by default and Portuguese by the cookie, no numbers, nothing to press", async ({ browser, browserName }) => {
  test.setTimeout(10 * 60_000);
  for (const lang of ["en", "pt"] as const) {
    // A Portuguese browser: the language still comes only from the cookie (English without it).
    const ctx = await browser.newContext({ locale: "pt-BR" });
    if (lang === "pt") await ctx.addCookies([{ name: "niara_lang", value: "pt", url: ORIGIN, secure: true, sameSite: "Lax" }]);

    // The server's own HTML is already in the right language (no flash) and says the same.
    const res = await ctx.request.get("/loans");
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<html lang="${COPY[lang].html}"`);
    expect(html).toContain(COPY[lang].status);

    const page = await ctx.newPage();
    for (const size of [WIDTHS[4], WIDTHS[0]]) {
      await page.setViewportSize(size);
      const response = await page.goto("/loans");
      expect(response!.status()).toBe(200);
      await checkPage(page, lang);
      await noSidewaysScroll(page);
      await shot(page, browserName, `${lang}-nowallet`, size.name);
    }
    // Without a wallet there is no navigation bar, so no tab: the page is reachable by its address alone.
    await expect(page.getByTestId("nav-loans")).toHaveCount(0);
    await ctx.close();
  }
});

async function device(browser: Browser) {
  // Its own documentation-range address, so the per-IP wallet budget of other specs is not used up.
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-real-ip": `198.51.100.${++devices}` } });
  await ctx.credentials.install();
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  return { ctx, page };
}

async function onboard(page: Page, alias: string) {
  await page.goto("/");
  await page.getByTestId("start-create").click();
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-input").fill(alias);
  await page.getByTestId("alias-register").click();
  await page.getByTestId("go-home").click();
  await expect(page.getByTestId("wallet-address")).toBeVisible();
}

/** The header at this width: no sideways scroll; every tab whole, on screen, in order; no overlaps; none hidden in a scroller. */
async function headerFits(page: Page, where: string) {
  await noSidewaysScroll(page);
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const list = document.querySelector("header nav ul") as HTMLElement;
    const tabs = Array.from(document.querySelectorAll("header nav a")).map((a) => {
      const b = a.getBoundingClientRect();
      return { id: a.getAttribute("data-testid"), l: b.left, r: b.right, t: b.top, b: b.bottom, clipped: a.scrollWidth > a.clientWidth + 1 };
    });
    return { vw, tabs, listScroll: list.scrollWidth, listClient: list.clientWidth };
  });
  expect(r.tabs.map((t) => t.id), `${where}: tab order`).toEqual(NAV_ORDER);
  expect(r.listScroll, `${where}: tabs hidden in a sideways scroller`).toBeLessThanOrEqual(r.listClient + 1);
  for (const t of r.tabs) {
    expect(t.l, `${where}: ${t.id} starts off screen`).toBeGreaterThanOrEqual(0);
    expect(t.r, `${where}: ${t.id} ends off screen`).toBeLessThanOrEqual(r.vw);
    expect(t.clipped, `${where}: ${t.id} text cut`).toBe(false);
  }
  for (let i = 0; i < r.tabs.length; i++) {
    for (let j = i + 1; j < r.tabs.length; j++) {
      const a = r.tabs[i], b = r.tabs[j];
      const overlap = a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
      expect(overlap, `${where}: ${a.id} overlaps ${b.id}`).toBe(false);
    }
  }
}

test("the Loans tab: after Cards, opens /loans as the current page, and the header fits small phones (EN and PT)", async ({ browser, browserName }) => {
  test.setTimeout(20 * 60_000);
  const { ctx, page } = await device(browser);
  await onboard(page, `loans-${browserName.slice(0, 2)}-${run}`);

  for (const lang of ["en", "pt"] as const) {
    if (lang === "pt") await ctx.addCookies([{ name: "niara_lang", value: "pt", url: ORIGIN, secure: true, sameSite: "Lax" }]);
    for (const size of WIDTHS) {
      await page.setViewportSize(size);
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", COPY[lang].html);
      const tab = page.getByTestId("nav-loans");
      await expect(tab).toBeVisible();
      await expect(tab).toHaveText(COPY[lang].title);
      await expect(tab).not.toHaveAttribute("aria-current", "page");
      await headerFits(page, `${lang} ${size.name} /`);

      await tab.click();
      await expect(page).toHaveURL(/\/loans$/);
      await expect(tab).toHaveAttribute("aria-current", "page");
      await expect(page.getByTestId("nav-cards")).not.toHaveAttribute("aria-current", "page");
      await checkPage(page, lang);
      await headerFits(page, `${lang} ${size.name} /loans`);
      await shot(page, browserName, lang, size.name);
    }
  }
  // The tab is plain navigation: the other tabs still take the user away from /loans.
  await page.getByTestId("nav-home").click();
  await expect(page).toHaveURL(new RegExp(`^${ORIGIN}/$`));
  await ctx.close();
});
