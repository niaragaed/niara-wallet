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
import { agentPayChargeIx, agentPda, agentTransferIx, createChargeIx } from "../../client/src/index.ts";
import { createProgramReader, readProgramInfo } from "../../app/src/lib/program-version.ts";
import { fetchActivity } from "../../app/src/lib/activity.ts";
import { isTransfer, type TransferItem } from "../../app/src/lib/activity-view.ts";
import { spentToday } from "../../app/src/lib/accounts.ts";
import { encodeProposal, type ApprovableAction } from "../../app/src/lib/approval.ts";
import { approvalPolicy } from "../../app/src/lib/accounts.ts";
import { whatsappShareUrl } from "../../app/src/lib/cosign.ts";
import { PAY_ORIGIN, encodeTransactionRequest } from "../../app/src/lib/pay-request.ts";
import { requiredApprovals } from "../../client/src/index.ts";
import { SOL_DECIMALS, explorerAddress, explorerTx } from "../../app/src/lib/config.ts";
import { ChargeAmountError, chargeCurrencies, chargeLimit, chargeUnits, currencyOfCode, currencyOfMint, formatAsset, type Currency } from "../../app/src/lib/currencies.ts";
import { describeTxError } from "../../app/src/lib/program-errors.ts";
import { requestShortLink } from "../../app/src/lib/short-link.ts";
import { associatedTokenAddress, createAtaIdempotentIx } from "../../app/src/lib/spl.ts";
import { formatUnits, toBaseUnits } from "../../app/src/lib/units.ts";
import { verifyPayment } from "../../app/src/lib/payment-proof.ts";
import { CHARGE_OLD, type PublicCharge } from "../../app/src/lib/charges.ts";
import { chargeState, labelHash } from "../../app/src/lib/charge-chain.ts";
import { aliasWarning, type AliasWarning } from "../../app/src/lib/alias-warning.ts";
import { fetchDelegations, type WalletDelegation } from "../../app/src/lib/delegations.ts";
import { DEVNET_CHAIN_TAG } from "../../client/src/index.ts";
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
import { buildIntent, normalizeAmount, TargetError, type Asset } from "./target.ts";

import { ConnectorError, type ToolOutput } from "./errors.ts";

export { ConnectorError, type ToolOutput };

export const APPROVAL_TTL_SECONDS = 3600;
/** Below this the agent probably cannot pay a fee (and an ATA for a new recipient costs about 0.002 SOL). */
const LOW_AGENT_LAMPORTS = 5_000_000n;
const MIN_FEE_LAMPORTS = 10_000n;
const MAX_NOTE = 140;

const sol = (lamports: bigint) => `${formatUnits(lamports, SOL_DECIMALS)} SOL`;
const iso = (sec: bigint | number) => new Date(Number(sec) * 1000).toISOString();
/**
 * A payment key the program refuses since phase 2b (domain-like or reserved) can still exist from
 * before: it keeps working, so the agent is told plainly. A reserved match never names the word.
 */
export function aliasWarningText(w: AliasWarning): string {
  return w.kind === "domain"
    ? `WARNING: this payment key ends in ".${w.suffix}" like a domain or a name-service name. Niara payment keys are not domains (it is NOT that name-service name), and new ones like it are refused by the program; it was registered before that rule. Confirm the full address with the user before paying.`
    : "WARNING: this payment key looks like the name of a bank, a payment brand, Niara or a support account, and new ones like it are refused by the program; it was registered before that rule. Banks, Niara and support teams never ask to be paid a payment key. Confirm the full address with the user before paying.";
}

