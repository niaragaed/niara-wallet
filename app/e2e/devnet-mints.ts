// Prints the devnet charge-currency mints, space-separated, from the one allowlist
// (app/src/lib/currencies.ts), for local-validator.sh.
import { chargeCurrencies } from "../src/lib/currencies.ts";

console.log(chargeCurrencies("devnet").map((c) => c.mint.toBase58()).join(" "));
