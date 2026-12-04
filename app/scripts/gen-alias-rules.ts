// Regenerates the generated part of programs/niara_wallet/src/alias_rules.rs from the app's list
// (app/src/lib/alias-warning.ts): the reserved names, folded (A2), as sorted sha256 hashes, the lengths of the
// names looked for inside a handle, and the domain suffixes. The program and the app then refuse
// and warn about exactly the same handles (app/test/alias-rules.test.ts checks it).
//
//   node app/scripts/gen-alias-rules.ts          rewrite alias_rules.rs in place
//   node app/scripts/gen-alias-rules.ts --check  exit 1 if it is out of date
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { DOMAIN_SUFFIXES, MIN_EMBEDDED, RESERVED_NAMES, fold } from "../src/lib/alias-warning.ts";

const FILE = new URL("../../programs/niara_wallet/src/alias_rules.rs", import.meta.url);
const MARKER = "// ------------------------------------------------------------------ generated\n";

const sha = (s: string) => createHash("sha256").update(s).digest();
const lit = (b: Buffer) => `    [${[...b].map((x) => `0x${x.toString(16).padStart(2, "0")}`).join(", ")}],`;
const sorted = (xs: readonly string[]) => xs.map(sha).sort(Buffer.compare).map(lit).join("\n");

export function generated(): string {
  const names = [...new Set(RESERVED_NAMES.map(fold))];
  const embedded = names.filter((n) => n.length >= MIN_EMBEDDED);
  const lens = [...new Set(embedded.map((n) => n.length))].sort((a, b) => a - b);
  const suffixes = [...DOMAIN_SUFFIXES].sort((a, b) => b.length - a.length || a.localeCompare(b));
  return `${MARKER}// From app/src/lib/alias-warning.ts (RESERVED_NAMES, MIN_EMBEDDED, DOMAIN_SUFFIXES) by
// app/scripts/gen-alias-rules.ts; do not edit by hand.

/// sha256 of every reserved name, folded (${names.length}), sorted (binary search).
const RESERVED: &[[u8; 32]] = &[
${sorted(names)}
];

/// sha256 of the reserved names, folded, also looked for inside a handle (${embedded.length}), sorted.
const EMBEDDED: &[[u8; 32]] = &[
${sorted(embedded)}
];

/// Lengths of the names in \`EMBEDDED\`, ascending.
const EMBEDDED_LENS: &[usize] = &[${lens.join(", ")}];

/// Domain and name-service suffixes, longest first.
pub const DOMAIN_SUFFIXES: &[&str] = &[
${suffixes.map((s) => `    "${s}",`).join("\n")}
];
`;
}

if (import.meta.main) {
  const src = readFileSync(FILE, "utf8");
  const at = src.indexOf(MARKER);
  if (at < 0) throw new Error("generated marker not found in alias_rules.rs");
  const next = src.slice(0, at) + generated();
  if (process.argv.includes("--check")) {
    if (next !== src) {
      console.error("alias_rules.rs is out of date: run node app/scripts/gen-alias-rules.ts");
      process.exit(1);
    }
    console.log("alias_rules.rs is up to date");
  } else {
    writeFileSync(FILE, next);
    console.log("alias_rules.rs regenerated");
  }
}
