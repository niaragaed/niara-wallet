//! Every owner action through `execute`, success and failure paths.
mod common;

use anchor_lang::{prelude::Pubkey, solana_program::program_option::COption};
use common::*;
use niara_wallet::{error::WalletError, AgentLimits, MintLimit, WalletAction};

struct Fixture {
    env: Env,
    pk: TestPasskey,
    wallet: Pubkey,
}

fn fixture() -> Fixture {
    let mut env = Env::new();
    let pk = TestPasskey::new("owner");
    let wallet = env.create_wallet(&pk);
    Fixture { env, pk, wallet }
}

impl Fixture {
    fn exec(&mut self, action: WalletAction, rem: Vec<anchor_lang::solana_program::instruction::AccountMeta>) -> litesvm::types::TransactionResult {
        self.env.exec(&self.pk, &self.wallet, action, rem)
    }
}

// ------------------------------------------------------------ SOL

#[test]
fn transfer_sol_with_and_without_reference() {
    let mut f = fixture();
    let to = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    assert_ok(f.exec(a, vec![w(to)]));
    assert_eq!(f.env.lamports(&to), 1_000_000_000);

    let reference = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 5, reference: Some(reference) };
    assert_ok(f.exec(a, vec![w(to), r(reference)]));
    assert_eq!(f.env.lamports(&to), 1_000_000_005);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 2);
}

#[test]
fn transfer_sol_reference_checks() {
    let mut f = fixture();
    let to = Pubkey::new_unique();
    let reference = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: Some(reference) };
    // Different reference account.
    assert_wallet_err(f.exec(a.clone(), vec![w(to), r(Pubkey::new_unique())]), WalletError::InvalidReference);
    // Writable reference.
    assert_wallet_err(f.exec(a.clone(), vec![w(to), w(reference)]), WalletError::InvalidReference);
    // Signed reference but account missing.
    assert_wallet_err(f.exec(a, vec![w(to)]), WalletError::InvalidActionAccount);
    // Unsigned reference but account passed.
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    assert_wallet_err(f.exec(a, vec![w(to), r(reference)]), WalletError::UnexpectedAccounts);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 0);
}

#[test]
fn transfer_sol_keeps_wallet_rent_exempt() {
    let mut f = fixture();
    let to = Pubkey::new_unique();
    let all = f.env.lamports(&f.wallet);
    let a = WalletAction::TransferSol { recipient: to, lamports: all, reference: None };
    assert_wallet_err(f.exec(a, vec![w(to)]), WalletError::InsufficientFunds);
}

#[test]
fn transfer_sol_rejects_wrong_recipient_account_and_self() {
    let mut f = fixture();
    let to = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    assert_wallet_err(f.exec(a.clone(), vec![w(Pubkey::new_unique())]), WalletError::InvalidActionAccount);
    assert_wallet_err(f.exec(a, vec![r(to)]), WalletError::InvalidActionAccount);
    let wallet = f.wallet;
    let a = WalletAction::TransferSol { recipient: wallet, lamports: 1, reference: None };
    assert_wallet_err(f.exec(a, vec![w(wallet)]), WalletError::SelfTransfer);
    assert_wallet_err(
        f.exec(WalletAction::TransferSol { recipient: to, lamports: 0, reference: None }, vec![w(to)]),
        WalletError::ZeroAmount,
    );
}

// ------------------------------------------------------------ tokens

struct Tokens {
    program: Pubkey,
    mint: Pubkey,
    source: Pubkey,
    recipient: Pubkey,
    dest: Pubkey,
}

fn tokens(f: &mut Fixture, program: Pubkey) -> Tokens {
    let mint = f.env.create_mint(&program, 6);
    let wallet = f.wallet;
    let source = f.env.create_token_account(&program, &mint, &wallet, 1_000_000);
    let recipient = Pubkey::new_unique();
    let dest = f.env.create_token_account(&program, &mint, &recipient, 0);
    Tokens { program, mint, source, recipient, dest }
}

fn transfer(t: &Tokens, amount: u64, reference: Option<Pubkey>) -> WalletAction {
    WalletAction::TransferToken { mint: t.mint, recipient: t.recipient, amount, decimals: 6, reference }
}

fn transfer_accounts(t: &Tokens, reference: Option<Pubkey>) -> Vec<anchor_lang::solana_program::instruction::AccountMeta> {
    let mut v = vec![w(t.source), r(t.mint), w(t.dest), r(t.program)];
    if let Some(x) = reference {
        v.push(r(x));
    }
    v
}

