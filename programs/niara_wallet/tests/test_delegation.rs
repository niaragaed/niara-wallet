//! D3 scoped delegation (spec §4, §15.3): allowlisted delegates only, an
//! amount and an expiry per delegation, a record per delegation, the threshold
//! to grant, one approval to revoke, and the permissionless expiry crank.
mod common;

use anchor_lang::{
    prelude::Pubkey,
    solana_program::{instruction::AccountMeta, program_option::COption, system_program},
};
use common::*;
use litesvm::types::TransactionResult;
use niara_wallet::{
    accounts, error::WalletError, instruction, DailyAllowance, Delegation, WalletAction,
    MAX_DELEGATION_SECS,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

struct Fixture {
    env: Env,
    a: TestPasskey,
    b: TestPasskey,
    wallet: Pubkey,
    program: Pubkey,
    mint: Pubkey,
    source: Pubkey,
    chain_tag: String,
}

fn fixture_with(program: Pubkey, chain_tag: &str) -> Fixture {
    let mut env = Env::with_chain_tag(chain_tag);
    let a = TestPasskey::new("device A");
    let b = TestPasskey::new("device B");
    let wallet = env.create_wallet(&a);
    let mint = env.create_mint(&program, 6);
    let source = env.create_token_account(&program, &mint, &wallet, 1_000_000);
    Fixture { env, a, b, wallet, program, mint, source, chain_tag: chain_tag.into() }
}

fn fixture() -> Fixture {
    fixture_with(spl_token_id(), CHAIN_TAG)
}

impl Fixture {
    fn record(&self) -> Pubkey {
        delegation_pda(&self.wallet, &self.mint, &EXCHANGE)
    }

    fn grant(&self, delegate: Pubkey, amount: u64, expires_at: i64) -> (WalletAction, Vec<AccountMeta>) {
        (
            WalletAction::ApproveDelegation { token_account: self.source, delegate, amount, decimals: 6, expires_at },
            vec![
                w(self.source),
                r(self.mint),
                r(delegate),
                r(self.program),
                w(delegation_pda(&self.wallet, &self.mint, &delegate)),
            ],
        )
    }

    fn by(&mut self, who: &[&str], (action, rem): (WalletAction, Vec<AccountMeta>)) -> TransactionResult {
        let keys: Vec<&TestPasskey> = who.iter().map(|n| if *n == "a" { &self.a } else { &self.b }).collect();
        let wallet = self.wallet;
        let opts = Opts { chain_tag: self.chain_tag.clone(), ..Opts::default() };
        let list: Vec<_> = keys.iter().map(|pk| (*pk, &opts)).collect();
        let s = self.env.sign_execute_by(&list, &wallet, &action, rem);
        self.env.relay(&[s.precompile, s.execute])
    }

    fn revoke(&mut self, who: &str, with_record: Option<Pubkey>) -> TransactionResult {
        let mut rem = vec![w(self.source), r(self.program)];
        if let Some(refund) = with_record {
            rem.push(w(self.record()));
            rem.push(w(refund));
        }
        self.by(&[who], (WalletAction::Revoke { token_account: self.source }, rem))
    }

    fn delegation(&self) -> Option<Delegation> {
        self.env
            .svm
            .get_account(&self.record())
            .filter(|a| !a.data.is_empty())
            .map(|_| self.env.fetch(&self.record()))
    }

    fn expire_ix(&self, rent_payer: Pubkey, token_program: Pubkey) -> anchor_lang::solana_program::instruction::Instruction {
        ix(
            accounts::ExpireDelegation {
                delegation: self.record(),
                wallet: self.wallet,
                token_account: self.source,
                rent_payer,
                token_program,
                event_authority: event_authority(),
                program: program_id(),
            },
            instruction::ExpireDelegation {},
        )
    }

    /// The expiry crank, sent and paid by a stranger.
    fn expire(&mut self, rent_payer: Pubkey, token_program: Pubkey) -> TransactionResult {
        let stranger = Keypair::new();
        self.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
        let i = self.expire_ix(rent_payer, token_program);
        self.env.send(&[i], &[&stranger])
    }

    /// Passkeys A and B, threshold 2.
    fn two_of_two(&mut self) {
        let b = self.b.record();
        assert_ok(self.by(&["a"], (WalletAction::AddPasskey { passkey: b }, vec![])));
        let policy = WalletAction::SetPolicy { threshold: 2, sol_daily_allowance: 0, allowances: Vec::<DailyAllowance>::new() };
        assert_ok(self.by(&["a"], (policy, vec![])));
    }
}

fn grant_works(program: Pubkey) {
    let mut f = fixture_with(program, CHAIN_TAG);
    let expires_at = f.env.now() + 7 * DAY;
    let relayer = f.env.relayer.pubkey();
    let before = f.env.lamports(&relayer);
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, expires_at)));

    let t = f.env.token(&f.source);
    assert_eq!(t.delegate, COption::Some(EXCHANGE));
    assert_eq!(t.delegated_amount, 500);
    let d = f.delegation().expect("record written");
    assert_eq!((d.version, d.wallet, d.token_account, d.mint, d.delegate), (1, f.wallet, f.source, f.mint, EXCHANGE));
    assert_eq!((d.amount, d.expires_at, d.approved_at, d.rent_payer), (500, expires_at, f.env.now(), relayer));
    let rent = f.env.lamports(&f.record());
    assert!(rent > 0 && before - f.env.lamports(&relayer) >= rent, "the relayer paid the record's rent");
}

