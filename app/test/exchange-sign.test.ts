// E4b task A: passkey-signed exchange intents and cancellations, checked byte for byte against the
// engine's vectors. The fixture is a copy of niara-exchange-engine docs/webauthn-intent-vectors.json
// (engine commit ac43cab), unchanged; its SHA-256 is pinned below so a drift is caught.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { p256 } from "@noble/curves/nist";
import { fromBase64Url, hex, toBase64Url } from "../src/lib/bytes.ts";
import {
  CANCEL_DOMAIN,
  DEVNET_CAIP2,
  DEVNET_EXCHANGE_PROGRAM,
  INTENT_DOMAIN,
  SignTextError,
  cancelText,
  intentText,
  parseSignText,
  signChallenge,
  signPreimage,
  wireSignature,
  type ParsedIntent,
} from "../src/lib/exchange-sign.ts";

const FIXTURE = new URL("./fixtures/webauthn-intent-vectors.json", import.meta.url);
/** sha256 of the engine's docs/webauthn-intent-vectors.json as copied on 2026-12-06. */
const FIXTURE_SHA256 = "0f8b715c251281e3958cf324d51e14f526f9eeedf61b332090fdbaba1be6040e";
const raw = readFileSync(FIXTURE);

interface Challenge {
  name: string;
  domain: string;
  textUtf8: string;
  textLength: number;
  preimageHex: string;
  challengeHex: string;
  challengeBase64url: string;
}
interface Assertion {
  name: string;
  mode: string;
  kind: "intent" | "cancel";
  signature: Record<string, string>;
  clientDataJSONText: string | null;
  authenticatorDataHex: string;
  expected: string;
}
const V = JSON.parse(raw.toString("utf8")) as { domains: { intent: string; cancel: string }; passkey: { publicKeyHex: string; wallet: string }; intent: { settlement: string }; challenges: Challenge[]; assertions: Assertion[] };

const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const big = (b: Uint8Array) => BigInt(`0x${hex(b) || "0"}`);
const sha = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());

