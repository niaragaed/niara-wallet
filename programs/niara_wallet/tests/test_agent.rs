//! Agent path: agent_transfer within on-chain limits.
mod common;

use anchor_lang::{
    prelude::Pubkey,
    solana_program::instruction::Instruction,
    AnchorDeserialize, Discriminator, InstructionData,
};
use common::*;
use niara_wallet::{
    accounts, error::WalletError, events::AgentTransfer as AgentTransferEvent, instruction,
    AgentLimits, MintLimit, WalletAction,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

const MAX: u64 = 100_000;
const CAP: u64 = 250_000;

struct Fixture {
    env: Env,
    pk: TestPasskey,
    wallet: Pubkey,
    agent: Keypair,
    program: Pubkey,
    mint: Pubkey,
    source: Pubkey,
    merchant: Pubkey,
    merchant_ata: Pubkey,
}

fn fixture_with(program: Pubkey, recipients: Vec<Pubkey>) -> Fixture {
    let mut env = Env::new();
    let pk = TestPasskey::new("owner");
    let wallet = env.create_wallet(&pk);
    let agent = Keypair::new();
    env.svm.airdrop(&agent.pubkey(), 1_000_000_000).unwrap();
    let mint = env.create_mint(&program, 6);
    let source = env.create_token_account(&program, &mint, &wallet, 10_000_000);
    let merchant = Pubkey::new_unique();
    let merchant_ata = env.create_token_account(&program, &mint, &merchant, 0);
    let mut f = Fixture { env, pk, wallet, agent, program, mint, source, merchant, merchant_ata };
    let limits = AgentLimits {
        mints: vec![MintLimit { mint, max_per_payment: MAX, daily_cap: CAP }],
        recipients,
        expires_at: f.env.now() + 3 * DAY,
    };
    f.owner(WalletAction::AddAgent { agent: f.agent.pubkey(), limits });
    f
}

fn fixture() -> Fixture {
    fixture_with(spl_token_id(), vec![])
}

impl Fixture {
    fn policy(&self) -> Pubkey {
        agent_pda(&self.wallet, &self.agent.pubkey())
    }

    fn owner(&mut self, action: WalletAction) {
        let policy = self.policy();
        let res = self.env.exec(&self.pk, &self.wallet, action, vec![w(policy)]);
        assert_ok(res);
    }

    fn ix(&self, dest: Pubkey, recipient: Pubkey, amount: u64, reference: Pubkey) -> Instruction {
        ix(
            accounts::AgentTransfer {
                agent: self.agent.pubkey(),
                wallet: self.wallet,
                policy: self.policy(),
                mint: self.mint,
                source: self.source,
                destination: dest,
                reference,
                token_program: self.program,
                event_authority: event_authority(),
                program: program_id(),
            },
            instruction::AgentTransfer { amount, recipient },
        )
    }

    /// The agent signs and pays its own fee.
    fn pay(&mut self, amount: u64) -> litesvm::types::TransactionResult {
        let i = self.ix(self.merchant_ata, self.merchant, amount, Pubkey::new_unique());
        let agent = self.agent.insecure_clone();
        self.env.send(&[i], &[&agent])
    }

    fn spent(&self) -> u64 {
        self.env.policy(&self.policy()).mints[0].spent_today
    }
}

fn anchor_code(res: litesvm::types::TransactionResult, expected: u32) {
    match res {
        Err(f) => match f.err {
            solana_transaction_error::TransactionError::InstructionError(
                _,
                solana_instruction_error::InstructionError::Custom(c),
            ) if c == expected => {}
            other => panic!("expected {expected}, got {other:?}\n{:#?}", f.meta.logs),
        },
        Ok(_) => panic!("expected {expected}, succeeded"),
    }
}
const CONSTRAINT_SEEDS: u32 = 2006;
const CONSTRAINT_TOKEN_OWNER: u32 = 2015;
const ACCOUNT_NOT_INITIALIZED: u32 = 3012;

#[test]
fn agent_pays_within_limits_and_emits_event() {
    let mut f = fixture();
    let wallet_lamports = f.env.lamports(&f.wallet);
    let relayer_lamports = f.env.lamports(&f.env.relayer.pubkey());
    let reference = Pubkey::new_unique();
    let i = f.ix(f.merchant_ata, f.merchant, MAX, reference);
    let agent = f.agent.insecure_clone();
    let meta = f.env.send(&[i], &[&agent]).expect("agent payment");

    assert_eq!(f.env.token(&f.merchant_ata).amount, MAX);
    assert_eq!(f.env.token(&f.source).amount, 10_000_000 - MAX);
    assert_eq!(f.spent(), MAX);
    // No SOL moved out of the wallet, the relayer paid nothing.
    assert_eq!(f.env.lamports(&f.wallet), wallet_lamports);
    assert_eq!(f.env.lamports(&f.env.relayer.pubkey()), relayer_lamports);

    // The emit_cpi! self-invocation carries the event.
    let tag = anchor_lang::event::EVENT_IX_TAG_LE;
    let event = meta
        .inner_instructions
        .iter()
        .flatten()
        .map(|i| &i.instruction.data)
        .find(|d| d.starts_with(tag) && d[8..].starts_with(AgentTransferEvent::DISCRIMINATOR))
        .expect("event cpi");
    let ev = AgentTransferEvent::try_from_slice(&event[16..]).unwrap();
    assert_eq!(ev.wallet, f.wallet);
    assert_eq!(ev.agent, f.agent.pubkey());
    assert_eq!(ev.mint, f.mint);
    assert_eq!(ev.amount, MAX);
    assert_eq!(ev.recipient, f.merchant);
    assert_eq!(ev.reference, reference);
    assert_eq!(ev.spent_today, MAX);
}

#[test]
fn token_2022_agent_payment() {
    let mut f = fixture_with(token_2022_id(), vec![]);
    assert_ok(f.pay(MAX));
    assert_eq!(f.env.token(&f.merchant_ata).amount, MAX);
}

#[test]
fn over_per_payment_max() {
    let mut f = fixture();
    assert_wallet_err(f.pay(MAX + 1), WalletError::OverPerPaymentMax);
    assert_eq!(f.spent(), 0);
}

#[test]
fn over_daily_cap() {
    let mut f = fixture();
    assert_ok(f.pay(MAX));
    assert_ok(f.pay(MAX));
    assert_wallet_err(f.pay(CAP - 2 * MAX + 1), WalletError::OverDailyCap);
    assert_ok(f.pay(CAP - 2 * MAX)); // exactly at the cap
    assert_eq!(f.spent(), CAP);
    assert_wallet_err(f.pay(1), WalletError::OverDailyCap);
    assert_eq!(f.env.token(&f.merchant_ata).amount, CAP);
}

#[test]
fn next_day_reset() {
    let mut f = fixture();
    assert_ok(f.pay(MAX));
    assert_ok(f.pay(MAX));
    assert_ok(f.pay(CAP - 2 * MAX));
    assert_wallet_err(f.pay(1), WalletError::OverDailyCap);

    // Still the same UTC day 11h59m later (START_TS is 12:00 UTC).
    f.env.warp(DAY / 2 - 1);
    assert_wallet_err(f.pay(1), WalletError::OverDailyCap);
    // Next UTC day.
    f.env.warp(1);
    assert_ok(f.pay(MAX));
    let p = f.env.policy(&f.policy());
    assert_eq!(p.day_index, f.env.now() / DAY);
    assert_eq!(p.mints[0].spent_today, MAX);
}

#[test]
fn limit_update_does_not_reset_spent_today() {
    let mut f = fixture();
    assert_ok(f.pay(MAX));
    assert_ok(f.pay(MAX));
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: MAX, daily_cap: 2 * MAX + 10 }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    f.owner(WalletAction::UpdateAgentLimits { agent: f.agent.pubkey(), limits });
    assert_eq!(f.spent(), 2 * MAX);
    assert_wallet_err(f.pay(11), WalletError::OverDailyCap);
    assert_ok(f.pay(10));
}