#[test]
fn grant_to_the_allowlisted_authority_spl() {
    grant_works(spl_token_id());
}

#[test]
fn grant_to_the_allowlisted_authority_token_2022() {
    grant_works(token_2022_id());
}

#[test]
fn delegate_outside_the_allowlist_refused() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    let stranger = Pubkey::new_unique();
    assert_wallet_err(f.by(&["a"], f.grant(stranger, 500, exp)), WalletError::DelegateNotAllowed);
    // Not even the wallet itself or the system program.
    let wallet = f.wallet;
    assert_wallet_err(f.by(&["a"], f.grant(wallet, 500, exp)), WalletError::DelegateNotAllowed);
    assert_wallet_err(f.by(&["a"], f.grant(system_program::ID, 500, exp)), WalletError::DelegateNotAllowed);
    assert_eq!(f.env.token(&f.source).delegate, COption::None);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 0, "nothing ran");
}

#[test]
fn allowlist_is_per_cluster() {
    // The devnet authority is not a delegate on any other cluster.
    let mut f = fixture_with(spl_token_id(), "solana:mainnet");
    let exp = f.env.now() + DAY;
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 500, exp)), WalletError::DelegateNotAllowed);
}

#[test]
fn amount_and_expiry_checked() {
    let mut f = fixture();
    let now = f.env.now();
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 0, now + DAY)), WalletError::ZeroAmount);
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 1, now)), WalletError::InvalidDelegationExpiry);
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 1, now - 1)), WalletError::InvalidDelegationExpiry);
    assert_wallet_err(
        f.by(&["a"], f.grant(EXCHANGE, 1, now + MAX_DELEGATION_SECS + 1)),
        WalletError::InvalidDelegationExpiry,
    );
    assert_eq!(MAX_DELEGATION_SECS, 30 * DAY, "DL2 proposal: 30 days");
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 1, now + MAX_DELEGATION_SECS)));
}

#[test]
fn accounts_checked() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    // Record at another address.
    let (a, mut rem) = f.grant(EXCHANGE, 5, exp);
    rem[4] = w(Pubkey::new_unique());
    assert_wallet_err(f.by(&["a"], (a, rem)), WalletError::InvalidActionAccount);
    // Record missing.
    let (a, mut rem) = f.grant(EXCHANGE, 5, exp);
    rem.pop();
    assert_wallet_err(f.by(&["a"], (a, rem)), WalletError::InvalidActionAccount);
    // A token account of someone else.
    let foreign = f.env.create_token_account(&f.program, &f.mint, &Pubkey::new_unique(), 10);
    let (a, mut rem) = f.grant(EXCHANGE, 5, exp);
    let a = match a {
        WalletAction::ApproveDelegation { delegate, amount, decimals, expires_at, .. } => {
            WalletAction::ApproveDelegation { token_account: foreign, delegate, amount, decimals, expires_at }
        }
        _ => unreachable!(),
    };
    rem[0] = w(foreign);
    assert_wallet_err(f.by(&["a"], (a, rem)), WalletError::NotWalletTokenAccount);
}

#[test]
fn granting_needs_the_threshold_revoking_needs_one() {
    let mut f = fixture();
    f.two_of_two();
    let exp = f.env.now() + DAY;
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 500, exp)), WalletError::NotEnoughApprovals);
    assert_wallet_err(f.by(&["b"], f.grant(EXCHANGE, 500, exp)), WalletError::NotEnoughApprovals);
    assert!(f.delegation().is_none());
    assert_ok(f.by(&["a", "b"], f.grant(EXCHANGE, 500, exp)));
    assert_eq!(f.env.token(&f.source).delegate, COption::Some(EXCHANGE));

    // One device revokes, and the record's rent goes back to whoever paid it.
    let relayer = f.env.relayer.pubkey();
    let rent = f.env.lamports(&f.record());
    let before = f.env.lamports(&relayer);
    assert_ok(f.revoke("b", Some(relayer)));
    let t = f.env.token(&f.source);
    assert_eq!((t.delegate, t.delegated_amount), (COption::None, 0));
    assert!(f.delegation().is_none(), "record closed");
    let after = f.env.lamports(&relayer);
    assert!(after + 20_000 >= before + rent && after < before + rent, "rent back to the relayer, minus the fee");
}

#[test]
fn delegated_amount_does_not_use_the_daily_allowance() {
    // DL3 proposal: a delegation is granted with the threshold, so it is not
    // counted against the single-approval allowance.
    let mut f = fixture();
    let mint = f.mint;
    let policy = WalletAction::SetPolicy {
        threshold: 1,
        sol_daily_allowance: 0,
        allowances: vec![DailyAllowance { mint, amount: 100 }],
    };
    assert_ok(f.by(&["a"], (policy, vec![])));
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 900_000, exp)));
    let w = f.env.wallet(&f.wallet);
    assert_eq!(w.allowances[0].window.spent(f.env.now()), 0);
}