/** r || s (64 bytes) to DER, as an authenticator returns it. */
function toDer(compact: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.subarray(i);
    if (v[0]! & 0x80) v = Uint8Array.from([0, ...v]);
    return [0x02, v.length, ...v];
  };
  const body = [...int(compact.subarray(0, 32)), ...int(compact.subarray(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

const kindOf = (c: Challenge) => (c.domain === CANCEL_DOMAIN ? "cancel" : "intent");

test("the fixture is the engine's vectors file, unchanged", () => {
  assert.equal(createHash("sha256").update(raw).digest("hex"), FIXTURE_SHA256);
  assert.deepEqual(V.domains, { intent: INTENT_DOMAIN, cancel: CANCEL_DOMAIN });
  assert.equal(V.intent.settlement, DEVNET_EXCHANGE_PROGRAM);
});

test("challenges: every vector's text parses, rebuilds, and gives the same preimage and challenge, byte for byte", async () => {
  assert.equal(V.challenges.length, 3);
  for (const c of V.challenges) {
    const kind = kindOf(c);
    const parsed = parseSignText(kind, c.textUtf8);
    assert.equal(parsed.kind, kind, c.name);
    assert.equal(parsed.wallet, V.passkey.wallet);
    assert.equal(parsed.chain, DEVNET_CAIP2);
    assert.equal(parsed.kind === "intent" ? intentText(parsed) : cancelText(parsed), c.textUtf8, `${c.name}: rebuilt text`);
    assert.equal(new TextEncoder().encode(c.textUtf8).length, c.textLength);
    assert.equal(hex(signPreimage(kind, c.textUtf8)), c.preimageHex, `${c.name}: preimage`);
    const ch = await signChallenge(kind, c.textUtf8);
    assert.equal(hex(ch), c.challengeHex, `${c.name}: challenge`);
    assert.equal(toBase64Url(ch), c.challengeBase64url, `${c.name}: base64url`);
    assert.equal(c.challengeBase64url.length, 43);
  }
  // The worked example of the spec.
  const intent = parseSignText("intent", V.challenges[0]!.textUtf8) as ParsedIntent;
  assert.deepEqual(
    { side: intent.side, quantity: intent.quantity, lotSize: intent.lotSize, limitPrice: intent.limitPrice, tif: intent.timeInForce, expiresAt: intent.expiresAt },
    { side: "buy", quantity: 10_000_000n, lotSize: 1_000_000n, limitPrice: 25_000_000n, tif: "GTC", expiresAt: 1_800_000_000 },
  );
  // Domain separation: the same text under the other domain is another challenge.
  assert.notEqual(hex(await signChallenge("cancel", V.challenges[0]!.textUtf8)), V.challenges[0]!.challengeHex);
});

test("assertions: the wire encoding of every vector is rebuilt byte for byte from the authenticator's bytes", async () => {
  assert.equal(V.assertions.length, 41);
  const challenges = new Map(V.challenges.filter((c) => c.name === "intent" || c.name === "cancel").map((c) => [c.name, c.challengeBase64url]));
  let rebuilt = 0;
  for (const a of V.assertions) {
    if (a.expected === "invalid_signature_format") continue;
    const s = a.signature;
    const publicKey = fromBase64Url(s.publicKey!);
    const authenticatorData = fromBase64Url(s.authenticatorData!);
    const clientDataJSON = fromBase64Url(s.clientDataJSON!);
    const compact = fromBase64Url(s.signature!);
    // The vector's own bytes, as documented beside it.
    assert.equal(hex(authenticatorData), a.authenticatorDataHex, a.name);
    // null: the vector's clientDataJSON is not UTF-8 (rule 3); its bytes are still re-encoded below.
    if (a.clientDataJSONText !== null) assert.equal(new TextDecoder().decode(clientDataJSON), a.clientDataJSONText, a.name);
    if (publicKey.length !== 33 || compact.length !== 64 || authenticatorData.length < 37) continue; // rule vectors with bad sizes
    const r = big(compact.subarray(0, 32));
    const sv = big(compact.subarray(32));
    if (r === 0n || sv === 0n || r >= N || sv >= N) continue;
    const wire = wireSignature({ publicKey, authenticatorData, clientDataJSON, derSignature: toDer(compact) });
    assert.deepEqual(Object.keys(wire), ["scheme", "publicKey", "authenticatorData", "clientDataJSON", "signature"], "exactly the five members, in order");
    if (a.expected === "high_s") {
      // The app normalizes: same r, n - s (the engine refuses a high S, it never normalizes).
      const low = fromBase64Url(wire.signature);
      assert.equal(hex(low.subarray(0, 32)), hex(compact.subarray(0, 32)));
      assert.equal(big(low.subarray(32)), N - sv);
      assert.notEqual(wire.signature, s.signature);
      continue;
    }
    assert.deepEqual(wire, s, `${a.name}: wire form`);
    rebuilt++;
    if (a.expected === "valid") {
      const client = JSON.parse(a.clientDataJSONText!) as { challenge: string };
      assert.equal(client.challenge, challenges.get(a.kind), `${a.name}: the challenge of its kind`);
      const digest = sha(Uint8Array.from([...authenticatorData, ...sha(clientDataJSON)]));
      assert.ok(p256.verify(compact, digest, publicKey, { prehash: false, lowS: true }), `${a.name}: verifies`);
      assert.equal(hex(publicKey), V.passkey.publicKeyHex);
    }
  }
  assert.ok(rebuilt >= 20, `rebuilt ${rebuilt}`);
});

test("assertions: what the engine refuses as a format error, the app never produces", () => {
  const der = V.assertions.find((a) => a.name === "format-der-signature")!;
  const valid = V.assertions.find((a) => a.name === "valid-intent-rpid-niaraglobal")!;
  const s = valid.signature;
  // The format vector carries 71 bytes (a DER-sized blob) where r || s belongs; the app never passes such bytes through:
  // anything that is not DER is refused, and DER always comes out as 64 bytes of r || low s.
  assert.notEqual(fromBase64Url(der.signature.signature!).length, 64);
  assert.throws(() => wireSignature({ publicKey: fromBase64Url(s.publicKey!), authenticatorData: fromBase64Url(s.authenticatorData!), clientDataJSON: fromBase64Url(s.clientDataJSON!), derSignature: fromBase64Url(der.signature.signature!) }));
  const wire = wireSignature({ publicKey: fromBase64Url(s.publicKey!), authenticatorData: fromBase64Url(s.authenticatorData!), clientDataJSON: fromBase64Url(s.clientDataJSON!), derSignature: toDer(fromBase64Url(s.signature!)) });
  assert.equal(fromBase64Url(wire.signature).length, 64);
  assert.ok(big(fromBase64Url(wire.signature).subarray(32)) <= N / 2n);
  assert.equal(wire.signature, s.signature);
  for (const v of Object.values(wire)) assert.doesNotMatch(v, /[=+/]/, "unpadded base64url only");
  // An uncompressed key is refused.
  const unc = V.assertions.find((a) => a.name === "format-uncompressed-key")!;
  assert.throws(() => wireSignature({ publicKey: fromBase64Url(unc.signature.publicKey!), authenticatorData: new Uint8Array(37), clientDataJSON: new Uint8Array(1), derSignature: fromBase64Url(s.signature!) }));
});

test("parseSignText refuses anything the engine would not build: other chain or program, extra or edited lines, CRLF", () => {
  const text = V.challenges[0]!.textUtf8;
  const refuse = (kind: "intent" | "cancel", t: string) => assert.throws(() => parseSignText(kind, t), SignTextError, t.slice(0, 80));
  refuse("cancel", text); // an intent is never signed as a cancellation
  refuse("intent", V.challenges[1]!.textUtf8);
  refuse("intent", `${text}\n`);
  refuse("intent", text.replace(/\n/g, "\r\n"));
  refuse("intent", text.replace("Side: buy", "Side: BUY"));
  refuse("intent", text.replace("Quantity: 10000000", "Quantity: 010000000"));
  refuse("intent", text.replace("Quantity: 10000000", "Quantity: 10500000")); // not whole lots
  refuse("intent", text.replace(DEVNET_CAIP2, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"));
  refuse("intent", text.replace(`Program: ${DEVNET_EXCHANGE_PROGRAM}`, "Program: 11111111111111111111111111111111"));
  refuse("intent", text.replace("Nonce: 0123456789abcdef0123456789abcdef", "Nonce: 00000000000000000000000000000000"));
  refuse("intent", text.replace("TESTNET ONLY: no real assets, no real money.", "MAINNET"));
  refuse("intent", text.replace("Expires at: 1800000000", "Expires at: 0"));
  refuse("intent", text.replace("Payment asset: CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8", "Payment asset: 8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR"));
  refuse("intent", "");
  // v1 (no time in force) and v3 (iceberg) are spec forms too.
  const v1 = text.replace("order intent v2", "order intent v1").replace(/\nTime in force: [^\n]*/, "");
  assert.equal((parseSignText("intent", v1) as ParsedIntent).timeInForce, "GTC");
  const v3 = text
    .replace("order intent v2", "order intent v3")
    .replace(/(\nTime in force: [^\n]*)/, "$1\nDisplay quantity: 2000000 (asset base units shown in the book at a time)");
  assert.equal((parseSignText("intent", v3) as ParsedIntent).displayQuantity, 2_000_000n);
  refuse("intent", v3.replace("Display quantity: 2000000", "Display quantity: 10000000"));
});
