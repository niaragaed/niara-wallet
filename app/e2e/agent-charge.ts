// Test helper: an agent creates or cancels an on-chain charge to its owner's wallet (create_charge /
// revoke_charge signed by the agent's own key, as the MCP tools do). Prints one JSON line. Run with node.
//   node agent-charge.ts create <agent.json> <wallet> <amount in USDT base units> <label> [rpc] [app url]
//        also lists the charge in the owner's list through the app, as MCP create_charge does
//        -> {"ok":true,"reference":...,"sig":...} | {"ok":false,"logs":[...]}
//   node agent-charge.ts revoke <agent.json> <wallet> <reference> [rpc]
//        -> {"ok":true,"sig":...} | {"ok":false,"logs":[...]}
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { agentPda, createChargeIx, revokeChargeIx } from "../../client/src/program.ts";
import { labelHash } from "../src/lib/charge-chain.ts";

const [mode, agentPath, walletArg, third, fourth, rpc = "http://127.0.0.1:8899", appUrl = "http://localhost:3000"] = process.argv.slice(2);
if (!mode || !agentPath || !walletArg || !third) throw new Error("usage: agent-charge.ts create|revoke <agent.json> <wallet> ...");
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(rpc)) throw new Error("local validator only");

const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const agent = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(agentPath, "utf8")) as number[]));
const wallet = new PublicKey(walletArg);
const connection = new Connection(rpc, "confirmed");

async function send(ix: Awaited<ReturnType<typeof createChargeIx>>) {
  const { blockhash } = await connection.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: agent.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message());
  tx.sign([agent]);
  const sim = await connection.simulateTransaction(tx);
  if (sim.value.err) return { ok: false as const, logs: sim.value.logs ?? [] };
  const sig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(sig, "confirmed");
  return { ok: true as const, sig };
}

if (mode === "create") {
  const label = fourth ?? "Niara Wallet";
  const reference = Keypair.generate().publicKey;
  const out = await send(
    await createChargeIx({ payer: agent.publicKey, signer: agent.publicKey, wallet, authority: agentPda(wallet, agent.publicKey), reference, mint: USDT_MINT, amount: BigInt(third), labelHash: await labelHash(label, "") }),
  );
  if (out.ok) {
    const listed = await fetch(`${appUrl}/api/charges`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: wallet.toBase58(), reference: reference.toBase58(), label, message: "" }) });
    if (!listed.ok) throw new Error(`the app did not list the charge: HTTP ${listed.status}`);
  }
  console.log(JSON.stringify({ ...out, reference: reference.toBase58() }));
} else if (mode === "revoke") {
  const reference = new PublicKey(third);
  console.log(JSON.stringify(await send(await revokeChargeIx({ signer: agent.publicKey, wallet, authority: agentPda(wallet, agent.publicKey), reference, rentPayer: agent.publicKey }))));
} else throw new Error(`unknown mode ${mode}`);
