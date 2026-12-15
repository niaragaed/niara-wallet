//! `execute_proposal` (W7j): the owner approves with the passkey an action an
//! agent proposed (approval link); the agent is named in the passkey
//! challenge, must be active on this wallet, and is emitted in
//! `AgentProposalExecuted`.
mod common;

use anchor_lang::{
    prelude::Pubkey, solana_program::instruction::AccountMeta, AnchorDeserialize, Discriminator,
};
use common::*;
use niara_wallet::{
    error::WalletError,
    events::{AgentProposalExecuted, OwnerActionExecuted},
    AgentLimits, MintLimit, WalletAction,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

const ACCOUNT_NOT_INITIALIZED: u32 = 3012;
const CONSTRAINT_SEEDS: u32 = 2006;

struct Fixture {
    env: Env,
    wallet: Pubkey,
    agent: Keypair,
    mint: Pubkey,
    source: Pubkey,
    recipient: Pubkey,
    dest: Pubkey,
}

fn limits(mint: Pubkey, expires_at: i64) -> AgentLimits {
    AgentLimits {
        mints: vec![MintLimit { mint, max_per_payment: 1_000, daily_cap: 5_000 }],
        recipients: vec![],
        expires_at,
    }
}

fn fixture() -> Fixture {
    let mut env = Env::new();
    let pk = TestPasskey::new("owner");
    let wallet = env.create_wallet(&pk);
    let agent = Keypair::new();
    let mint = env.create_mint(&spl_token_id(), 6);
    let source = env.create_token_account(&spl_token_id(), &mint, &wallet, 10_000_000);
    let recipient = Pubkey::new_unique();
    let dest = env.create_token_account(&spl_token_id(), &mint, &recipient, 0);
    let mut f = Fixture { env, wallet, agent, mint, source, recipient, dest };
    let a = f.agent.pubkey();
    f.add_agent(a);
    f
}

impl Fixture {
    fn add_agent(&mut self, agent: Pubkey) {
        let exp = self.env.now() + 3 * DAY;
        let action = WalletAction::AddAgent { agent, limits: limits(self.mint, exp) };
        let policy = agent_pda(&self.wallet, &agent);
        let pk = TestPasskey::new("owner");
        assert_ok(self.env.exec(&pk, &self.wallet, action, vec![w(policy)]));
    }

    /// A payment over the agent's per-payment maximum: what an agent asks the owner for.
    fn payment(&self, amount: u64) -> (WalletAction, Vec<AccountMeta>) {
        let a = WalletAction::TransferToken {
            mint: self.mint,
            recipient: self.recipient,
            amount,
            decimals: 6,
            reference: Some(Pubkey::new_unique()),
        };
        let reference = match &a {
            WalletAction::TransferToken { reference, .. } => reference.unwrap(),
            _ => unreachable!(),
        };
        (a, vec![w(self.source), r(self.mint), w(self.dest), r(spl_token_id()), r(reference)])
    }

    fn propose(&mut self, agent: &Pubkey, action: WalletAction, rem: Vec<AccountMeta>) -> litesvm::types::TransactionResult {
        let pk = TestPasskey::new("owner");
        let wallet = self.wallet;
        self.env.exec_proposal(&pk, &wallet, agent, action, rem)
    }
}

fn log_event<E: AnchorDeserialize + Discriminator>(meta: &litesvm::types::TransactionMetadata) -> Option<E> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    meta.logs.iter().filter_map(|l| l.strip_prefix("Program data: ")).find_map(|b| {
        let d = STANDARD.decode(b).ok()?;
        d.starts_with(E::DISCRIMINATOR).then(|| E::try_from_slice(&d[8..]).unwrap())
    })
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

#[test]
fn an_approved_proposal_pays_and_names_the_agent() {
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let (a, rem) = f.payment(50_000);
    let meta = f.propose(&agent, a, rem).expect("approved proposal");
    assert_eq!(f.env.token(&f.dest).amount, 50_000);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 2);

    let owner: OwnerActionExecuted = log_event(&meta).expect("OwnerActionExecuted");
    assert_eq!((owner.wallet, owner.nonce, owner.kind, owner.approvals), (f.wallet, 1, 1, 1));
    let origin: AgentProposalExecuted = log_event(&meta).expect("AgentProposalExecuted");
    assert_eq!((origin.wallet, origin.nonce, origin.kind, origin.agent), (f.wallet, 1, 1, agent));

    // A plain owner payment names no agent.
    let (a, rem) = f.payment(10);
    let pk = TestPasskey::new("owner");
    let meta = f.env.exec(&pk, &f.wallet, a, rem).expect("owner payment");
    assert!(log_event::<OwnerActionExecuted>(&meta).is_some());
    assert!(log_event::<AgentProposalExecuted>(&meta).is_none());
    println!("CU execute_proposal token transfer: {}", {
        let (a, rem) = f.payment(10);
        f.propose(&agent, a, rem).unwrap().compute_units_consumed
    });
    println!("CU execute token transfer: {}", meta.compute_units_consumed);
}

