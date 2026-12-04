// Payment-key (alias) anti-phishing. Since phase 2b the program refuses to register a handle that
// (spec §6, A1/A2):
//  - ends like a domain or a name-service suffix (".sol", ".eth", ".com", ".bnb", ...): Niara
//    payment keys are not domains, so "maria.sol" is not the Solana name "maria.sol";
//  - matches a reserved name: banks and payment brands in Brazil, wallets and exchanges, Niara's own
//    names, and support or staff words ("admin", "support", "suporte", ...).
// This file is the source of that rule: app/scripts/gen-alias-rules.ts turns these lists into the
// program's (programs/niara_wallet/src/alias_rules.rs, reserved names as sha256 hashes) and
// test/alias-rules.test.ts fails if the two differ. The app blocks such a handle at registration
// and warns about one registered before the rule (it keeps working) wherever it is resolved.
// Matching is on the normalized handle (lowercase).

/** Suffixes that make a handle look like a domain or a name-service name. */
export const DOMAIN_SUFFIXES: readonly string[] = [
  // name services
  "sol", "eth", "bnb", "crypto", "nft", "wallet", "x", "bit", "dao", "blockchain", "ton", "base", "arb", "btc", "lens", "ens", "id",
  // common top-level domains
  "com", "net", "org", "io", "app", "xyz", "co", "me", "info", "biz", "dev", "online", "site", "store", "shop", "bank", "pay", "money", "finance", "cash",
  // Brazil
  "br", "com.br", "net.br", "org.br", "gov.br", "app.br",
];

/** Names a stranger may use to look official. Compared token by token, and as the whole handle. */
export const RESERVED_NAMES: readonly string[] = [
  // banks in Brazil
  "itau", "itauunibanco", "bradesco", "santander", "caixa", "caixaeconomica", "bb", "bancodobrasil", "nubank", "nu", "inter", "bancointer",
  "c6", "c6bank", "btg", "btgpactual", "xp", "xpinvestimentos", "safra", "banrisul", "sicoob", "sicredi", "original", "bancooriginal",
  "pan", "bancopan", "neon", "next", "agibank", "bmg", "mercantil", "daycoval", "banco", "bancocentral", "bacen", "febraban",
  // the Brazilian central bank's instant payment scheme and its common lookalikes. DATA, never UI
  // text: this file is the only place in src/ allowed to contain that word (test/i18n.test.ts), and
  // a reserved match never echoes the matched name in the UI (components/AliasWarning.tsx).
  "pix", "pixoficial", "pixbr", "pixbrasil", "pixbacen", "chavepix", "meupix", "pixsuporte", "suportepix",
  // payment brands and acquirers
  "picpay", "mercadopago", "pagseguro", "pagbank", "stone", "ton", "cielo", "rede", "getnet", "sumup", "infinitepay", "ame", "recargapay",
  "paypal", "visa", "mastercard", "elo", "hipercard", "amex", "americanexpress", "googlepay", "applepay", "samsungpay", "wise", "revolut",
  // wallets, exchanges and networks
  "solana", "phantom", "solflare", "backpack", "binance", "coinbase", "kraken", "mercadobitcoin", "foxbit", "novadax", "bitso", "tether", "usdt", "usdc", "circle",
  // Niara
  "niara", "niaraglobal", "niarawallet", "niaraexchange", "niararegister",
  // staff and support words
  "admin", "administrator", "administrador", "root", "system", "sistema", "support", "suporte", "help", "ajuda", "helpdesk",
  "security", "seguranca", "official", "oficial", "staff", "team", "equipe", "atendimento", "sac", "ouvidoria", "verify", "verificacao",
  "billing", "cobranca", "financeiro", "refund", "reembolso", "receita", "receitafederal", "gov", "governo",
];

/** Reserved names long enough to be looked for inside a longer handle ("nubankoficial", "suporteniara"). */
export const MIN_EMBEDDED = 6;

export type AliasWarning = { kind: "domain"; suffix: string } | { kind: "reserved"; name: string };

/** Why `handle` deserves a warning, or null. `handle` is a payment key as typed or stored (any case, optional @). */
export function aliasWarning(handle: string): AliasWarning | null {
  const h = handle.trim().replace(/^@/, "").toLowerCase();
  if (!h) return null;
  const suffix = [...DOMAIN_SUFFIXES].sort((a, b) => b.length - a.length).find((s) => h.endsWith(`.${s}`) && h.length > s.length + 1);
  if (suffix) return { kind: "domain", suffix };
  const reserved = new Set(RESERVED_NAMES);
  // Tokens split on . _ - and with digits dropped: "nubank2", "suporte.niara", "itau-oficial".
  const tokens = h.split(/[._-]+/).map((t) => t.replace(/\d+/g, "")).filter(Boolean);
  const token = tokens.find((t) => reserved.has(t));
  if (token) return { kind: "reserved", name: token };
  const compact = tokens.join("");
  if (reserved.has(compact)) return { kind: "reserved", name: compact };
  const embedded = RESERVED_NAMES.find((n) => n.length >= MIN_EMBEDDED && compact.includes(n));
  return embedded ? { kind: "reserved", name: embedded } : null;
}
