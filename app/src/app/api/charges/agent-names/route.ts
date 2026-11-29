// GET  /api/charges/agent-names: the session wallet's agent names (httpOnly charges session cookie).
// POST /api/charges/agent-names { wallet, agent, name, at, nonce, proof }: the owner names one of its
//      agents (at most 32 characters), signed by its session key or a passkey. A name is a label
//      set by the owner, never proof of who the agent is. See lib/agent-names.ts.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { agentNamesFor, setAgentName } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => agentNamesFor(wallet));
}

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => setAgentName(deps, body));
}
