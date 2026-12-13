// W6c: the Nia-Orb art is the designer's vector redraw, with unique ids per instance; the receipt PNG draws the same orb.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { NIA_ORB_ICON_SVG } from "../src/lib/nia-orb-svg.ts";

// The components are rendered in their own Node process (helpers/render-nia-orb.mjs).
const rendered = JSON.parse(execFileSync(process.execPath, [new URL("./helpers/render-nia-orb.mjs", import.meta.url).pathname], { encoding: "utf8" })) as { icon: string; large: string; page: string };

const design = (f: string) => readFileSync(new URL(`../../design/${f}`, import.meta.url), "utf8");
const pathData = (s: string) => [...s.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]!.replace(/\s+/g, " "));
const ids = (s: string) => [...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);

test("NiaOrb renders the designer's icon art (nia-orb-icon.svg): same paths, own colors, labelled, vector only", () => {
  const html = rendered.icon;
  assert.deepEqual(pathData(html), pathData(design("nia-orb-icon.svg")));
  assert.match(html, /viewBox="0 0 64 64"/);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="AI agent"/);
  assert.match(html, /<title>AI agent<\/title>/);
  assert.doesNotMatch(html, /currentColor|<image|data:image|<metadata|c2pa/);
  assert.doesNotMatch(readFileSync(new URL("../src/components/icons/NiaOrb.tsx", import.meta.url), "utf8"), /PLACEHOLDER/);
});

test("NiaOrbLarge renders nia-orb.svg: same paths, gradients and filters, no embedded manifest", () => {
  const html = rendered.large;
  assert.deepEqual(pathData(html), pathData(design("nia-orb.svg")));
  assert.match(html, /viewBox="0 0 512 512"/);
  assert.equal(ids(html).length, 8, "five gradients, two filters, one clip path");
  assert.doesNotMatch(html, /<image|data:image|<metadata|c2pa/);
});

test("every instance has its own ids: a page full of orbs never shares a clipPath or gradient", () => {
  const page = rendered.page;
  const all = ids(page);
  assert.equal(new Set(all).size, all.length, "no duplicate id");
  // Every url(#x) points at an id that exists.
  for (const m of page.matchAll(/url\(#([^)]+)\)/g)) assert.ok(all.includes(m[1]!), `dangling ${m[1]}`);
  for (const id of all) assert.match(id, /^[A-Za-z][\w-]*$/, "usable in url(#...) without escaping");
});

test("the receipt PNG draws the same icon art as the component", () => {
  assert.deepEqual(pathData(NIA_ORB_ICON_SVG), pathData(design("nia-orb-icon.svg")));
  assert.doesNotMatch(NIA_ORB_ICON_SVG, /<image|<metadata/);
});

test("the robot icon is gone: no component imports lucide's Bot; Agents screens and the nav use the Nia-Orb", () => {
  const walk = (dir: URL): URL[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, dir)) : [new URL(e.name, dir)]));
  for (const f of walk(new URL("../src/", import.meta.url)).filter((u) => /\.tsx?$/.test(u.pathname))) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g)) {
      assert.doesNotMatch(m[1]!, /\bBot\b/, `${f.pathname} imports the robot icon`);
    }
  }
  const comp = (n: string) => readFileSync(new URL(`../src/components/${n}`, import.meta.url), "utf8");
  assert.match(comp("Shell.tsx"), /nav-agents-orb/);
  assert.match(comp("AgentsScreen.tsx"), /NiaOrbLarge/);
  assert.match(comp("AgentsScreen.tsx"), /data-testid="agent-orb"/);
});
