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
// Matching is on the normalized handle (lowercase), after `fold` (A2): digits that look like
// letters become those letters and the lookalike letters become one ("n1ara", "5uporte" and
// "n14r4" match "niara" and "suporte"). Folded digits count only for the whole handle; the parts
// of a handle still compare with digits dropped, so "niara123teste" stays an ordinary key.

/** Suffixes that make a handle look like a domain or a name-service name. */
export const DOMAIN_SUFFIXES: readonly string[] = [
  // name services
  "sol", "eth", "bnb", "crypto", "nft", "wallet", "x", "bit", "dao", "blockchain", "ton", "base", "arb", "btc", "lens", "ens", "id",
  // common top-level domains
  "com", "net", "org", "io", "app", "xyz", "co", "me", "info", "biz", "dev", "online", "site", "store", "shop", "bank", "pay", "money", "finance", "cash",
  // Brazil
  "br", "com.br", "net.br", "org.br", "gov.br", "app.br",
];

/** Why a name is reserved, in the words the UI uses to explain a warning (never the matched name itself). */
export type ReservedCategory = "bank" | "payment" | "wallet" | "niara" | "support";

/** Names a stranger may use to look official, by what they look like. */
const RESERVED_BY_CATEGORY: Readonly<Record<ReservedCategory, readonly string[]>> = {
  // banks in Brazil
  bank: [
    "itau", "itauunibanco", "bradesco", "santander", "caixa", "caixaeconomica", "bb", "bancodobrasil", "nubank", "nu", "inter", "bancointer",
    "c6", "c6bank", "btg", "btgpactual", "xp", "xpinvestimentos", "safra", "banrisul", "sicoob", "sicredi", "original", "bancooriginal",
    "pan", "bancopan", "neon", "next", "agibank", "bmg", "mercantil", "daycoval", "banco", "bancocentral", "bacen", "febraban",
  ],
  payment: [
    // the Brazilian central bank's instant payment scheme and its common lookalikes. DATA, never UI
    // text: this file is the only place in src/ allowed to contain that word (test/i18n.test.ts), and
    // a reserved match never echoes the matched name in the UI (components/AliasWarning.tsx).
    "pix", "pixoficial", "pixbr", "pixbrasil", "pixbacen", "chavepix", "meupix", "pixsuporte", "suportepix",
    // payment brands and acquirers
    "picpay", "mercadopago", "pagseguro", "pagbank", "stone", "ton", "cielo", "rede", "getnet", "sumup", "infinitepay", "ame", "recargapay",
    "paypal", "visa", "mastercard", "elo", "hipercard", "amex", "americanexpress", "googlepay", "applepay", "samsungpay", "wise", "revolut",
  ],
  // wallets, exchanges and networks
  wallet: ["solana", "phantom", "solflare", "backpack", "binance", "coinbase", "kraken", "mercadobitcoin", "foxbit", "novadax", "bitso", "tether", "usdt", "usdc", "circle"],
  // Niara
  niara: ["niara", "niaraglobal", "niarawallet", "niaraexchange", "niararegister"],
  // staff and support words
  support: [
    "admin", "administrator", "administrador", "root", "system", "sistema", "support", "suporte", "help", "ajuda", "helpdesk",
    "security", "seguranca", "official", "oficial", "staff", "team", "equipe", "atendimento", "sac", "ouvidoria", "verify", "verificacao",
    "billing", "cobranca", "financeiro", "refund", "reembolso", "receita", "receitafederal", "gov", "governo",
  ],
};

/** Names a stranger may use to look official. Compared token by token, and as the whole handle. */
export const RESERVED_NAMES: readonly string[] = Object.values(RESERVED_BY_CATEGORY).flat();

/** Which category a reserved name (as listed) belongs to. */
export function reservedCategory(name: string): ReservedCategory {
  for (const [category, names] of Object.entries(RESERVED_BY_CATEGORY)) if (names.includes(name)) return category as ReservedCategory;
  return "support";
}

/** Reserved names long enough to be looked for inside a longer handle ("nubankoficial", "suporteniara"). */
export const MIN_EMBEDDED = 6;

/** One lookalike map, the program's too (alias_rules.rs `fold`): 0 o, 1 i l, 3 e, 4 a, 5 s, 7 t, 8 b. */
const FOLD: Readonly<Record<string, string>> = { "0": "o", "1": "i", l: "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b" };

/** `s` with every lookalike character replaced by its letter; other characters (and its length) unchanged. */
export function fold(s: string): string {
  return s.replace(/[0134578l]/g, (c) => FOLD[c]!);
}

/** Folded reserved name -> the name as listed. */
const FOLDED_RESERVED: ReadonlyMap<string, string> = new Map(RESERVED_NAMES.map((n) => [fold(n), n]));

export type AliasWarning = { kind: "domain"; suffix: string } | { kind: "reserved"; name: string };

/** Why `handle` deserves a warning, or null. `handle` is a payment key as typed or stored (any case, optional @). */
export function aliasWarning(handle: string): AliasWarning | null {
  const h = handle.trim().replace(/^@/, "").toLowerCase();
  if (!h) return null;
  const suffix = [...DOMAIN_SUFFIXES].sort((a, b) => b.length - a.length).find((s) => h.endsWith(`.${s}`) && h.length > s.length + 1);
  if (suffix) return { kind: "domain", suffix };
  const reserved = (folded: string) => FOLDED_RESERVED.get(folded);
  // The whole handle, digits folded: "n1ara", "5uporte", "c6bank".
  const whole = reserved(fold(h));
  if (whole) return { kind: "reserved", name: whole };
  // Tokens split on . _ - and with digits dropped: "nubank2", "suporte.niara", "itau-oficial".
  const tokens = h.split(/[._-]+/).map((t) => fold(t.replace(/\d+/g, ""))).filter(Boolean);
  for (const t of tokens) {
    const name = reserved(t);
    if (name) return { kind: "reserved", name };
  }
  const compact = tokens.join("");
  const joined = reserved(compact);
  if (joined) return { kind: "reserved", name: joined };
  const embedded = RESERVED_NAMES.find((n) => n.length >= MIN_EMBEDDED && compact.includes(fold(n)));
  return embedded ? { kind: "reserved", name: embedded } : null;
}

/** What a warning is about, for the UI to say in plain words. A reserved match never carries the name. */
export type WarningReason =
  | { kind: "domain"; suffix: string; service: "sns" | "ens" | "bns" | "names" | "web" }
  | { kind: "reserved"; category: ReservedCategory };

const NAME_SERVICES = new Set(["crypto", "nft", "wallet", "x", "bit", "dao", "blockchain", "ton", "base", "arb", "btc", "lens", "id"]);

/** The reason behind `w`, one of a fixed set the i18n texts cover. */
export function warningReason(w: AliasWarning): WarningReason {
  if (w.kind === "reserved") return { kind: "reserved", category: reservedCategory(w.name) };
  const service = w.suffix === "sol" ? "sns" : w.suffix === "eth" || w.suffix === "ens" ? "ens" : w.suffix === "bnb" ? "bns" : NAME_SERVICES.has(w.suffix) ? "names" : "web";
  return { kind: "domain", suffix: w.suffix, service };
}
