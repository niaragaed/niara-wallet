// Test helper: pays as an agent (agent_transfer signed by the agent's own key)
// and prints {"ok":true,"sig":...} or {"ok":false,"logs":[...]}. Run with node.
//   node agent-pay.ts <agent.json> <wallet> <recipient wallet> <amount base units> [rpc]
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { agentTransferIx } from "../../client/src/program.ts";

const [agentPath, walletArg, recipientArg, amountArg, rpc = "http://127.0.0.1:8899"] = process.argv.slice(2);
if (!agentPath || !walletArg || !recipientArg || !amountArg) throw new Error("usage: agent-pay.ts <agent.json> <wallet> <recipient> <amount> [rpc]");

const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];

const agent = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(agentPath, "utf8")) as number[]));
const wallet = new PublicKey(walletArg);
const recipient = new PublicKey(recipientArg);
const connection = new Connection(rpc, "confirmed");

const ix = await agentTransferIx({
  agent: agent.publicKey,
  wallet,
  mint: USDT_MINT,
  source: ata(wallet),
  destination: ata(recipient),
  recipient,
  reference: Keypair.generate().publicKey,
  tokenProgram: TOKEN_2022,
  amount: BigInt(amountArg),
});
const { blockhash } = await connection.getLatestBlockhash();
const tx = new VersionedTransaction(
  new TransactionMessage({ payerKey: agent.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message(),
);
tx.sign([agent]);
const sim = await connection.simulateTransaction(tx);
if (sim.value.err) {
  console.log(JSON.stringify({ ok: false, logs: sim.value.logs ?? [] }));
} else {
  const sig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig }));
}
