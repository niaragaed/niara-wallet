// The connector's behavior, independent of MCP: what each tool does against the chain.
// server.ts only describes these to the model and formats the results.
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import QRCode from "qrcode";
import { agentTransferIx } from "../../client/src/index.ts";
import { describeTransaction, fetchActivity, type ActivityItem } from "../../app/src/lib/activity.ts";
import { spentToday } from "../../app/src/lib/accounts.ts";
import { encodeProposal, type ApprovableAction } from "../../app/src/lib/approval.ts";
import { approvalPolicy } from "../../app/src/lib/accounts.ts";
import { whatsappShareUrl } from "../../app/src/lib/cosign.ts";
import { encodeTransactionRequest } from "../../app/src/lib/pay-request.ts";
import { requiredApprovals } from "../../client/src/index.ts";
import { SOL_DECIMALS, USDT_DECIMALS, explorerAddress, explorerTx } from "../../app/src/lib/config.ts";
import { describeTxError } from "../../app/src/lib/program-errors.ts";
import { requestShortLink } from "../../app/src/lib/short-link.ts";
import { encodeSolanaPayUrl } from "../../app/src/lib/solana-pay.ts";
import { associatedTokenAddress, createAtaIdempotentIx } from "../../app/src/lib/spl.ts";
import { formatUnits, toBaseUnits } from "../../app/src/lib/units.ts";
import { verifyPayment } from "../../app/src/lib/payment-proof.ts";
import { CHARGE_UNSIGNED, chargeMessage, type ChargeFields, type ChargeStatus, type PublicCharge } from "../../app/src/lib/charges.ts";
import { toBase64Url } from "../../app/src/lib/bytes.ts";
import { checkRecord, recordBlock, verifiedStatus } from "../../app/src/lib/charge-verify.ts";
import { DEVNET_CHAIN_TAG } from "../../client/src/index.ts";
import { ed25519 } from "@noble/curves/ed25519";
import {
  aliasesOf,
  assertDevnet,
  fetchAgentPolicy,
  fetchWalletAccount,
  fetchMintMeta,
  isNiaraWallet,
  resolveAliasWallet,
  tokenBalance,
  walletsOfAgent,
  type MintMeta,
} from "./chain.ts";
import { checkAgentPayment, type PolicyDecision } from "./policy.ts";
import { qrBlock } from "./qr.ts";
import type { Settings } from "./settings.ts";
import { buildIntent, normalizeAmount, parseAsset, TargetError, type Asset } from "./target.ts";

import { ConnectorError, type ToolOutput } from "./errors.ts";

export { ConnectorError, type ToolOutput };

export const APPROVAL_TTL_SECONDS = 3600;
/** Below this the agent probably cannot pay a fee (and an ATA for a new recipient costs about 0.002 SOL). */
const LOW_AGENT_LAMPORTS = 5_000_000n;
const MIN_FEE_LAMPORTS = 10_000n;
const MAX_NOTE = 140;