fn token_transfer_works(program: Pubkey) {
    let mut f = fixture();
    let t = tokens(&mut f, program);
    assert_ok(f.exec(transfer(&t, 250_000, None), transfer_accounts(&t, None)));
    assert_eq!(f.env.token(&t.source).amount, 750_000);
    assert_eq!(f.env.token(&t.dest).amount, 250_000);

    let reference = Pubkey::new_unique();
    assert_ok(f.exec(transfer(&t, 1, Some(reference)), transfer_accounts(&t, Some(reference))));
    assert_eq!(f.env.token(&t.dest).amount, 250_001);
}

#[test]
fn transfer_spl_token() {
    token_transfer_works(spl_token_id());
}

#[test]
fn transfer_token_2022() {
    token_transfer_works(token_2022_id());
}

#[test]
fn transfer_token_checks() {
    let mut f = fixture();
    let t = tokens(&mut f, spl_token_id());

    // Destination owned by someone else than the signed recipient.
    let other = Pubkey::new_unique();
    let other_dest = f.env.create_token_account(&t.program, &t.mint, &other, 0);
    let mut acc = transfer_accounts(&t, None);
    acc[2] = w(other_dest);
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::RecipientMismatch);

    // Source not owned by the wallet.
    let foreign = f.env.create_token_account(&t.program, &t.mint, &Pubkey::new_unique(), 10);
    let mut acc = transfer_accounts(&t, None);
    acc[0] = w(foreign);
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::NotWalletTokenAccount);

    // Mint account differs from the signed mint.
    let mint2 = f.env.create_mint(&t.program, 6);
    let mut acc = transfer_accounts(&t, None);
    acc[1] = r(mint2);
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::MintMismatch);

    // Token accounts of another mint.
    let wallet = f.wallet;
    let src2 = f.env.create_token_account(&t.program, &mint2, &wallet, 10);
    let mut acc = transfer_accounts(&t, None);
    acc[0] = w(src2);
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::MintMismatch);

    // Token program that does not own the accounts.
    let mut acc = transfer_accounts(&t, None);
    acc[3] = r(token_2022_id());
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::MintMismatch);

    // Not a token program at all.
    let mut acc = transfer_accounts(&t, None);
    acc[3] = r(Pubkey::new_unique());
    assert_wallet_err(f.exec(transfer(&t, 1, None), acc), WalletError::InvalidActionAccount);

    // Wrong decimals: rejected by transfer_checked itself.
    let a = WalletAction::TransferToken { mint: t.mint, recipient: t.recipient, amount: 1, decimals: 9, reference: None };
    assert_failed_at(f.exec(a, transfer_accounts(&t, None)), 1);

    assert_eq!(f.env.token(&t.source).amount, 1_000_000);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 0);
}

fn approve_revoke_works(program: Pubkey) {
    let mut f = fixture();
    let t = tokens(&mut f, program);
    let delegate = Pubkey::new_unique();
    let a = WalletAction::Approve { token_account: t.source, delegate, amount: 500, decimals: 6 };
    assert_ok(f.exec(a, vec![w(t.source), r(t.mint), r(delegate), r(t.program)]));
    let acc = f.env.token(&t.source);
    assert_eq!(acc.delegate, COption::Some(delegate));
    assert_eq!(acc.delegated_amount, 500);

    let a = WalletAction::Revoke { token_account: t.source };
    assert_ok(f.exec(a, vec![w(t.source), r(t.program)]));
    let acc = f.env.token(&t.source);
    assert_eq!(acc.delegate, COption::None);
    assert_eq!(acc.delegated_amount, 0);
}

#[test]
fn approve_checked_and_revoke_spl() {
    approve_revoke_works(spl_token_id());
}

#[test]
fn approve_checked_and_revoke_2022() {
    approve_revoke_works(token_2022_id());
}

#[test]
fn approve_rejects_foreign_account_and_wrong_delegate() {
    let mut f = fixture();
    let t = tokens(&mut f, spl_token_id());
    let delegate = Pubkey::new_unique();
    let a = WalletAction::Approve { token_account: t.dest, delegate, amount: 1, decimals: 6 };
    assert_wallet_err(
        f.exec(a, vec![w(t.dest), r(t.mint), r(delegate), r(t.program)]),
        WalletError::NotWalletTokenAccount,
    );
    let a = WalletAction::Approve { token_account: t.source, delegate, amount: 1, decimals: 6 };
    assert_wallet_err(
        f.exec(a, vec![w(t.source), r(t.mint), r(Pubkey::new_unique()), r(t.program)]),
        WalletError::InvalidActionAccount,
    );
    let a = WalletAction::Revoke { token_account: t.dest };
    assert_wallet_err(f.exec(a, vec![w(t.dest), r(t.program)]), WalletError::NotWalletTokenAccount);
}

// ------------------------------------------------------------ passkeys