const short = (k: PublicKey | string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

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
  /** The deployed program's capabilities (W6f task D), read once per process; fails open (null) when the chain cannot be read. */
  private readonly program = createProgramReader(() => readProgramInfo(this.connection));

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

  /** Every allowlisted currency's mint (decimals and token program read from the chain), in display order. */
  private currencyMetas(): Promise<{ currency: Currency; meta: MintMeta }[]> {
    return Promise.all(chargeCurrencies().map(async (currency) => ({ currency, meta: await fetchMintMeta(this.connection, currency.mint) })));
  }

  /** The code of an allowlisted currency; any other token by its short address (never named as a currency). */
  private symbol(mint: PublicKey): string {
    return currencyOfMint(mint)?.code ?? short(mint);
  }

  /** The app's one amount format (app/src/lib/currencies.ts formatAsset), in English: "US$ 8.00 USDT". */
  private tokenText(amount: bigint, meta: Pick<MintMeta, "mint" | "decimals">): string {
    return formatAsset(amount, meta.decimals, meta.mint, "en");
  }

  // ------------------------------------------------------------------ wallet_status

  async status(): Promise<ToolOutput> {
    const wallet = await this.wallet();
    const c = this.connection;
    const now = Math.floor(Date.now() / 1000);
    const [policy, aliases, walletLamports, agentLamports, listed, delegations] = await Promise.all([
      fetchAgentPolicy(c, wallet, this.agentKey),
      aliasesOf(c, wallet).catch(() => []),
      c.getBalance(wallet),
      c.getBalance(this.agentKey),
      this.currencyMetas(),
      fetchDelegations(c, wallet, DEVNET_CHAIN_TAG, now).catch(() => null),
    ]);

    // Balances: SOL, every allowlisted currency (USDT and USDC first), and every other token the policy lists.
    const metas = new Map<string, MintMeta>(listed.map((l) => [l.meta.mint.toBase58(), l.meta]));
    for (const m of policy?.mints ?? []) {
      if (metas.has(m.mint.toBase58())) continue;
      const meta = await fetchMintMeta(c, m.mint).catch(() => null);
      if (meta) metas.set(m.mint.toBase58(), meta);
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
        // A policy mint that is not a readable mint is shown in base units (decimals 0).
        const meta = metas.get(m.mint.toBase58()) ?? { mint: m.mint, decimals: 0, tokenProgram: m.mint };
        const spent = spentToday(policy, i, now);
        const left = m.dailyCap > spent ? m.dailyCap - spent : 0n;
        lines.push(
          `  ${this.symbol(m.mint)}: max ${this.tokenText(m.maxPerPayment, meta)} per payment, daily cap ${this.tokenText(m.dailyCap, meta)}, spent today ${this.tokenText(spent, meta)}, left today ${this.tokenText(left, meta)}`,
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
    const delegationData = delegations === null ? null : await this.delegationLines(delegations, lines, metas);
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
        delegations: delegationData,
        agent: { publicKey: this.agentKey.toBase58(), sol: formatUnits(BigInt(agentLamports), SOL_DECIMALS), lowOnFees: lowFuel },
        network: "solana devnet (testnet, no real value)",
      },
    };
  }

  /**
   * The wallet's token delegations to Niara settlement authorities (spec §4): they spend through the
   * token program, outside the wallet's daily allowance and outside this agent's limits.
   */
  private async delegationLines(list: WalletDelegation[], lines: string[], metas: Map<string, MintMeta>): Promise<Record<string, unknown>[]> {
    const live = list.filter((d) => d.status !== "ended");
    if (live.length === 0) {
      lines.push("Token delegations: none.");
      return [];
    }
    lines.push("Token delegations (a settlement authority can take these tokens directly, outside the daily allowance and outside this agent's limits):");
    const out: Record<string, unknown>[] = [];
    for (const d of live) {
      const mint = d.record.mint;
      const meta = metas.get(mint.toBase58()) ?? (await fetchMintMeta(this.connection, mint).catch(() => null));
      const amt = (v: bigint) => (meta ? this.tokenText(v, meta) : `${v} base units of ${short(mint)}`);
      const who = d.authority?.name ?? `${d.record.delegate.toBase58()} (no longer an allowlisted authority)`;
      lines.push(
        d.status === "active"
          ? `  ${who}: up to ${amt(d.left)} until ${iso(d.record.expiresAt)}`
          : `  ${who}: EXPIRED ${iso(d.record.expiresAt)}, still set on-chain until the expiry is processed`,
      );
      out.push({
        delegate: d.record.delegate.toBase58(),
        authority: d.authority?.name ?? null,
        asset: this.symbol(mint),
        mint: mint.toBase58(),
        status: d.status,
        left: meta ? formatUnits(d.left, meta.decimals) : d.left.toString(),
        expiresAt: iso(d.record.expiresAt),
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ pay

  async pay(args: { target: string; amount: string | number; mint?: string; note?: string }): Promise<ToolOutput> {
    const note = args.note?.trim() ?? "";
    if (note.length > MAX_NOTE) throw new ConnectorError(`note: at most ${MAX_NOTE} characters`);
    const wallet = await this.wallet();
    const c = this.connection;

    let intent;
    try {
      // Niara charge links (transaction requests to the app's /api/pay) are paid as the charge they name.
      intent = buildIntent({ target: args.target, amount: args.amount, mint: args.mint }, [PAY_ORIGIN, new URL(this.settings.appUrl).origin]);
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
      const warning = aliasWarning(alias.handle);
      recipientText = `${alias.handle} (${recipient.toBase58()})${warning ? ` [${aliasWarningText(warning)}]` : ""}`;
    } else if (intent.target.kind === "address") {
      recipient = intent.target.recipient;
      recipientText = recipient.toBase58();
    } else {
      recipient = intent.target.request.recipient;
      recipientText = recipient.toBase58();
    }
    if (recipient.equals(wallet)) throw new ConnectorError("The recipient is the owner's own wallet; there is nothing to pay.");

    // A Niara charge lives on-chain: an open one is paid with agent_pay_charge (exactly, once); a
    // paid or cancelled one is never paid. A reference with no charge is an ordinary Solana Pay link.
    let charge: { rentPayer: PublicKey } | null = null;
    if (intent.reference) {
      const s = await chargeState(c, recipient, intent.reference);
      if (s.state === "paid") {
        return { isError: true, text: `NOT SENT. This charge was already paid (${explorerTx(s.signature)}). Nothing moved.`, data: { status: "refused", reason: "already-paid", signature: s.signature } };
      }
      if (s.state === "revoked") {
        return { isError: true, text: "NOT SENT. The owner of this charge cancelled it. Do not pay it. Nothing moved.", data: { status: "refused", reason: "charge-cancelled" } };
      }
      if (s.state === "open") charge = { rentPayer: s.rentPayer };
    }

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
    if (decision.verdict === "needs-approval" && charge) {
      // Over this agent's limits: the owner pays the charge in the Niara app (its PayCharge closes
      // it on-chain). A passkey-approved transfer would only be a deposit and leave the charge open.
      const link = `${this.settings.appUrl.replace(/\/+$/, "")}/c/${intent.reference!.toBase58()}`;
      return {
        isError: true,
        text: `NOT SENT. Nothing moved. ${decision.message} This is a Niara charge: ask the owner to open its link and pay it in the Niara app with their passkey: ${link}`,
        data: { status: "approval_required", reasons: decision.reasons, chargeLink: link, ...summary },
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
    return this.send({ wallet, recipient, recipientText, meta: meta!, base, amountText, reference: intent.reference, charge });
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
    // An approval is sent as execute_proposal (W7j): when the deployed program does not have it yet, say so
    // instead of giving the owner a link whose approval would fail on-chain.
    const program = await this.program.info().catch(() => null);
    if (program && !program.capabilities.executeProposal) {
      return {
        isError: true,
        text: [
          "NOT SENT. Nothing moved. This payment is over this agent's limits and needs the owner's approval, but approvals cannot be made yet:",
          "the Niara program on this network has not been upgraded to the version that approves what an agent asked for (it lacks execute_proposal).",
          "No approval link was made, because approving it would fail. Tell the owner, and try again after the program upgrade. Do not retry now, and do not split the payment.",
        ].join(" "),
        data: { status: "program_upgrade_required", missing: "execute_proposal", programSha256: program.sha256, reasons: decision.reasons },
      };
    }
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
        "When the owner approves it, the network records this agent as the one that asked (the owner's passkey signs the agent's key with the payment), so both wallets' activity show it as an agent act.",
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
        // W7j: the approval is sent as execute_proposal with this agent as its on-chain origin.
        origin: this.agentKey.toBase58(),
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
    /** An open on-chain charge at (recipient, reference): paid with agent_pay_charge. */
    charge?: { rentPayer: PublicKey } | null;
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
      p.charge
        ? await agentPayChargeIx({
            agent: this.agentKey,
            payerWallet: p.wallet,
            wallet: p.recipient,
            reference,
            rentPayer: p.charge.rentPayer,
            mint: p.meta.mint,
            source: source.account,
            destination,
            tokenProgram: p.meta.tokenProgram,
            amount: p.base,
          })
        : await agentTransferIx({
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

  /**
   * Creates a charge ON-CHAIN in an allowlisted currency (`currency`: a code such as "USDC", or the
   * currency's mint; default USDT), signed with this agent's own key (create_charge: the agent
   * must be active on the wallet; it pays the fee and the charge's rent, which comes back when the
   * charge is paid or revoked). The link is a Solana Pay transaction request to the app's /api/pay,
   * which builds pay_charge: the only way to pay a charge. No transfer link is given for a charge.
   */
  async createCharge(args: { amount: string | number; note?: string; currency?: string }): Promise<ToolOutput> {
    const note = args.note?.trim() ?? "";
    if (note.length > MAX_NOTE) throw new ConnectorError(`note: at most ${MAX_NOTE} characters`);
    // Every charge has a fixed amount above zero ("any amount" is the plain wallet address, a deposit, never a charge).
    if (args.amount === undefined || args.amount === null || String(args.amount).trim() === "") {
      throw new ConnectorError("create_charge needs an exact amount greater than zero.");
    }
    let amount: string;
    try {
      amount = normalizeAmount(args.amount);
    } catch (e) {
      throw new ConnectorError(e instanceof Error ? e.message : "invalid arguments");
    }
    // Zero is refused before anything is read from the chain.
    if (!/[1-9]/.test(amount)) throw new ConnectorError("The amount must be greater than zero.");
    // Only the allowlist (app/src/lib/currencies.ts) is chargeable: by code, or by the currency's own mint.
    const wanted = args.currency?.trim() || "USDT";
    const currency = currencyOfCode(wanted) ?? currencyOfMint(wanted);
    if (!currency) {
      const codes = chargeCurrencies().map((x) => x.code).join(", ");
      throw new ConnectorError(`Charges are made in ${codes} only ("${wanted}" is not one of them). To receive any amount, SOL or another token, give the wallet address: that is a deposit, not a charge.`);
    }
    const c = this.connection;
    // Decimals and the token program come from the mint account.
    const mint = await fetchMintMeta(c, currency.mint);
    let units: bigint;
    try {
      units = chargeUnits(amount, currency, mint.decimals);
    } catch (e) {
      if (e instanceof ChargeAmountError && e.code === "over-limit") {
        throw new ConnectorError(`A charge in ${currency.code} is at most ${chargeLimit(currency.fiat)} ${currency.code}. No charge was created.`);
      }
      throw new ConnectorError(`amount: a decimal above zero with at most ${mint.decimals} decimal places for ${currency.code}`);
    }
    const wallet = await this.wallet();
    const agentLamports = BigInt(await c.getBalance(this.agentKey));
    if (agentLamports < LOW_AGENT_LAMPORTS) {
      throw new ConnectorError(
        `The agent key has ${sol(agentLamports)}: creating a charge costs the network fee and about 0.0025 SOL of rent (returned when the charge closes). Send about 0.02 devnet SOL to ${this.agentKey.toBase58()} and try again. No charge was created.`,
      );
    }

    const reference = Keypair.generate().publicKey;
    const label = "Niara Wallet";
    const ix = await createChargeIx({
      payer: this.agentKey,
      signer: this.agentKey,
      wallet,
      authority: agentPda(wallet, this.agentKey),
      reference,
      mint: mint.mint,
      amount: units,
      labelHash: await labelHash(label, note),
    });
    const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: this.agentKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message());
    tx.sign([this.keypair]);
    const sim = await c.simulateTransaction(tx);
    if (sim.value.err) {
      const e = describeTxError(sim.value.err, sim.value.logs ?? []);
      throw new ConnectorError(`The charge was not created: the program refused it: ${e.message} (${e.code}). No payment link or QR code was made; nothing can be paid. Ask the owner to check this agent in the app (Agents).`);
    }
    const signature = await c.sendRawTransaction(tx.serialize());
    try {
      const res = await c.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error("failed on-chain");
    } catch {
      throw new ConnectorError(`The charge's creation was submitted (signature ${signature}) but its confirmation could not be read. Check it with check_payment ${reference.toBase58()} before giving any link to a payer.`);
    }

    // The owner's list (label and message, checked by the app against the on-chain label hash).
    const listed = await this.listCharge(wallet, reference, label, note);
    const warnings: string[] = [];
    if (listed) warnings.push(`The charge is on-chain and payable, but it is not in the owner's charge list yet (${listed}).`);
    if (!(await tokenBalance(c, wallet, mint)).exists) {
      warnings.push(`The wallet has no ${currency.code} account yet; the payer's wallet creates it when paying.`);
    }
    const url = encodeTransactionRequest(this.settings.appUrl, { recipient: wallet, currency, decimals: mint.decimals, amount: units, reference, label, message: note || undefined });
    const chargeLink = `${this.settings.appUrl.replace(/\/+$/, "")}/c/${reference.toBase58()}`;
    const png = await QRCode.toDataURL(url, { errorCorrectionLevel: url.length > 300 ? "L" : "M", margin: 2, width: 360 });
    return {
      text: [
        `Charge created on-chain: ${this.tokenText(units, mint)} (${currency.name}) to ${wallet.toBase58()}${note ? ` (${note})` : ""}.`,
        `Charge link to share (never expires; it closes on-chain when paid or revoked): ${chargeLink}`,
        "The charge link is a page the payer opens in a browser; give this link to the payer. Who can pay it: on a computer, the Phantom, Solflare, Backpack, MetaMask, OKX, Coinbase, Binance and Trust Wallet extensions, Ledger (Chrome, Edge, Opera over USB) and Trezor; on a phone or tablet, Phantom, Solflare, Backpack and other Solana wallets (opening the link in the wallet app, or scanning the QR), Tangem and Kraken Wallet through WalletConnect, and the Niara Wallet. Game consoles and TVs pay by scanning the QR with a phone. MetaMask works on mainnet only, not on devnet.",
        `Solana Pay request (the QR's content, for wallets' QR readers; it is not an address, do not paste it in a wallet's Send field): ${url}`,
        `Reference: ${reference.toBase58()}`,
        "It can be paid exactly once. Use check_payment with this reference to see whether it was paid.",
        `Creation transaction: ${explorerTx(signature)}`,
        ...warnings,
      ].join("\n"),
      data: {
        url,
        kind: "transaction-request",
        reference: reference.toBase58(),
        onChain: true,
        listed: listed === null,
        chargeLink,
        amount,
        asset: currency.code,
        currency: currency.code,
        mint: currency.mint.toBase58(),
        wallet: wallet.toBase58(),
        signature,
        qrPngDataUrl: png,
        warnings,
      },
      image: { dataBase64: png.slice(png.indexOf(",") + 1), mimeType: "image/png" },
      qrText: await qrBlock("Payment link as a QR code: the payer can scan it from this screen.", url),
    };
  }

  /** Lists an on-chain charge in the owner's list (no signature: the app checks the charge account). null when listed, else why not. */
  private async listCharge(wallet: PublicKey, reference: PublicKey, label: string, message: string): Promise<string | null> {
    const base = this.settings.appUrl.replace(/\/+$/, "");
    try {
      const r = await this.fetchImpl(`${base}/api/charges`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: wallet.toBase58(), reference: reference.toBase58(), label, message }),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) return null;
      const e = ((await r.json().catch(() => ({}))) as { error?: unknown }).error;
      return typeof e === "string" && e ? e.slice(0, 200) : `HTTP ${r.status}`;
    } catch {
      this.log("create_charge: the app could not be reached to list the charge");
      return `the Niara app (${base}) could not be reached`;
    }
  }

  // ------------------------------------------------------------------ check_payment

  /** The charge's state, from the chain only: the account exists = open; closed = paid or revoked. */
  async checkPayment(referenceArg: string): Promise<ToolOutput> {
    let reference: PublicKey;
    try {
      reference = new PublicKey(referenceArg.trim());
      if (reference.toBase58() !== referenceArg.trim()) throw new Error();
    } catch {
      throw new ConnectorError("reference must be the base58 reference returned by create_charge");
    }
    const wallet = await this.wallet();
    const s = await chargeState(this.connection, wallet, reference);
    // The amount in the charge's own currency, with the decimals read from its mint. A charge whose mint
    // is not allowlisted is never named as a currency (no Niara path creates one).
    const meta = (s.state === "open" || s.state === "paid") && currencyOfMint(s.mint) ? await fetchMintMeta(this.connection, s.mint) : null;
    const amountOf = (amount: bigint) => (meta ? formatUnits(amount, meta.decimals) : amount.toString());
    const fmt = (amount: bigint, mint: PublicKey) => (meta ? this.tokenText(amount, meta) : `${amount} base units of ${short(mint)} (not an accepted charge currency)`);
    if (s.state === "open") {
      return {
        text: `NOT PAID yet. The charge of ${fmt(s.amount, s.mint)} is open on-chain. Check again in a few seconds.`,
        data: { found: false, state: "open", amount: amountOf(s.amount), asset: this.symbol(s.mint), mint: s.mint.toBase58() },
      };
    }
    if (s.state === "paid") {
      const first = {
        amount: amountOf(s.amount),
        asset: this.symbol(s.mint),
        mint: s.mint.toBase58(),
        from: s.payer.toBase58(),
        signature: s.signature,
        explorer: explorerTx(s.signature),
        time: iso(s.at),
        matchesCharge: true,
      };
      return {
        text: [`PAID: ${first.amount} ${first.asset} received from ${first.from}, exactly the charge. It was paid once and is closed on-chain; it cannot be paid again.`, `Transaction: ${first.explorer}`].join("\n"),
        data: { found: true, state: "paid", paidMoreThanOnce: false, revoked: false, ...first },
      };
    }
    if (s.state === "revoked") {
      return {
        text: `REVOKED. The charge was cancelled on-chain (${explorerTx(s.signature)}); it cannot be paid.`,
        data: { found: false, state: "revoked", revoked: true, signature: s.signature },
      };
    }
    // No charge on-chain: an old charge from the owner's list (store only), or not a charge at all.
    let old = false;
    try {
      const res = await this.fetchImpl(`${this.settings.appUrl.replace(/\/+$/, "")}/api/charges/${reference.toBase58()}`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) old = !!((await res.json()) as { charge?: PublicCharge }).charge?.old;
    } catch {
      // The list is optional here.
    }
    if (old) {
      return {
        text: `${CHARGE_OLD.en.toUpperCase()}. This reference is a charge from before charges moved on-chain: it cannot be paid or confirmed as paid. Ask the owner to create it again (create_charge gives a new reference and link).`,
        data: { found: false, state: "old", mustBeCreatedAgain: true },
      };
    }
    return {
      text: "UNKNOWN CHARGE. There is no charge with this reference on the owner's wallet, so it cannot be confirmed as paid. A reference alone proves nothing: anyone can put it in a transaction.",
      data: { found: false, state: "none", unknownCharge: true },
    };
  }

  // ------------------------------------------------------------------ recent_activity

  async recentActivity(limitArg?: number): Promise<ToolOutput> {
    const limit = Math.min(Math.max(Math.trunc(limitArg ?? 10), 1), 20);
    const wallet = await this.wallet();
    const listed = await this.currencyMetas();
    const accounts = listed.map((l) => associatedTokenAddress(wallet, l.meta.mint, l.meta.tokenProgram));
    // The Statement is money in and money out only (agent configuration, charges and account events are elsewhere).
    const items = (await fetchActivity(wallet, accounts, limit, this.connection)).filter(isTransfer);
    const metas = new Map(listed.map((l) => [l.meta.mint.toBase58(), l.meta]));
    const rows = await Promise.all(items.map((i) => this.activityRow(i, metas)));
    return {
      text: rows.length ? rows.map((r) => r.line).join("\n") : "No money in or out yet.",
      data: { wallet: wallet.toBase58(), explorer: explorerAddress(wallet.toBase58()), activity: rows.map((r) => r.data) },
    };
  }

  private async activityRow(i: TransferItem, metas: ReadonlyMap<string, MintMeta>): Promise<{ line: string; data: Record<string, unknown> }> {
    const when = i.time ? iso(i.time) : "unknown time";
    const base = { type: i.type, time: i.time ? iso(i.time) : null, signature: i.signature, explorer: explorerTx(i.signature) };
    const meta = i.mint === null ? null : (metas.get(i.mint.toBase58()) ?? (await fetchMintMeta(this.connection, i.mint).catch(() => null)));
    const asset = i.mint === null ? "SOL" : this.symbol(i.mint);
    // An unreadable mint: base units, said so.
    const amount = i.mint === null ? formatUnits(i.amount, SOL_DECIMALS) : meta ? formatUnits(i.amount, meta.decimals) : `${i.amount} base units`;
    const shown = i.mint === null ? formatAsset(i.amount, SOL_DECIMALS, null, "en") : meta ? this.tokenText(i.amount, meta) : `${amount} ${asset}`;
    const verb = i.type === "received" ? `received ${shown} from` : `${i.type === "agent" ? "agent sent" : "sent"} ${shown} to`;
    const who = i.counterparty ? i.counterparty.toBase58() : "unknown";
    // W7j: a payment the owner approved at an agent's request (approval link), recorded on-chain.
    const requestedBy = i.type !== "agent" && i.proposedBy ? i.proposedBy.toBase58() : null;
    return {
      line: `${when} ${verb} ${who}${requestedBy ? ` (requested by agent ${requestedBy}, approved by the owner)` : ""} ${base.explorer}`,
      data: { ...base, amount, asset, counterparty: i.counterparty?.toBase58() ?? null, reference: i.reference?.toBase58() ?? null, ...(requestedBy ? { requestedByAgent: requestedBy } : {}) },
    };
  }
}