#[test]
fn a_proposed_sol_payment_and_a_change_of_its_own_limits() {
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let to = Pubkey::new_unique();
    let before = f.env.lamports(&f.wallet);
    let a = WalletAction::TransferSol { recipient: to, lamports: 7_000_000, reference: None };
    assert_ok(f.propose(&agent, a, vec![w(to)]));
    assert_eq!(f.env.lamports(&to), 7_000_000);
    assert_eq!(f.env.lamports(&f.wallet), before - 7_000_000);

    let exp = f.env.now() + 9 * DAY;
    let a = WalletAction::UpdateAgentLimits { agent, limits: limits(f.mint, exp) };
    let policy = agent_pda(&f.wallet, &agent);
    let meta = f.propose(&agent, a, vec![w(policy)]).expect("own limits");
    assert_eq!(f.env.policy(&policy).expires_at, exp);
    let origin: AgentProposalExecuted = log_event(&meta).expect("event");
    assert_eq!((origin.kind, origin.agent), (7, agent));
}

#[test]
fn an_agent_proposes_only_payments_or_its_own_limits() {
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let other = Pubkey::new_unique();
    f.add_agent(other);
    let other_policy = agent_pda(&f.wallet, &other);
    let pk2 = TestPasskey::new("second");
    let refused: Vec<(WalletAction, Vec<AccountMeta>)> = vec![
        (WalletAction::UpdateAgentLimits { agent: other, limits: limits(f.mint, f.env.now() + DAY) }, vec![w(other_policy)]),
        (WalletAction::RevokeAgent { agent: other }, vec![w(other_policy)]),
        (WalletAction::AddAgent { agent: Pubkey::new_unique(), limits: limits(f.mint, f.env.now() + DAY) }, vec![]),
        (WalletAction::AddPasskey { passkey: pk2.record() }, vec![w(device_history_pda(&f.wallet))]),
        (WalletAction::RegisterAlias { handle: "ana".into() }, vec![]),
    ];
    for (a, rem) in refused {
        assert_wallet_err(f.propose(&agent, a, rem), WalletError::ProposalNotAllowed);
    }
    assert_eq!(f.env.wallet(&f.wallet).nonce, 2, "nothing ran");
}

#[test]
fn the_agent_is_part_of_the_passkey_challenge() {
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let other = Pubkey::new_unique();
    f.add_agent(other);
    let pk = TestPasskey::new("owner");
    let wallet = f.wallet;

    // Signed naming `agent`, submitted with the other agent's policy.
    let (a, rem) = f.payment(1);
    let opts = Opts { origin_agent: Some(agent), ..Opts::default() };
    let s = f.env.sign_proposal_by(&[(&pk, &opts)], &wallet, &other, &a, rem);
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::ChallengeMismatch);

    // A plain execute challenge submitted as a proposal.
    let (a, rem) = f.payment(1);
    let s = f.env.sign_proposal_by(&[(&pk, &Opts::default())], &wallet, &agent, &a, rem);
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::ChallengeMismatch);

    // A proposal challenge submitted as a plain execute (the origin dropped).
    let (a, rem) = f.payment(1);
    let s = f.env.sign_execute(&pk, &wallet, &a, rem, &opts);
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::ChallengeMismatch);

    assert_eq!(f.env.token(&f.dest).amount, 0);
    // The right pairing runs.
    let (a, rem) = f.payment(1);
    assert_ok(f.propose(&agent, a, rem));
}