const sol = (lamports: bigint) => `${formatUnits(lamports, SOL_DECIMALS)} SOL`;
const iso = (sec: bigint | number) => new Date(Number(sec) * 1000).toISOString();
const short = (k: PublicKey | string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

interface Charge {
  amount: string;
  asset: Asset;
  createdAt: number;
  /** From the owner's charge registry, when it was read from there. */
  status?: ChargeStatus;
}

export class NiaraAgent {
  readonly settings: Settings;
  readonly keypair: Keypair;
  readonly connection: Connection;
  /** Used for the app's /api/short (injectable for tests). */
  private readonly fetchImpl: typeof fetch;
  /** Progress messages (stderr in the CLI: stdout belongs to the MCP protocol). */
  private readonly log: (message: string) => void;
  /** The wallet lookup, started by the first tool call and shared by every later one. */
  private walletLookup: Promise<PublicKey> | null = null;
  private readonly charges = new Map<string, Charge>();

  constructor(p: { settings: Settings; keypair: Keypair; connection: Connection; fetch?: typeof fetch; log?: (message: string) => void }) {
    this.settings = p.settings;
    this.keypair = p.keypair;
    this.connection = p.connection;
    this.fetchImpl = p.fetch ?? fetch;
    this.log = p.log ?? (() => {});
  }

  get agentKey(): PublicKey {
    return this.keypair.publicKey;
  }

  // ------------------------------------------------------------------ setup

  /**
   * The wallet this agent acts for: NIARA_WALLET (address or payment key) or the one wallet that lists
   * this key. Looked up on the first tool call (never at startup), then cached; a failed lookup is
   * retried by the next call.
   */
  private wallet(): Promise<PublicKey> {
    this.walletLookup ??= this.findWallet().catch((e: unknown) => {
      this.walletLookup = null;
      this.log(`wallet lookup failed: ${e instanceof ConnectorError ? e.message : "see the tool result"}`);
      throw e;
    });
    return this.walletLookup;
  }

  private async findWallet(): Promise<PublicKey> {
    const started = Date.now();
    this.log(`checking the cluster (rpc ${new URL(this.settings.rpcUrl).host})`);
    await assertDevnet(this.connection, this.settings);
    const c = this.connection;
    const configured = this.settings.wallet;
    let wallet: PublicKey;
    if (configured) {
      let asKey: PublicKey | null = null;
      try {
        const k = new PublicKey(configured);
        if (k.toBase58() === configured) asKey = k;
      } catch {
        // not an address: try it as a payment key
      }
      this.log(`looking up NIARA_WALLET ${configured}`);
      if (asKey) {
        if (!(await isNiaraWallet(c, asKey))) throw new ConnectorError(`NIARA_WALLET ${configured} is not a Niara Wallet on this cluster`);
        wallet = asKey;
      } else {
        const handle = configured.replace(/^@/, "");
        let alias;
        try {
          alias = await resolveAliasWallet(c, handle);
        } catch {
          throw new ConnectorError(`NIARA_WALLET "${configured}" is neither a wallet address nor a valid payment key`);
        }
        if (!alias) throw new ConnectorError(`NIARA_WALLET: payment key "${handle}" does not exist`);
        wallet = alias.wallet;
      }
    } else {
      this.log(`NIARA_WALLET is not set: searching the wallets for agent key ${this.agentKey.toBase58()} (set NIARA_WALLET to skip this)`);
      const found = await walletsOfAgent(c, this.agentKey);
      if (found.length === 0) {
        throw new ConnectorError(
          `This agent key (${this.agentKey.toBase58()}) is not registered on any wallet yet. The owner adds it in the Niara Wallet app (Agents); you can also set NIARA_WALLET.`,
        );
      }
      if (found.length > 1) {
        throw new ConnectorError(`This agent key is registered on ${found.length} wallets; set NIARA_WALLET to the one to use.`);
      }
      wallet = found[0]!;
    }
    this.log(`wallet ${wallet.toBase58()} (found in ${Date.now() - started} ms)`);
    return wallet;
  }

  private async usdt(): Promise<MintMeta> {
    return fetchMintMeta(this.connection, this.settings.usdtMint);
  }

  private symbol(mint: PublicKey): string {
    return mint.equals(this.settings.usdtMint) ? "USDT" : short(mint);
  }

  private tokenText(amount: bigint, meta: MintMeta): string {
    return `${formatUnits(amount, meta.decimals)} ${this.symbol(meta.mint)}`;
  }

  // ------------------------------------------------------------------ wallet_status

  async status(): Promise<ToolOutput> {
    const wallet = await this.wallet();
    const c = this.connection;
    const now = Math.floor(Date.now() / 1000);
    const [policy, aliases, walletLamports, agentLamports, usdt] = await Promise.all([
      fetchAgentPolicy(c, wallet, this.agentKey),
      aliasesOf(c, wallet).catch(() => []),
      c.getBalance(wallet),
      c.getBalance(this.agentKey),
      this.usdt(),
    ]);

    // Balances: USDT, SOL and every token the policy lists.
    const metas = new Map<string, MintMeta>([[usdt.mint.toBase58(), usdt]]);
    for (const m of policy?.mints ?? []) {
      if (!metas.has(m.mint.toBase58())) metas.set(m.mint.toBase58(), await fetchMintMeta(c, m.mint).catch(() => usdt));
    }
    const balances: { asset: string; mint: string | null; amount: string }[] = [
      { asset: "SOL", mint: null, amount: formatUnits(BigInt(walletLamports), SOL_DECIMALS) },
    ];
    for (const meta of metas.values()) {
      const b = await tokenBalance(c, wallet, meta);
      balances.push({ asset: this.symbol(meta.mint), mint: meta.mint.toBase58(), amount: formatUnits(b.amount, meta.decimals) });
    }

    const lines: string[] = [];
    lines.push(`Wallet: ${wallet.toBase58()}${aliases.length ? ` (payment key: ${aliases.map((a) => a.handle).join(", ")})` : ""}`);
    lines.push(`Balances: ${balances.map((b) => `${b.amount} ${b.asset}`).join(", ")}`);

    let policyData: Record<string, unknown>;
    if (!policy) {
      lines.push("Agent policy: NONE. This agent key is not registered on this wallet, so it cannot pay.");
      policyData = { registered: false };
    } else {
      const expired = BigInt(now) > policy.expiresAt;
      const state = policy.revoked ? "REVOKED" : expired ? "EXPIRED" : "active";
      lines.push(`Agent policy: ${state}, expires ${iso(policy.expiresAt)}`);
      const mints = policy.mints.map((m, i) => {
        const meta = metas.get(m.mint.toBase58())!;
        const spent = spentToday(policy, i, now);
        const left = m.dailyCap > spent ? m.dailyCap - spent : 0n;
        lines.push(
          `  ${this.symbol(m.mint)}: max ${formatUnits(m.maxPerPayment, meta.decimals)} per payment, daily cap ${formatUnits(m.dailyCap, meta.decimals)}, spent today ${formatUnits(spent, meta.decimals)}, left today ${formatUnits(left, meta.decimals)}`,
        );
        return {
          asset: this.symbol(m.mint),
          mint: m.mint.toBase58(),
          maxPerPayment: formatUnits(m.maxPerPayment, meta.decimals),
          dailyCap: formatUnits(m.dailyCap, meta.decimals),
          spentToday: formatUnits(spent, meta.decimals),
          leftToday: formatUnits(left, meta.decimals),
        };
      });
      lines.push(
        policy.recipients.length
          ? `  Allowed recipients: ${policy.recipients.map((r) => r.toBase58()).join(", ")}`
          : "  Allowed recipients: any recipient (no allowlist)",
      );
      lines.push("  Anything over these limits needs the owner's passkey approval (pay returns an approval link).");
      policyData = {
        registered: true,
        revoked: policy.revoked,
        expired,
        expiresAt: iso(policy.expiresAt),
        mints,
        recipients: policy.recipients.map((r) => r.toBase58()),
        anyRecipient: policy.recipients.length === 0,
      };
    }
    const lowFuel = BigInt(agentLamports) < LOW_AGENT_LAMPORTS;
    lines.push(
      `Agent key: ${this.agentKey.toBase58()} holds ${sol(BigInt(agentLamports))} for network fees${lowFuel ? " (LOW: send about 0.02 devnet SOL to this key)" : ""}`,
    );
    return {
      text: lines.join("\n"),
      data: {
        wallet: wallet.toBase58(),
        paymentKeys: aliases.map((a) => a.handle),
        balances,
        policy: policyData,
        agent: { publicKey: this.agentKey.toBase58(), sol: formatUnits(BigInt(agentLamports), SOL_DECIMALS), lowOnFees: lowFuel },
        network: "solana devnet (testnet, no real value)",
      },
    };
  }

  // ------------------------------------------------------------------ pay

  async pay(args: { target: string; amount: string | number; mint?: string; note?: string }): Promise<ToolOutput> {
    const note = args.note?.trim() ?? "";
    if (note.length > MAX_NOTE) throw new ConnectorError(`note: at most ${MAX_NOTE} characters`);
    const wallet = await this.wallet();
    const c = this.connection;

    let intent;
    try {
      intent = buildIntent({ target: args.target, amount: args.amount, mint: args.mint }, this.settings.usdtMint);
    } catch (e) {
      if (e instanceof TargetError) throw new ConnectorError(e.message);
      throw e;
    }

    // Who gets paid.
    let recipient: PublicKey;
    let recipientText: string;
    if (intent.target.kind === "alias") {
      const alias = await resolveAliasWallet(c, intent.target.handle);
      if (!alias) throw new ConnectorError(`There is no payment key "${intent.target.handle}".`);
      recipient = alias.wallet;
      recipientText = `${alias.handle} (${recipient.toBase58()})`;
    } else if (intent.target.kind === "address") {
      recipient = intent.target.recipient;
      recipientText = recipient.toBase58();
    } else {
      recipient = intent.target.request.recipient;
      recipientText = recipient.toBase58();
    }
    if (recipient.equals(wallet)) throw new ConnectorError("The recipient is the owner's own wallet; there is nothing to pay.");

    // What is paid, in base units.
    let meta: MintMeta | null = null;
    let base: bigint;
    let amountText: string;
    try {
      if (intent.asset.kind === "sol") {
        base = toBaseUnits(intent.amount, SOL_DECIMALS);
        amountText = `${intent.amount} SOL`;
      } else {
        meta = await fetchMintMeta(c, intent.asset.mint);
        base = toBaseUnits(intent.amount, meta.decimals);
        amountText = this.tokenText(base, meta);
      }
    } catch (e) {
      throw new ConnectorError(e instanceof Error ? e.message : "invalid amount");
    }

    // Pre-check against the on-chain policy. SOL is checked against a mint no policy can list:
    // agents never spend SOL, so it always needs the owner.
    const policy = await fetchAgentPolicy(c, wallet, this.agentKey);
    const decision = checkAgentPayment({
      policy,
      nowSec: Math.floor(Date.now() / 1000),
      mint: meta ? meta.mint : SystemProgram.programId,
      recipient,
      amount: base,
      format: meta ? (a) => this.tokenText(a, meta!) : (a) => sol(a),
    });
    const summary = { wallet: wallet.toBase58(), recipient: recipient.toBase58(), amount: amountText };

    if (decision.verdict === "refused") {
      return {
        isError: true,
        text: `NOT SENT. ${decision.message} Nothing moved.`,
        data: { status: "refused", reason: decision.reason, ...summary },
      };
    }
    if (decision.verdict === "needs-approval") {
      return await this.approvalOutput(decision, {
        wallet,
        recipient,
        asset: intent.asset,
        meta,
        base,
        reference: intent.reference,
        note,
        amountText,
        recipientText,
      });
    }
    return this.send({ wallet, recipient, recipientText, meta: meta!, base, amountText, reference: intent.reference });
  }

  private async approvalOutput(
    decision: Extract<PolicyDecision, { verdict: "needs-approval" }>,
    p: {
      wallet: PublicKey;
      recipient: PublicKey;
      asset: Asset;
      meta: MintMeta | null;
      base: bigint;
      reference: PublicKey | null;
      note: string;
      amountText: string;
      recipientText: string;
    },
  ): Promise<ToolOutput> {
    // Every approval is traceable: the reference is an account of the execute transaction, so once the
    // owner approves, getSignaturesForAddress(reference) finds it and the app can refuse a second approval.
    // A link's own reference (a Solana Pay charge) is kept, so the charge and its approval share one marker.
    const reference = p.reference ?? Keypair.generate().publicKey;
    const action: ApprovableAction =
      p.asset.kind === "sol"
        ? { kind: "transferSol", recipient: p.recipient, lamports: p.base, reference }
        : {
            kind: "transferToken",
            mint: p.asset.mint,
            recipient: p.recipient,
            amount: p.base,
            decimals: p.meta!.decimals,
            reference,
          };
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + APPROVAL_TTL_SECONDS);
    const a = encodeProposal({ wallet: p.wallet, agent: this.agentKey, action, expiresAt, note: p.note }, this.keypair.secretKey);
    const fullLink = `${this.settings.appUrl}/approve#a=${a}`;
    // The owner's own policy decides how many of their devices must approve. The short link
    // (at most 30 minutes) stands for the same signed request; without it the full link is used.
    const [owner, short] = await Promise.all([
      fetchWalletAccount(this.connection, p.wallet),
      requestShortLink(this.settings.appUrl, fullLink, { fetch: this.fetchImpl }),
    ]);
    const link = short?.url ?? fullLink;
    const approvalsRequired = owner ? requiredApprovals(approvalPolicy(owner), action) : 1;
    const devices = owner?.passkeys.length ?? 1;
    const whatsapp = whatsappShareUrl(`Approval request from my AI agent: ${p.amountText} to ${p.recipientText}. ${link}`);
    const howMany =
      approvalsRequired > 1
        ? `The owner's wallet requires ${approvalsRequired} approvals (${approvalsRequired} of its ${devices} devices) for this payment: the first device approves and gets a second link to open on another device of the wallet; the payment is sent when ${approvalsRequired} devices have approved.`
        : "The owner's wallet requires 1 approval (one device) for this payment.";
    return {
      text: [
        `NOT SENT. Nothing moved. ${decision.message}`,
        `The owner can approve this payment of ${p.amountText} to ${p.recipientText} with their passkey. Give the owner this link and tell them to open it and approve it:`,
        link,
        ...(short
          ? [`The short link works until ${short.expiresAt}; after that, or if it does not open, use the full link: ${fullLink}`]
          : []),
        howMany,
        `To send it on WhatsApp: ${whatsapp}`,
        `The link is signed by this agent and expires at ${iso(expiresAt)}. The payment only happens if the owner approves it in the app.`,
        "Do not split the payment into smaller ones to get under a limit, and do not retry.",
      ].join("\n"),
      data: {
        status: "approval_required",
        reasons: decision.reasons,
        approvalLink: link,
        fullApprovalLink: fullLink,
        shortLinkExpiresAt: short?.expiresAt ?? null,
        approvalsRequired,
        reference: reference.toBase58(),
        whatsappLink: whatsapp,
        expiresAt: iso(expiresAt),
        wallet: p.wallet.toBase58(),
        recipient: p.recipient.toBase58(),
        amount: p.amountText,
      },
      qrText: await qrBlock("Approval link as a QR code: the owner can scan it from this screen with their phone.", link),
    };
  }

  private async send(p: {
    wallet: PublicKey;
    recipient: PublicKey;
    recipientText: string;
    meta: MintMeta;
    base: bigint;
    amountText: string;
    reference: PublicKey | null;
  }): Promise<ToolOutput> {
    const c = this.connection;
    const agentLamports = BigInt(await c.getBalance(this.agentKey));
    if (agentLamports < MIN_FEE_LAMPORTS) {
      throw new ConnectorError(
        `The agent key has ${sol(agentLamports)} and cannot pay the network fee. Send about 0.02 devnet SOL to ${this.agentKey.toBase58()} and try again. Nothing moved.`,
      );
    }
    const source = await tokenBalance(c, p.wallet, p.meta);
    if (source.amount < p.base) {
      throw new ConnectorError(`The wallet holds ${this.tokenText(source.amount, p.meta)}, less than ${p.amountText}. Nothing moved.`);
    }
    const destination = associatedTokenAddress(p.recipient, p.meta.mint, p.meta.tokenProgram);
    const reference = p.reference ?? Keypair.generate().publicKey;
    const instructions: TransactionInstruction[] = [];
    if (!(await c.getAccountInfo(destination))) {
      // The recipient has no account for this token yet: the agent creates it (about 0.002 SOL of rent).
      instructions.push(createAtaIdempotentIx({ payer: this.agentKey, owner: p.recipient, mint: p.meta.mint, tokenProgram: p.meta.tokenProgram }));
    }
    instructions.push(
      await agentTransferIx({
        agent: this.agentKey,
        wallet: p.wallet,
        mint: p.meta.mint,
        source: source.account,
        destination,
        recipient: p.recipient,
        reference,
        tokenProgram: p.meta.tokenProgram,
        amount: p.base,
      }),
    );
    const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(
      new TransactionMessage({ payerKey: this.agentKey, recentBlockhash: blockhash, instructions }).compileToV0Message(),
    );
    tx.sign([this.keypair]);

    const sim = await c.simulateTransaction(tx);
    if (sim.value.err) {
      const e = describeTxError(sim.value.err, sim.value.logs ?? []);
      // The program is the authority: if it refuses what the pre-check allowed (a limit changed in between),
      // nothing was sent.
      return {
        isError: true,
        text: `NOT SENT. The program refused the payment: ${e.message} (${e.code}). Nothing moved.`,
        data: { status: "refused", reason: e.code, wallet: p.wallet.toBase58(), recipient: p.recipient.toBase58(), amount: p.amountText },
      };
    }
    const signature = await c.sendRawTransaction(tx.serialize());
    try {
      const res = await c.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error("failed on-chain");
    } catch {
      return {
        isError: true,
        text: `UNKNOWN. The payment was submitted (signature ${signature}) but its confirmation could not be read. Do NOT send it again. Check ${explorerTx(signature)} or call recent_activity before doing anything else.`,
        data: { status: "unknown", signature, explorer: explorerTx(signature) },
      };
    }
    return {
      text: [
        `SENT ${p.amountText} to ${p.recipientText}.`,
        `Transaction: ${explorerTx(signature)}`,
        `Reference: ${reference.toBase58()}`,
        `Network fee paid by the agent key. This is a devnet (test) payment.`,
      ].join("\n"),
      data: {
        status: "sent",
        signature,
        explorer: explorerTx(signature),
        reference: reference.toBase58(),
        wallet: p.wallet.toBase58(),
        recipient: p.recipient.toBase58(),
        amount: p.amountText,
      },
    };
  }

  // ------------------------------------------------------------------ create_charge

  async createCharge(args: { amount: string | number; note?: string; mint?: string }): Promise<ToolOutput> {
    const note = args.note?.trim() ?? "";
    if (note.length > MAX_NOTE) throw new ConnectorError(`note: at most ${MAX_NOTE} characters`);
    let amount: string;
    let asset: Asset;
    // Every charge has a fixed amount above zero ("any amount" is the plain wallet address, never a charge).
    if (args.amount === undefined || args.amount === null || String(args.amount).trim() === "") {
      throw new ConnectorError("create_charge needs an exact amount greater than zero.");
    }
    try {
      amount = normalizeAmount(args.amount);
      asset = args.mint ? parseAsset(args.mint, this.settings.usdtMint) : { kind: "token", mint: this.settings.usdtMint };
    } catch (e) {
      throw new ConnectorError(e instanceof Error ? e.message : "invalid arguments");
    }
    if (asset.kind === "token" && !asset.mint.equals(this.settings.usdtMint)) {
      throw new ConnectorError('Charges can be made in "USDT" or "SOL".');
    }
    const decimals = asset.kind === "sol" ? SOL_DECIMALS : USDT_DECIMALS;
    let units: bigint;
    try {
      units = toBaseUnits(amount, decimals);
    } catch {
      throw new ConnectorError(`amount: at most ${decimals} decimal places`);
    }
    if (units <= 0n) throw new ConnectorError("The amount must be greater than zero.");
    const wallet = await this.wallet();

    const reference = Keypair.generate().publicKey;
    // The transfer request works in any wallet that builds the transfer itself.
    const transferUrl = encodeSolanaPayUrl({
      recipient: wallet,
      amount,
      splToken: asset.kind === "token" ? asset.mint : undefined,
      reference,
      label: "Niara Wallet",
      message: note || undefined,
    });
    // Test USDT: a transaction request to the app's /api/pay (the same link the app's Charge
    // screen shows). Phantom mobile cannot build Token-2022 transfers, so the server builds it.
    // SOL has no such endpoint and keeps the transfer request.
    const requestUrl =
      asset.kind === "token"
        ? encodeTransactionRequest(this.settings.appUrl, {
            recipient: wallet,
            amount: toBaseUnits(amount, USDT_DECIMALS),
            reference,
            label: "Niara Wallet",
            message: note || undefined,
          })
        : null;
    // Fails closed: the charge goes into the owner's list (no expiry), proved with this agent's own
    // key, before any link or QR is returned. If the app is unreachable, the agent is not active on
    // the wallet or the app refuses the signature, nothing is returned that a payer could pay.
    const refused = await this.registerCharge(wallet, {
      reference: reference.toBase58(),
      amount: units.toString(),
      mint: asset.kind === "token" ? asset.mint.toBase58() : null,
      decimals,
      label: "Niara Wallet",
      message: note,
    });
    if (refused) throw new ConnectorError(`The charge was not created: ${refused} No payment link or QR code was made; nothing can be paid. Try again later or ask the owner to check this agent in the app (Agents).`);
    this.charges.set(reference.toBase58(), { amount, asset, createdAt: Date.now() });
    const chargeLink = `${this.settings.appUrl.replace(/\/+$/, "")}/c/${reference.toBase58()}`;
    const url = requestUrl ?? transferUrl;
    const png = await QRCode.toDataURL(url, { errorCorrectionLevel: url.length > 300 ? "L" : "M", margin: 2, width: 360 });

    const label = asset.kind === "sol" ? "SOL" : "USDT";
    const warnings: string[] = [];
    if (asset.kind === "token") {
      const meta = await this.usdt();
      if (!(await tokenBalance(this.connection, wallet, meta)).exists) {
        warnings.push("The wallet has no USDT account yet, so payers cannot send USDT until the owner opens the app once.");
      }
    }
    return {
      text: [
        `Payment request for ${amount} ${label} to ${wallet.toBase58()}${note ? ` (${note})` : ""}.`,
        requestUrl ? `Solana Pay link (transaction request, works in Phantom and other Solana Pay wallets): ${url}` : `Solana Pay link: ${url}`,
        ...(requestUrl ? [`Transfer link (for wallets that build the transfer themselves): ${transferUrl}`] : []),
        `Reference: ${reference.toBase58()}`,
        `Charge link to share (never expires; it closes when paid or when the owner revokes it): ${chargeLink}`,
        "Show the QR code or give the link to the payer. Use check_payment with this reference to see whether it was paid.",
        ...warnings,
      ].join("\n"),
      data: {
        url,
        kind: requestUrl ? "transaction-request" : "transfer-request",
        transferUrl,
        reference: reference.toBase58(),
        registered: true,
        chargeLink,
        amount,
        asset: label,
        wallet: wallet.toBase58(),
        qrPngDataUrl: png,
        warnings,
      },
      image: { dataBase64: png.slice(png.indexOf(",") + 1), mimeType: "image/png" },
      qrText: await qrBlock("Payment link as a QR code: the payer can scan it from this screen.", url),
    };
  }

  // ------------------------------------------------------------------ check_payment

  async checkPayment(referenceArg: string): Promise<ToolOutput> {
    let reference: PublicKey;
    try {
      reference = new PublicKey(referenceArg.trim());
      if (reference.toBase58() !== referenceArg.trim()) throw new Error();
    } catch {
      throw new ConnectorError("reference must be the base58 reference returned by create_charge");
    }
    const wallet = await this.wallet();
    const c = this.connection;
    const charge = await this.chargeOf(reference);
    if (charge === "unsigned") {
      // A record with no proof could have been written by anyone holding the store's token: it is never payable.
      return {
        text: `${CHARGE_UNSIGNED.en.toUpperCase()}. The owner's charge list holds this reference without any signature (it was written before charge records were signed), so what it should have paid cannot be checked and it cannot be confirmed as paid. Payers are told not to pay it. Ask the owner to create the charge again (create_charge gives a new reference and link).`,
        data: { found: false, mustBeCreatedAgain: true },
      };
    }
    if (!charge) {
      return {
        text:
          "UNKNOWN CHARGE. This reference is not a charge this connector or the owner's charge list knows, so what it should have paid is unknown and it cannot be confirmed as paid. A reference alone proves nothing: anyone can put it in a transaction.",
        data: { found: false, unknownCharge: true },
      };
    }
    const revokedNote =
      charge.status === "revoked" || charge.status === "paid-after-revocation"
        ? "The owner revoked this charge in the app; a payment that arrives anyway may need a refund."
        : null;
    const usdt = await this.usdt();
    const meta = charge.asset.kind === "sol" ? null : charge.asset.mint.equals(usdt.mint) ? usdt : await fetchMintMeta(c, charge.asset.mint);
    const decimals = meta ? meta.decimals : SOL_DECIMALS;
    const asset = meta ? this.symbol(meta.mint) : "SOL";
    const expected = toBaseUnits(charge.amount, decimals);
    // The shared rule (app/src/lib/payment-proof.ts): the reference AND exactly this amount of this asset to this wallet.
    const verdict = await verifyPayment(c, {
      reference,
      recipient: wallet,
      asset: meta ? { kind: "token", mint: meta.mint, tokenProgram: meta.tokenProgram } : { kind: "sol" },
      amount: expected,
    });
    if (verdict.state !== "paid") {
      const invalid = verdict.state === "invalid" ? verdict.invalid.length : 0;
      return {
        text: (invalid
          ? `NOT PAID. Reference used, payment not valid: ${invalid} transaction(s) list this reference but none paid exactly ${charge.amount} ${asset} to the wallet, so they do not count.`
          : "NOT PAID yet. No transaction with this reference has paid the wallet. Check again in a few seconds.") + (revokedNote ? ` ${revokedNote}` : ""),
        data: { found: false, revoked: !!revokedNote, transactionsWithoutCredit: invalid, invalidSignatures: verdict.state === "invalid" ? verdict.invalid : [] },
      };
    }
    const row = (p: (typeof verdict.payments)[number]) => ({
      amount: formatUnits(p.amount, decimals),
      asset,
      mint: meta ? meta.mint.toBase58() : null,
      from: p.from?.toBase58() ?? null,
      signature: p.signature,
      explorer: explorerTx(p.signature),
      time: p.blockTime ? iso(p.blockTime) : null,
      matchesCharge: true,
    });
    const payments = verdict.payments.map(row);
    const first = payments[0]!;
    if (payments.length > 1) {
      // One charge, several valid payments (e.g. a wallet that builds the transaction again): say so plainly.
      const total = `${formatUnits(verdict.payments.reduce((n, p) => n + p.amount, 0n), decimals)} ${asset}`;
      return {
        text: [
          `PAID MORE THAN ONCE: this charge was paid ${payments.length} times. Total received: ${total}.`,
          ...payments.map((p, i) => `${i + 1}. ${p.amount} ${p.asset}${p.from ? ` from ${p.from}` : ""}: ${p.explorer}`),
          "Tell the user: the extra payment(s) were not needed and may need to be refunded by the owner.",
          ...(revokedNote ? [revokedNote] : []),
        ].join("\n"),
        data: { found: true, paidMoreThanOnce: true, revoked: !!revokedNote, paymentCount: payments.length, total, payments, ...first },
      };
    }
    return {
      text: [
        `PAID: ${first.amount} ${first.asset} received${first.from ? ` from ${first.from}` : ""}, exactly the charge.`,
        `Transaction: ${first.explorer}`,
        ...(verdict.invalid.length ? [`${verdict.invalid.length} other transaction(s) list this reference without paying it; they do not count.`] : []),
        ...(revokedNote ? [revokedNote] : []),
      ].join("\n"),
      data: { found: true, paidMoreThanOnce: false, revoked: !!revokedNote, ...first },
    };
  }

  /** What a reference should have paid: a charge in the owner's charge registry, or one made by this process. */
  /** "unsigned": the registry holds a record with no proof (never payable, whatever this process remembers). */
  private async chargeOf(reference: PublicKey): Promise<Charge | "unsigned" | null> {
    const local = this.charges.get(reference.toBase58());
    try {
      const res = await this.fetchImpl(`${this.settings.appUrl.replace(/\/+$/, "")}/api/charges/${reference.toBase58()}`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        const c = ((await res.json()) as { charge?: PublicCharge }).charge;
        // The record is checked against the wallet's on-chain keys: one changed in the store is not used.
        const check = c && c.wallet === (await this.wallet()).toBase58() ? await checkRecord(this.connection, c) : null;
        if (check && recordBlock(check) === "unsigned") return "unsigned";
        if (c && check && recordBlock(check) === null) {
          return {
            amount: formatUnits(BigInt(c.amount), c.decimals).replace(/,/g, ""),
            asset: c.mint ? { kind: "token", mint: new PublicKey(c.mint) } : { kind: "sol" },
            createdAt: c.createdAt * 1000,
            status: verifiedStatus(c.status, check),
          };
        }
        if (check) this.log(`check_payment: the charge list's record for ${reference.toBase58()} could not be verified (${check.problem}); it is not used`);
      }
    } catch {
      // The registry is optional here: fall back to what this process remembers.
    }
    return local ?? null;
  }

  /** Registers a charge in the owner's list with this agent's signature. null when registered, else why not (one sentence). */
  private async registerCharge(wallet: PublicKey, fields: ChargeFields): Promise<string | null> {
    const base = this.settings.appUrl.replace(/\/+$/, "");
    const post = (path: string, body: unknown) =>
      this.fetchImpl(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    const refusal = async (r: Response) => {
      const e = ((await r.json().catch(() => ({}))) as { error?: unknown }).error;
      return typeof e === "string" && e ? e.slice(0, 200) : `HTTP ${r.status}`;
    };
    let n: Response;
    try {
      n = await post("/api/charges/nonce", { wallet: wallet.toBase58() });
    } catch {
      this.log("create_charge: the app could not be reached");
      return `the Niara app (${base}) could not be reached.`;
    }
    if (!n.ok) return `the Niara app did not answer (${await refusal(n)}).`;
    const { nonce } = (await n.json().catch(() => ({}))) as { nonce?: string };
    if (typeof nonce !== "string") return "the Niara app gave no approval nonce.";
    const at = Math.floor(Date.now() / 1000);
    const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, action: "create", fields, nonce, at });
    const signature = ed25519.sign(message, this.keypair.secretKey.subarray(0, 32));
    let r: Response;
    try {
      r = await post("/api/charges", { wallet: wallet.toBase58(), nonce, at, fields, proof: { kind: "agent", agent: this.agentKey.toBase58(), signature: toBase64Url(signature) } });
    } catch {
      return `the Niara app (${base}) could not be reached.`;
    }
    if (r.ok) return null;
    const why = await refusal(r);
    this.log(`create_charge: the app refused the charge (${why})`);
    return `the Niara app refused it (${why}).`;
  }

  // ------------------------------------------------------------------ recent_activity

  async recentActivity(limitArg?: number): Promise<ToolOutput> {
    const limit = Math.min(Math.max(Math.trunc(limitArg ?? 10), 1), 20);
    const wallet = await this.wallet();
    const usdt = await this.usdt();
    const items = await fetchActivity(wallet, associatedTokenAddress(wallet, usdt.mint, usdt.tokenProgram), limit, this.connection);
    const rows = await Promise.all(items.map((i) => this.activityRow(i, usdt)));
    return {
      text: rows.length ? rows.map((r) => r.line).join("\n") : "No activity yet.",
      data: { wallet: wallet.toBase58(), explorer: explorerAddress(wallet.toBase58()), activity: rows.map((r) => r.data) },
    };
  }

  private async activityRow(i: ActivityItem, usdt: MintMeta): Promise<{ line: string; data: Record<string, unknown> }> {
    const when = i.time ? iso(i.time) : "unknown time";
    const base = { type: i.type, time: i.time ? iso(i.time) : null, signature: i.signature, explorer: explorerTx(i.signature) };
    if (i.type === "created") return { line: `${when} wallet created ${base.explorer}`, data: base };
    if (i.type === "action") return { line: `${when} owner action: ${i.kind} ${base.explorer}`, data: { ...base, kind: i.kind } };
    const decimals = i.mint === null ? SOL_DECIMALS : i.mint.equals(usdt.mint) ? usdt.decimals : (await fetchMintMeta(this.connection, i.mint).catch(() => usdt)).decimals;
    const asset = i.mint === null ? "SOL" : this.symbol(i.mint);
    const amount = formatUnits(i.amount, decimals);
    const verb = i.type === "received" ? `received ${amount} ${asset} from` : `${i.type === "agent" ? "agent sent" : "sent"} ${amount} ${asset} to`;
    const who = i.counterparty ? i.counterparty.toBase58() : "unknown";
    return {
      line: `${when} ${verb} ${who} ${base.explorer}`,
      data: { ...base, amount, asset, counterparty: i.counterparty?.toBase58() ?? null, reference: i.reference?.toBase58() ?? null },
    };
  }
}
