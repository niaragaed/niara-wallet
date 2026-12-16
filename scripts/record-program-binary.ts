// Records a built niara_wallet binary in app/src/lib/program-binaries.json (W6f task D): its sha256 (zero
// padding trimmed, as the app hashes the deployed ProgramData) and the instructions it has, so the app can
// tell which build is deployed. Run after `bash scripts/build.sh`, and commit the file with the change
// that needs the new build:
//   node scripts/record-program-binary.ts <id> [target/deploy/niara_wallet.so]
import { readFileSync, writeFileSync } from "node:fs";
import { scanInstructions, programHash, trimPadding, type KnownBinary } from "../app/src/lib/program-version.ts";

const [id, path = "target/deploy/niara_wallet.so"] = process.argv.slice(2);
if (!id) {
  console.error("usage: node scripts/record-program-binary.ts <id> [path to niara_wallet.so]");
  process.exit(2);
}
const file = new URL("../app/src/lib/program-binaries.json", import.meta.url);
const known: KnownBinary[] = JSON.parse(readFileSync(file, "utf8"));
const elf = trimPadding(new Uint8Array(readFileSync(path)));
const entry: KnownBinary = { id, sha256: await programHash(elf), size: elf.length, instructions: scanInstructions(elf) };
const next = [...known.filter((b) => b.id !== id && b.sha256 !== entry.sha256), entry];
writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
console.log(`${id}: ${entry.sha256} (${entry.size} bytes), ${entry.instructions.length} instructions: ${entry.instructions.join(", ")}`);