#[test]
fn add_passkey_then_it_signs() {
    let mut f = fixture();
    let second = TestPasskey::new("second device");
    assert_ok(f.exec(WalletAction::AddPasskey { passkey: second.record() }, vec![]));
    let wallet = f.env.wallet(&f.wallet);
    assert_eq!(wallet.passkeys.len(), 2);
    assert_eq!(wallet.passkeys[1], second.record());

    let to = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    let wallet = f.wallet;
    assert_ok(f.env.exec(&second, &wallet, a, vec![w(to)]));
    assert_eq!(f.env.lamports(&to), 1_000_000_000);
}

#[test]
fn add_passkey_checks() {
    let mut f = fixture();
    assert_wallet_err(
        f.exec(WalletAction::AddPasskey { passkey: f.pk.record() }, vec![]),
        WalletError::DuplicatePasskey,
    );
    let mut bad = TestPasskey::new("bad").record();
    bad.pubkey[0] = 0x04;
    assert_wallet_err(f.exec(WalletAction::AddPasskey { passkey: bad }, vec![]), WalletError::InvalidPasskey);
    for i in 0..3 {
        let k = TestPasskey::new(&format!("k{i}"));
        assert_ok(f.exec(WalletAction::AddPasskey { passkey: k.record() }, vec![]));
    }
    let fifth = TestPasskey::new("fifth");
    assert_wallet_err(
        f.exec(WalletAction::AddPasskey { passkey: fifth.record() }, vec![]),
        WalletError::TooManyPasskeys,
    );
    assert_wallet_err(
        f.exec(WalletAction::AddPasskey { passkey: fifth.record() }, vec![w(Pubkey::new_unique())]),
        WalletError::UnexpectedAccounts,
    );
}

#[test]
fn remove_first_passkey_keeps_address_and_locks_it_out() {
    let mut f = fixture();
    let second = TestPasskey::new("second device");
    assert_ok(f.exec(WalletAction::AddPasskey { passkey: second.record() }, vec![]));
    // The second key removes the first one.
    let wallet = f.wallet;
    let first = f.pk.pubkey;
    assert_ok(f.env.exec(&second, &wallet, WalletAction::RemovePasskey { pubkey: first }, vec![]));
    let state = f.env.wallet(&wallet);
    assert_eq!(state.passkeys, vec![second.record()]);
    assert_eq!(state.id, sha256(&first), "address seed is kept");

    let to = Pubkey::new_unique();
    let a = WalletAction::TransferSol { recipient: to, lamports: 1_000_000_000, reference: None };
    assert_wallet_err(f.exec(a.clone(), vec![w(to)]), WalletError::UnknownPasskey);
    assert_ok(f.env.exec(&second, &wallet, a, vec![w(to)]));
}

#[test]
fn removing_last_passkey_rejected() {
    let mut f = fixture();
    let pubkey = f.pk.pubkey;
    assert_wallet_err(f.exec(WalletAction::RemovePasskey { pubkey }, vec![]), WalletError::LastPasskey);
    assert_eq!(f.env.wallet(&f.wallet).passkeys.len(), 1);
    let unknown = TestPasskey::new("unknown").pubkey;
    assert_wallet_err(f.exec(WalletAction::RemovePasskey { pubkey: unknown }, vec![]), WalletError::PasskeyNotFound);
}

// ------------------------------------------------------------ agents

fn limits(mint: Pubkey, now: i64) -> AgentLimits {
    AgentLimits {
        mints: vec![MintLimit { mint, max_per_payment: 100, daily_cap: 250 }],
        recipients: vec![],
        expires_at: now + 7 * DAY,
    }
}

