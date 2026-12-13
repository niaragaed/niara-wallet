// Renders the Nia-Orb components to markup and prints JSON. Run by test/nia-orb.test.ts in its own Node
// process: the test runner's `react-server` condition forbids react-dom/server, and Node cannot import .tsx.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const dir = mkdtempSync(new URL("./.nia-orb-", import.meta.url).pathname);
try {
  const source = readFileSync(new URL("../../src/components/icons/NiaOrb.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  writeFileSync(`${dir}/NiaOrb.mjs`, js);
  const { NiaOrb, NiaOrbLarge } = await import(`${dir}/NiaOrb.mjs`);
  const el = (C, title) => createElement(C, { title });
  console.log(
    JSON.stringify({
      icon: renderToStaticMarkup(el(NiaOrb, "AI agent")),
      large: renderToStaticMarkup(el(NiaOrbLarge, "AI agent")),
      page: renderToStaticMarkup(createElement("div", null, el(NiaOrb, "a"), el(NiaOrb, "b"), el(NiaOrbLarge, "c"), el(NiaOrbLarge, "d"))),
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