#[test]
fn wrong_mint() {
    let mut f = fixture();
    let other_mint = f.env.create_mint(&f.program, 6);
    let wallet = f.wallet;
    let src = f.env.create_token_account(&f.program, &other_mint, &wallet, 1_000);
    let dest = f.env.create_token_account(&f.program, &other_mint, &f.merchant, 0);
    let mut i = f.ix(dest, f.merchant, 10, Pubkey::new_unique());
    i.accounts[3].pubkey = other_mint;
    i.accounts[4].pubkey = src;
    let agent = f.agent.insecure_clone();
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::MintNotAllowed);
    assert_eq!(f.env.token(&src).amount, 1_000);
}

#[test]
fn recipient_not_on_allowlist() {
    let allowed = Pubkey::new_unique();
    let mut f = fixture_with(spl_token_id(), vec![allowed]);
    assert_wallet_err(f.pay(10), WalletError::RecipientNotAllowed);

    let allowed_ata = f.env.create_token_account(&f.program, &f.mint, &allowed, 0);
    let i = f.ix(allowed_ata, allowed, 10, Pubkey::new_unique());
    let agent = f.agent.insecure_clone();
    assert_ok(f.env.send(&[i], &[&agent]));
    assert_eq!(f.env.token(&allowed_ata).amount, 10);
}

#[test]
fn destination_must_belong_to_recipient() {
    // Allowlisted recipient named, but the tokens would go elsewhere.
    let allowed = Pubkey::new_unique();
    let mut f = fixture_with(spl_token_id(), vec![allowed]);
    let i = f.ix(f.merchant_ata, allowed, 10, Pubkey::new_unique());
    let agent = f.agent.insecure_clone();
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::RecipientMismatch);
}