#[test]
fn only_an_active_agent_of_this_wallet_can_be_the_origin() {
    let mut f = fixture();
    let agent = f.agent.pubkey();

    // No policy at all.
    let stranger = Pubkey::new_unique();
    let (a, rem) = f.payment(1);
    anchor_code(f.propose(&stranger, a, rem), ACCOUNT_NOT_INITIALIZED);

    // An agent of another wallet.
    let pk_b = TestPasskey::new("other owner");
    let wallet_b = f.env.create_wallet(&pk_b);
    let foreign = Pubkey::new_unique();
    let exp = f.env.now() + DAY;
    let action = WalletAction::AddAgent { agent: foreign, limits: limits(f.mint, exp) };
    let foreign_policy = agent_pda(&wallet_b, &foreign);
    assert_ok(f.env.exec(&pk_b, &wallet_b, action, vec![w(foreign_policy)]));
    let (a, rem) = f.payment(1);
    let pk = TestPasskey::new("owner");
    let opts = Opts { origin_agent: Some(foreign), ..Opts::default() };
    let nonce = f.env.wallet(&f.wallet).nonce;
    let expires_at = f.env.now() + 300;
    let (sig, cdj) = f.env.assertion(&pk, &f.wallet, &a, nonce, expires_at, &opts);
    let pre = secp256r1_multi_ix(&[sig]);
    let ex = f.env.proposal_ix(&f.wallet, &foreign, &foreign_policy, &a, nonce, expires_at, vec![cdj], rem.clone());
    anchor_code(f.env.relay(&[pre.clone(), ex]), CONSTRAINT_SEEDS);
    // The origin argument must be the policy's own agent.
    let ex = f.env.proposal_ix(&f.wallet, &foreign, &agent_pda(&f.wallet, &agent), &a, nonce, expires_at, vec![], rem);
    anchor_code(f.env.relay(&[pre, ex]), CONSTRAINT_SEEDS);

    // Expired.
    f.env.warp(3 * DAY + 1);
    let (a, rem) = f.payment(1);
    assert_wallet_err(f.propose(&agent, a, rem), WalletError::AgentExpired);

    // Revoked (a fresh agent, then revoked by the owner).
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let policy = agent_pda(&f.wallet, &agent);
    let pk = TestPasskey::new("owner");
    assert_ok(f.env.exec(&pk, &f.wallet, WalletAction::RevokeAgent { agent }, vec![w(policy)]));
    let (a, rem) = f.payment(1);
    assert_wallet_err(f.propose(&agent, a, rem), WalletError::AgentRevoked);
    assert_eq!(f.env.token(&f.dest).amount, 0);
}

#[test]
fn one_owner_instruction_per_transaction() {
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let pk = TestPasskey::new("owner");
    let wallet = f.wallet;
    let (a, rem) = f.payment(1);
    let opts = Opts { origin_agent: Some(agent), ..Opts::default() };
    let s = f.env.sign_proposal_by(&[(&pk, &opts)], &wallet, &agent, &a, rem.clone());
    let plain = f.env.sign_execute(&pk, &wallet, &a, rem, &Opts::default());
    assert_wallet_err(
        f.env.relay(&[s.precompile.clone(), s.execute.clone(), plain.execute]),
        WalletError::ExecuteCount,
    );
    let again = s.execute.clone();
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute, again]), WalletError::ExecuteCount);
}

#[test]
fn a_proposal_needs_the_same_approvals_as_execute() {
    // A wallet with two passkeys and threshold 2, no allowance: one device
    // cannot approve an agent's payment alone, both can.
    let mut f = fixture();
    let agent = f.agent.pubkey();
    let b = TestPasskey::new("b");
    let pk = TestPasskey::new("owner");
    let wallet = f.wallet;
    assert_ok(f.env.exec(&pk, &wallet, WalletAction::AddPasskey { passkey: b.record() }, vec![]));
    let set = WalletAction::SetPolicy { threshold: 2, sol_daily_allowance: 0, allowances: vec![] };
    assert_ok(f.env.exec(&pk, &wallet, set, vec![]));

    let (a, rem) = f.payment(5);
    assert_wallet_err(f.propose(&agent, a, rem), WalletError::NotEnoughApprovals);
    let (a, rem) = f.payment(5);
    let opts = Opts { origin_agent: Some(agent), ..Opts::default() };
    let s = f.env.sign_proposal_by(&[(&pk, &opts), (&b, &opts)], &wallet, &agent, &a, rem);
    let meta = f.env.relay(&[s.precompile, s.execute]).expect("two devices");
    let owner: OwnerActionExecuted = log_event(&meta).unwrap();
    assert_eq!(owner.approvals, 2);
    assert_eq!(log_event::<AgentProposalExecuted>(&meta).unwrap().agent, agent);
}
