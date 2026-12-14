// The private data the client-error probe (ClientErrorProbe.tsx) puts in its error message, shared with
// e2e/client-error.spec.ts, which checks that none of it reaches the server's log (W7g task C).
export const PROBE_SECRETS = {
  contact: "Maria Contato Silva",
  wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  signature: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW",
  email: "maria.contato@example.com",
  amount: "12.5 USDC",
  number: "123456789012",
  query: "api-key=SECRETQUERYVALUE",
};

/** "E2E probe <kind>: ..." with every secret in it; the contact name in quotes, as messages echo input. */
export function probeMessage(kind: string): string {
  const s = PROBE_SECRETS;
  return `E2E probe ${kind}: contact "${s.contact}" wallet ${s.wallet} sig ${s.signature} mail ${s.email} amount ${s.amount} n ${s.number} url https://pay.example/c?${s.query}`;
}