#[test]
fn expired_agent() {
    let mut f = fixture();
    f.env.warp(3 * DAY);
    assert_ok(f.pay(1)); // expires_at itself is still valid
    f.env.warp(1);
    assert_wallet_err(f.pay(1), WalletError::AgentExpired);
}

#[test]
fn revoked_agent() {
    let mut f = fixture();
    assert_ok(f.pay(1));
    f.owner(WalletAction::RevokeAgent { agent: f.agent.pubkey() });
    assert_wallet_err(f.pay(1), WalletError::AgentRevoked);
}

#[test]
fn writable_reference_rejected() {
    let mut f = fixture();
    let mut i = f.ix(f.merchant_ata, f.merchant, 1, Pubkey::new_unique());
    i.accounts[6].is_writable = true;
    let agent = f.agent.insecure_clone();
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::InvalidReference);
}

#[test]
fn agent_cannot_use_owner_path() {
    let mut f = fixture();
    let agent = f.agent.insecure_clone();
    // An execute with no passkey assertion, signed and paid by the agent.
    let to = agent.pubkey();
    let action = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(to)], &Opts::default());
    let mut execute = s.execute;
    execute.accounts[0].pubkey = agent.pubkey(); // agent as payer
    let before = f.env.lamports(&f.wallet);
    assert_wallet_err(f.env.send(&[execute.clone()], &[&agent]), WalletError::PrecompileCount);

    // Every owner action needs a passkey: try approve, add passkey, add
    // agent and alias registration the same way.
    let actions = vec![
        WalletAction::Approve { token_account: f.source, delegate: to, amount: u64::MAX, decimals: 6 },
        WalletAction::AddPasskey { passkey: TestPasskey::new("agent-key").record() },
        WalletAction::UpdateAgentLimits {
            agent: to,
            limits: AgentLimits {
                mints: vec![MintLimit { mint: f.mint, max_per_payment: u64::MAX, daily_cap: u64::MAX }],
                recipients: vec![],
                expires_at: i64::MAX,
            },
        },
        WalletAction::RegisterAlias { handle: "agent".into() },
    ];
    let nonce = f.env.wallet(&f.wallet).nonce;
    for a in actions {
        let data = instruction::Execute {
            action: a,
            nonce,
            expires_at: i64::MAX,
            webauthn: niara_wallet::WebAuthnAssertion { authenticator_data: vec![], client_data_json: vec![] },
        };
        let mut i = execute.clone();
        i.data = data.data();
        assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::PrecompileCount);
    }
    assert_eq!(f.env.lamports(&f.wallet), before);
    assert_eq!(f.env.wallet(&f.wallet).nonce, nonce);
    assert_eq!(f.env.policy(&f.policy()).mints[0].daily_cap, CAP);
}

#[test]
fn agent_cannot_use_another_wallets_policy_or_tokens() {
    let mut f = fixture();
    // A second wallet (no agent) with tokens of the same mint.
    let pk_b = TestPasskey::new("bob");
    let wallet_b = f.env.create_wallet(&pk_b);
    let src_b = f.env.create_token_account(&f.program, &f.mint, &wallet_b, 1_000_000);
    let agent = f.agent.insecure_clone();

    // Source of wallet B with wallet A's policy: token authority mismatch.
    let mut i = f.ix(f.merchant_ata, f.merchant, 1, Pubkey::new_unique());
    i.accounts[4].pubkey = src_b;
    anchor_code(f.env.send(&[i], &[&agent]), CONSTRAINT_TOKEN_OWNER);

    // Wallet B with wallet A's policy: seeds mismatch.
    let mut i = f.ix(f.merchant_ata, f.merchant, 1, Pubkey::new_unique());
    i.accounts[1].pubkey = wallet_b;
    i.accounts[4].pubkey = src_b;
    anchor_code(f.env.send(&[i], &[&agent]), CONSTRAINT_SEEDS);

    // Wallet B with its own (non-existent) policy for this agent.
    let mut i = f.ix(f.merchant_ata, f.merchant, 1, Pubkey::new_unique());
    i.accounts[1].pubkey = wallet_b;
    i.accounts[2].pubkey = agent_pda(&wallet_b, &agent.pubkey());
    i.accounts[4].pubkey = src_b;
    anchor_code(f.env.send(&[i], &[&agent]), ACCOUNT_NOT_INITIALIZED);
    assert_eq!(f.env.token(&src_b).amount, 1_000_000);
}

#[test]
fn other_key_cannot_use_agent_policy() {
    let mut f = fixture();
    let thief = Keypair::new();
    f.env.svm.airdrop(&thief.pubkey(), 1_000_000_000).unwrap();
    let mut i = f.ix(f.merchant_ata, f.merchant, 1, Pubkey::new_unique());
    i.accounts[0].pubkey = thief.pubkey();
    anchor_code(f.env.send(&[i], &[&thief]), CONSTRAINT_SEEDS);
}