#[test]
fn renewal_updates_the_same_record() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    let rent = f.env.lamports(&f.record());
    f.env.warp(3600);
    let exp2 = f.env.now() + 10 * DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 800, exp2)));
    let d = f.delegation().unwrap();
    assert_eq!((d.amount, d.expires_at, d.approved_at), (800, exp2, f.env.now()));
    assert_eq!(f.env.lamports(&f.record()), rent, "no second rent");
    assert_eq!(f.env.token(&f.source).delegated_amount, 800);
}

#[test]
fn another_delegate_must_be_revoked_first() {
    let mut f = fixture();
    // A delegation set before phase 2b, to a key outside the allowlist.
    let old = Pubkey::new_unique();
    let src = f.source;
    f.env.set_delegate(&src, Some((old, 50)));
    let exp = f.env.now() + DAY;
    assert_wallet_err(f.by(&["a"], f.grant(EXCHANGE, 500, exp)), WalletError::DelegateAlreadySet);
    assert_ok(f.revoke("a", None));
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
}

#[test]
fn same_delegate_on_a_second_token_account_of_the_mint_refused() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    let wallet = f.wallet;
    let second = f.env.create_token_account(&f.program, &f.mint, &wallet, 10);
    let a = WalletAction::ApproveDelegation { token_account: second, delegate: EXCHANGE, amount: 5, decimals: 6, expires_at: exp };
    let rem = vec![w(second), r(f.mint), r(EXCHANGE), r(f.program), w(f.record())];
    assert_wallet_err(f.by(&["a"], (a, rem)), WalletError::DelegationMismatch);
}

#[test]
fn revoke_with_a_record_checks_it() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    assert_wallet_err(f.revoke("a", Some(Pubkey::new_unique())), WalletError::WrongRentPayer);
    // A record that is not this delegation's.
    let relayer = f.env.relayer.pubkey();
    let rem = vec![w(f.source), r(f.program), w(Pubkey::new_unique()), w(relayer)];
    assert_wallet_err(
        f.by(&["a"], (WalletAction::Revoke { token_account: f.source }, rem)),
        WalletError::DelegationMismatch,
    );
    assert!(f.delegation().is_some());
    assert_ok(f.revoke("a", Some(relayer)));
}

#[test]
fn expiry_crank_revokes_after_expiry_only() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    let relayer = f.env.relayer.pubkey();
    let program = f.program;

    // Before the expiry (and exactly at it): still valid.
    assert_wallet_err(f.expire(relayer, program), WalletError::DelegationStillValid);
    f.env.set_time(exp);
    assert_wallet_err(f.expire(relayer, program), WalletError::DelegationStillValid);

    f.env.set_time(exp + 1);
    // The rent goes to the record's payer, never to someone else.
    assert_wallet_err(f.expire(Pubkey::new_unique(), program), WalletError::WrongRentPayer);
    // A wrong token program cannot make the delegation look gone.
    assert_wallet_err(f.expire(relayer, token_2022_id()), WalletError::InvalidActionAccount);

    let rent = f.env.lamports(&f.record());
    let before = f.env.lamports(&relayer);
    assert_ok(f.expire(relayer, program));
    let t = f.env.token(&f.source);
    assert_eq!((t.delegate, t.delegated_amount), (COption::None, 0));
    assert!(f.delegation().is_none(), "record closed");
    assert_eq!(f.env.lamports(&relayer), before + rent, "anyone calls it; the rent goes back to the payer");
    // Nothing left to expire.
    assert_wallet_err(f.expire(relayer, program), WalletError::DelegationMismatch);
}

#[test]
fn expiry_crank_closes_a_stale_record_early_without_touching_the_token_account() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    let relayer = f.env.relayer.pubkey();
    // The delegate spent everything: the token program cleared the delegate.
    let src = f.source;
    f.env.set_delegate(&src, None);
    assert_ok(f.expire(relayer, f.program));
    assert!(f.delegation().is_none());

    // Revoked without the record: the crank tidies it up the same way.
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    assert_ok(f.revoke("a", None));
    assert!(f.delegation().is_some());
    assert_ok(f.expire(relayer, f.program));
    assert!(f.delegation().is_none());
}

#[test]
fn expiry_crank_never_revokes_another_delegate() {
    let mut f = fixture();
    let exp = f.env.now() + DAY;
    assert_ok(f.by(&["a"], f.grant(EXCHANGE, 500, exp)));
    // Some other delegate is now on the token account (it can only come from
    // outside this program's rules; the crank must leave it alone).
    let other = Pubkey::new_unique();
    let src = f.source;
    f.env.set_delegate(&src, Some((other, 7)));
    f.env.set_time(exp + 1);
    let relayer = f.env.relayer.pubkey();
    assert_ok(f.expire(relayer, f.program));
    assert_eq!(f.env.token(&f.source).delegate, COption::Some(other));
    assert!(f.delegation().is_none());
}
