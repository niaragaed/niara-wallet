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
    try {
      amount = normalizeAmount(args.amount);
      asset = args.mint ? parseAsset(args.mint, this.settings.usdtMint) : { kind: "token", mint: this.settings.usdtMint };
    } catch (e) {
      throw new ConnectorError(e instanceof Error ? e.message : "invalid arguments");
    }
    if (asset.kind === "token" && !asset.mint.equals(this.settings.usdtMint)) {
      throw new ConnectorError('Charges can be made in "USDT" or "SOL".');
    }
    const wallet = await this.wallet();
    const decimals = asset.kind === "sol" ? SOL_DECIMALS : USDT_DECIMALS;
    if (toBaseUnits(amount, decimals) <= 0n) throw new ConnectorError("The amount must be greater than zero.");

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
    const url = requestUrl ?? transferUrl;
    const png = await QRCode.toDataURL(url, { errorCorrectionLevel: url.length > 300 ? "L" : "M", margin: 2, width: 360 });
    this.charges.set(reference.toBase58(), { amount, asset, createdAt: Date.now() });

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
        "Show the QR code or give the link to the payer. Use check_payment with this reference to see whether it was paid.",
        ...warnings,
      ].join("\n"),
      data: {
        url,
        kind: requestUrl ? "transaction-request" : "transfer-request",
        transferUrl,
        reference: reference.toBase58(),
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
    const usdt = await this.usdt();
    const usdtAccount = associatedTokenAddress(wallet, usdt.mint, usdt.tokenProgram);
    const sigs = (await c.getSignaturesForAddress(reference, { limit: 25 }, "confirmed")).filter((s) => !s.err);
    let usedWithoutCredit = 0;
    const payments: { signature: string; credit: { amount: bigint; mint: PublicKey | null; counterparty: PublicKey | null; time?: number | null }; received: string; decimals: number; asset: string; verdict: string; matches: boolean | null }[] = [];
    for (const s of sigs.reverse()) {
      const tx = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (!tx || tx.meta?.err) continue;
      // Only a transaction that credits THIS wallet counts: a reference alone proves nothing.
      const credit = describeTransaction(tx, s.signature, wallet, usdtAccount).find((i) => i.type === "received");
      if (!credit || credit.type !== "received") {
        usedWithoutCredit++;
        continue;
      }
      const decimals = credit.mint === null ? SOL_DECIMALS : credit.mint.equals(usdt.mint) ? usdt.decimals : (await fetchMintMeta(c, credit.mint)).decimals;
      const asset = credit.mint === null ? "SOL" : this.symbol(credit.mint);
      const received = formatUnits(credit.amount, decimals);
      const charge = this.charges.get(reference.toBase58());
      let verdict = "Compare the amount with what you asked for.";
      let matches: boolean | null = null;
      if (charge) {
        const sameAsset = charge.asset.kind === "sol" ? credit.mint === null : credit.mint !== null && charge.asset.kind === "token" && credit.mint.equals(charge.asset.mint);
        const expected = toBaseUnits(charge.amount, decimals);
        matches = sameAsset && credit.amount >= expected;
        verdict = !sameAsset
          ? `WRONG ASSET: the charge was for ${charge.amount} ${charge.asset.kind === "sol" ? "SOL" : "USDT"}.`
          : credit.amount >= expected
            ? `Matches the charge of ${charge.amount} ${asset}.`
            : `UNDERPAID: the charge was for ${charge.amount} ${asset}.`;
      }
      payments.push({ signature: s.signature, credit, received, decimals, asset, verdict, matches });
    }
    const first = payments[0];
    if (first && payments.length > 1) {
      // One charge, several successful payments (e.g. a wallet that builds the transaction again): say so plainly.
      const assets = new Set(payments.map((p) => p.asset));
      const total = assets.size === 1 ? `${formatUnits(payments.reduce((n, p) => n + p.credit.amount, 0n), first.decimals)} ${first.asset}` : payments.map((p) => `${p.received} ${p.asset}`).join(" + ");
      return {
        text: [
          `PAID MORE THAN ONCE: this charge was paid ${payments.length} times. Total received: ${total}.`,
          ...payments.map((p, i) => `${i + 1}. ${p.received} ${p.asset}${p.credit.counterparty ? ` from ${p.credit.counterparty.toBase58()}` : ""}: ${explorerTx(p.signature)} (${p.verdict})`),
          "Tell the user: the extra payment(s) were not needed and may need to be refunded by the owner.",
        ].join("\n"),
        data: {
          found: true,
          paidMoreThanOnce: true,
          paymentCount: payments.length,
          total,
          payments: payments.map((p) => ({
            amount: p.received,
            asset: p.asset,
            mint: p.credit.mint?.toBase58() ?? null,
            from: p.credit.counterparty?.toBase58() ?? null,
            signature: p.signature,
            explorer: explorerTx(p.signature),
            time: p.credit.time ? iso(p.credit.time) : null,
            matchesCharge: p.matches,
          })),
          // The first payment, as before, so a caller that reads one payment still works.
          amount: first.received,
          asset: first.asset,
          signature: first.signature,
        },
      };
    }
    if (first) {
      const credit = first.credit;
      return {
        text: [
          `PAID: ${first.received} ${first.asset} received${credit.counterparty ? ` from ${credit.counterparty.toBase58()}` : ""}.`,
          `Transaction: ${explorerTx(first.signature)}`,
          first.verdict,
        ].join("\n"),
        data: {
          found: true,
          paidMoreThanOnce: false,
          amount: first.received,
          asset: first.asset,
          mint: credit.mint?.toBase58() ?? null,
          from: credit.counterparty?.toBase58() ?? null,
          signature: first.signature,
          explorer: explorerTx(first.signature),
          time: credit.time ? iso(credit.time) : null,
          matchesCharge: first.matches,
        },
      };
    }
    return {
      text: usedWithoutCredit
        ? `NOT PAID. ${usedWithoutCredit} transaction(s) mention this reference but none credited the wallet, so they do not count.`
        : "NOT PAID yet. No transaction with this reference has reached the wallet. Check again in a few seconds.",
      data: { found: false, transactionsWithoutCredit: usedWithoutCredit },
    };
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
