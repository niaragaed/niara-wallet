// For agents: builds an approval link (/approve#a=...) asking the wallet owner
// to approve a test USDT payment the agent's limits do not allow. The agent
// signs the request with its own key, locally; the owner then signs the
// payment with the passkey in the app.
//
//   node app/scripts/approval-link.ts <agent-keypair.json> --wallet <wallet> --to <recipient wallet>
//        --usdt <amount> [--note "why"] [--reference <pubkey>] [--ttl 3600] [--base https://wallet.niaraglobal.com]
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { encodeProposal } from "../src/lib/approval.ts";
import { USDT_DECIMALS, USDT_MINT } from "../src/lib/config.ts";
import { toBaseUnits } from "../src/lib/units.ts";

function usage(msg?: string): never {
  if (msg) console.error(`error: ${msg}`);
  console.error(
    "usage: node app/scripts/approval-link.ts <agent-keypair.json> --wallet <wallet> --to <recipient> --usdt <amount> [--note text] [--reference key] [--ttl seconds] [--base url]",
  );
  process.exit(2);
}

const argv = process.argv.slice(2);
const opts: Record<string, string> = {};
let keypairPath: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a.startsWith("--")) opts[a.slice(2)] = argv[++i] ?? usage(`${a} needs a value`);
  else keypairPath = a;
}
if (!keypairPath || !opts.wallet || !opts.to || !opts.usdt) usage("missing arguments");

const raw = JSON.parse(readFileSync(keypairPath, "utf8")) as number[];
const agent = Keypair.fromSecretKey(Uint8Array.from(raw));
const ttl = Number(opts.ttl ?? 3600);
const a = encodeProposal(
  {
    wallet: new PublicKey(opts.wallet),
    agent: agent.publicKey,
    action: {
      kind: "transferToken",
      mint: USDT_MINT,
      recipient: new PublicKey(opts.to),
      amount: toBaseUnits(opts.usdt, USDT_DECIMALS),
      decimals: USDT_DECIMALS,
      reference: opts.reference ? new PublicKey(opts.reference) : null,
    },
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + ttl),
    note: opts.note ?? "",
  },
  agent.secretKey,
);
console.log(`${(opts.base ?? "http://localhost:3000").replace(/\/$/, "")}/approve#a=${a}`);
