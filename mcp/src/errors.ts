// Types shared by the MCP layer (server.ts) and the tools (agent.ts). Kept free of dependencies so the
// server can answer the client's initialize before agent.ts and @solana/web3.js are loaded.

/** Something the model or the user can act on (not a bug). */
export class ConnectorError extends Error {}

export interface ToolOutput {
  text: string;
  data: Record<string, unknown>;
  isError?: boolean;
  image?: { dataBase64: string; mimeType: string };
  /** A text QR of the result's link, sent as its own text block (not in `data`). */
  qrText?: string;
}
