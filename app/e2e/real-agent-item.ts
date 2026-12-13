// Test helper (run with node): the activity item the app derives from the REAL devnet agent transfer
// recorded in test/fixtures/devnet-agent-transfer.json, printed as JSON (Playwright's loader cannot
// import the app's activity.ts, which pulls in the client library).
import { describeTransaction } from "../src/lib/activity.ts";
import { DEVNET_AGENT, DEVNET_AGENT_WALLET, devnetAgentTransfer } from "../test/helpers/devnet-agent-tx.ts";

const { signature, tx } = devnetAgentTransfer();
const items = describeTransaction(tx, signature, DEVNET_AGENT_WALLET, []);
const i = items[0];
if (items.length !== 1 || !i || i.type !== "agent") throw new Error(`expected one agent item, got ${items.map((x) => x.type).join(",")}`);
console.log(
  JSON.stringify({
    signature,
    time: i.time,
    mint: i.mint.toBase58(),
    amount: i.amount.toString(),
    counterparty: i.counterparty.toBase58(),
    reference: i.reference.toBase58(),
    agent: i.agent.toBase58(),
    expectedAgent: DEVNET_AGENT.toBase58(),
    wallet: DEVNET_AGENT_WALLET.toBase58(),
  }),
);
