// For agents: builds an approval link (/approve#a=...) asking the wallet owner
// to approve a payment in an allowlisted currency (src/lib/currencies.ts) that
// the agent's limits do not allow. The agent signs the request with its own
// key, locally; the owner then signs the payment with the passkey in the app.
// The mint's decimals are read from devnet (--url).
//
//   node app/scripts/approval-link.ts <agent-keypair.json> --wallet <wallet> --to <recipient wallet>
//        --amount <amount> [--currency USDT] [--note "why"] [--reference <pubkey>] [--ttl 3600]
//        [--base https://wallet.niaraglobal.com] [--url https://api.devnet.solana.com]
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { encodeProposal } from "../src/lib/approval.ts";
import { currencyOfCode, readMintMeta } from "../src/lib/currencies.ts";
import { toBaseUnits } from "../src/lib/units.ts";

function usage(msg?: string): never {
  if (msg) console.error(`error: ${msg}`);
  console.error(
    "usage: node app/scripts/approval-link.ts <agent-keypair.json> --wallet <wallet> --to <recipient> --amount <amount> [--currency USDT] [--note text] [--reference key] [--ttl seconds] [--base url] [--url rpc]",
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
// --usdt <amount> (before W4) is kept: the same as --amount <amount> --currency USDT.
if (opts.usdt !== undefined) {
  if (opts.amount !== undefined || (opts.currency !== undefined && opts.currency.toUpperCase() !== "USDT")) usage("--usdt is --amount with --currency USDT; give one or the other");
  opts.amount = opts.usdt;
  opts.currency = "USDT";
}
if (!keypairPath || !opts.wallet || !opts.to || !opts.amount) usage("missing arguments");
const currency = currencyOfCode(opts.currency ?? "USDT") ?? usage(`--currency must be one of the allowlisted currencies`);
const meta = await readMintMeta(new Connection(opts.url ?? "https://api.devnet.solana.com", "confirmed"), currency.mint);

const raw = JSON.parse(readFileSync(keypairPath, "utf8")) as number[];
const agent = Keypair.fromSecretKey(Uint8Array.from(raw));
const ttl = Number(opts.ttl ?? 3600);
const a = encodeProposal(
  {
    wallet: new PublicKey(opts.wallet),
    agent: agent.publicKey,
    action: {
      kind: "transferToken",
      mint: currency.mint,
      recipient: new PublicKey(opts.to),
      amount: toBaseUnits(opts.amount, meta.decimals),
      decimals: meta.decimals,
      reference: opts.reference ? new PublicKey(opts.reference) : null,
    },
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + ttl),
    note: opts.note ?? "",
  },
  agent.secretKey,
);
console.log(`${(opts.base ?? "http://localhost:3000").replace(/\/$/, "")}/approve#a=${a}`);