#[test]
fn add_update_revoke_agent() {
    let mut f = fixture();
    let agent = Pubkey::new_unique();
    let mint = Pubkey::new_unique();
    let policy = agent_pda(&f.wallet, &agent);
    let now = f.env.now();

    assert_ok(f.exec(WalletAction::AddAgent { agent, limits: limits(mint, now) }, vec![w(policy)]));
    let p = f.env.policy(&policy);
    assert_eq!((p.wallet, p.agent, p.revoked), (f.wallet, agent, false));
    assert_eq!(p.expires_at, now + 7 * DAY);
    assert_eq!(p.day_index, now / DAY);
    assert_eq!(p.mints.len(), 1);
    assert_eq!((p.mints[0].max_per_payment, p.mints[0].daily_cap, p.mints[0].spent_today), (100, 250, 0));

    // Same agent twice.
    assert_wallet_err(
        f.exec(WalletAction::AddAgent { agent, limits: limits(mint, now) }, vec![w(policy)]),
        WalletError::AccountInUse,
    );

    let mint2 = Pubkey::new_unique();
    let recipient = Pubkey::new_unique();
    let new_limits = AgentLimits {
        mints: vec![
            MintLimit { mint, max_per_payment: 10, daily_cap: 20 },
            MintLimit { mint: mint2, max_per_payment: 5, daily_cap: 5 },
        ],
        recipients: vec![recipient],
        expires_at: now + DAY,
    };
    assert_ok(f.exec(WalletAction::UpdateAgentLimits { agent, limits: new_limits }, vec![w(policy)]));
    let p = f.env.policy(&policy);
    assert_eq!(p.mints.len(), 2);
    assert_eq!(p.mints[0].daily_cap, 20);
    assert_eq!(p.recipients, vec![recipient]);
    assert_eq!(p.expires_at, now + DAY);

    assert_ok(f.exec(WalletAction::RevokeAgent { agent }, vec![w(policy)]));
    assert!(f.env.policy(&policy).revoked);
    assert_wallet_err(f.exec(WalletAction::RevokeAgent { agent }, vec![w(policy)]), WalletError::AgentRevoked);
    assert_wallet_err(
        f.exec(WalletAction::UpdateAgentLimits { agent, limits: limits(mint, now) }, vec![w(policy)]),
        WalletError::AgentRevoked,
    );
}

#[test]
fn agent_limits_validation() {
    let mut f = fixture();
    let agent = Pubkey::new_unique();
    let mint = Pubkey::new_unique();
    let policy = agent_pda(&f.wallet, &agent);
    let now = f.env.now();
    let m = |max, cap| MintLimit { mint: Pubkey::new_unique(), max_per_payment: max, daily_cap: cap };
    let cases = vec![
        (AgentLimits { mints: vec![], recipients: vec![], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: (0..5).map(|_| m(1, 1)).collect(), recipients: vec![], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![m(0, 1)], recipients: vec![], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![m(2, 1)], recipients: vec![], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![MintLimit { mint, max_per_payment: 1, daily_cap: 1 }; 2], recipients: vec![], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![m(1, 1)], recipients: (0..9).map(|_| Pubkey::new_unique()).collect(), expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![m(1, 1)], recipients: vec![mint, mint], expires_at: now + DAY }, WalletError::InvalidAgentLimits),
        (AgentLimits { mints: vec![m(1, 1)], recipients: vec![], expires_at: now }, WalletError::InvalidAgentExpiry),
    ];
    for (l, e) in cases {
        assert_wallet_err(f.exec(WalletAction::AddAgent { agent, limits: l }, vec![w(policy)]), e);
    }
    // Wrong PDA for the agent.
    let other = agent_pda(&f.wallet, &Pubkey::new_unique());
    assert_wallet_err(
        f.exec(WalletAction::AddAgent { agent, limits: limits(mint, now) }, vec![w(other)]),
        WalletError::InvalidActionAccount,
    );
    // The wallet itself or the default key as agent.
    let wallet = f.wallet;
    assert_wallet_err(
        f.exec(WalletAction::AddAgent { agent: wallet, limits: limits(mint, now) }, vec![w(agent_pda(&wallet, &wallet))]),
        WalletError::InvalidAgent,
    );
    assert_eq!(f.env.wallet(&f.wallet).nonce, 0);
}

#[test]
fn add_agent_works_on_prefunded_pda() {
    // Someone sends lamports to the policy address first (griefing attempt).
    let mut f = fixture();
    let agent = Pubkey::new_unique();
    let policy = agent_pda(&f.wallet, &agent);
    f.env.svm.airdrop(&policy, 1_000_000).unwrap();
    let now = f.env.now();
    assert_ok(f.exec(WalletAction::AddAgent { agent, limits: limits(Pubkey::new_unique(), now) }, vec![w(policy)]));
    assert_eq!(f.env.policy(&policy).agent, agent);
}

#[test]
fn agent_management_is_per_wallet() {
    // Owner of wallet B cannot revoke or update wallet A's agent.
    let mut f = fixture();
    let agent = Pubkey::new_unique();
    let policy_a = agent_pda(&f.wallet, &agent);
    let now = f.env.now();
    assert_ok(f.exec(WalletAction::AddAgent { agent, limits: limits(Pubkey::new_unique(), now) }, vec![w(policy_a)]));

    let pk_b = TestPasskey::new("bob");
    let wallet_b = f.env.create_wallet(&pk_b);
    assert_wallet_err(
        f.env.exec(&pk_b, &wallet_b, WalletAction::RevokeAgent { agent }, vec![w(policy_a)]),
        WalletError::InvalidActionAccount,
    );
    assert!(!f.env.policy(&policy_a).revoked);
}
