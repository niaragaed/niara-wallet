//! On-chain payment-key (alias) rules (spec §6, A1/A2): handles that look like a domain or a
//! reserved name are refused by RegisterAlias; aliases registered before the rules keep working.
//! The cases in fixtures/alias_cases.txt are also checked against the app's warning
//! (app/test/alias-rules.test.ts): the program refuses exactly what the app warns about.
mod common;

use anchor_lang::{prelude::Pubkey, AnchorSerialize, Discriminator};
use common::*;
use niara_wallet::{alias_rules, error::WalletError, Alias, WalletAction};
use solana_account::Account;
use solana_signer::Signer;

const CASES: &str = include_str!("fixtures/alias_cases.txt");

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
    fn register(&mut self, handle: &str) -> litesvm::types::TransactionResult {
        let a = WalletAction::RegisterAlias { handle: handle.into() };
        let rem = vec![w(alias_pda(&handle.to_ascii_lowercase()))];
        self.env.exec(&self.pk, &self.wallet, a, rem)
    }
    fn release(&mut self, handle: &str) -> litesvm::types::TransactionResult {
        let a = WalletAction::ReleaseAlias { handle: handle.into() };
        let rem = vec![w(alias_pda(handle)), w(self.env.relayer.pubkey())];
        self.env.exec(&self.pk, &self.wallet, a, rem)
    }
}

fn cases() -> Vec<(&'static str, &'static str)> {
    CASES
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .map(|l| {
            let mut it = l.split_whitespace();
            (it.next().unwrap(), it.next().unwrap())
        })
        .collect()
}

/// The instant-payment scheme's name and its lookalikes: built here, never written out.
fn scheme_cases() -> Vec<String> {
    let w = ["p", "i", "x"].concat();
    let lookalike = ["p", "1", "x"].concat();
    vec![
        w.clone(),
        format!("{lookalike}.oficial"),
        lookalike,
        format!("{w}2"),
        format!("{w}.oficial"),
        format!("chave{w}"),
        format!("meu-{w}"),
        format!("suporte_{w}"),
        format!("{w}brasil"),
        format!("{w}bacen"),
        w.to_uppercase(),
    ]
}

#[test]
fn shared_cases_refused_or_accepted_like_the_app_warns() {
    let mut f = fixture();
    let all = cases();
    assert!(all.len() >= 50);
    for (handle, want) in all {
        let got = f.register(handle);
        match want {
            "ok" => assert_ok(got),
            "domain" => assert_wallet_err(got, WalletError::DomainLikeHandle),
            "reserved" => assert_wallet_err(got, WalletError::ReservedHandle),
            other => panic!("bad fixture line: {handle} {other}"),
        }
        // The pure rule agrees with the transaction.
        let rule = alias_rules::check_handle_rules(handle);
        assert_eq!(rule.is_ok(), want == "ok", "{handle}");
    }
}

#[test]
fn the_payment_scheme_name_and_its_variants_are_refused() {
    let mut f = fixture();
    for h in scheme_cases() {
        assert_wallet_err(f.register(&h), WalletError::ReservedHandle);
    }
}

#[test]
fn the_rule_runs_after_normalization() {
    let mut f = fixture();
    assert_wallet_err(f.register("SUPORTE"), WalletError::ReservedHandle);
    assert_wallet_err(f.register("Maria.SOL"), WalletError::DomainLikeHandle);
    // Invalid characters are still InvalidHandle, checked first.
    let a = WalletAction::RegisterAlias { handle: "maria@x.sol".into() };
    let wallet = f.wallet;
    assert_wallet_err(f.env.exec(&f.pk, &wallet, a, vec![w(Pubkey::new_unique())]), WalletError::InvalidHandle);
}

#[test]
fn reserved_names_are_kept_as_hashes() {
    // No reserved name is in the program's source as text (only sha256 hashes and suffixes).
    let src = include_str!("../src/alias_rules.rs");
    for name in ["nubank", "bradesco", "suporte", "niaraexchange", "mastercard"] {
        assert!(!src.contains(&format!("\"{name}\"")), "{name} in clear text");
    }
    assert!(!src.to_lowercase().contains(&["p", "i", "x"].concat()));
}

#[test]
fn an_alias_registered_before_the_rules_keeps_working() {
    let mut f = fixture();
    // Written as the previous program version would have stored it.
    let handle = "suporte.niara";
    let (pda, bump) = Pubkey::find_program_address(&[niara_wallet::ALIAS_SEED, &sha256(handle.as_bytes())], &program_id());
    assert_eq!(pda, alias_pda(handle));
    let relayer = f.env.relayer.pubkey();
    let mut data = Alias::DISCRIMINATOR.to_vec();
    Alias { wallet: f.wallet, handle: handle.into(), rent_payer: relayer, bump }.serialize(&mut data).unwrap();
    data.resize(8 + <Alias as anchor_lang::Space>::INIT_SPACE, 0);
    let lamports = f.env.svm.minimum_balance_for_rent_exemption(data.len());
    f.env
        .svm
        .set_account(pda, Account { lamports, data, owner: program_id(), executable: false, rent_epoch: 0 })
        .unwrap();
    // Still read as an alias of this wallet.
    assert_eq!(f.env.alias(&pda).wallet, f.wallet);
    // A new registration of the same handle is refused by the rule, not by AliasTaken.
    assert_wallet_err(f.register(handle), WalletError::ReservedHandle);
    // Its owner can still release it, the rent going back to who paid it.
    let before = f.env.lamports(&relayer);
    assert_ok(f.release(handle));
    assert!(f.env.svm.get_account(&pda).is_none_or(|a| a.data.is_empty()));
    assert!(f.env.lamports(&relayer) + 20_000 >= before + lamports);
}

#[test]
fn compute_cost_of_the_worst_handles() {
    let mut f = fixture();
    // Longest handles: every window length is hashed when nothing matches.
    let worst = ["abcdefghijklmnopqrstuvwxyzabcdef", "a.b.c.d.e.f.g.h.i.j.k.l.m.n.o.pq", "z".repeat(32).leak()];
    for h in worst {
        let a = WalletAction::RegisterAlias { handle: h.into() };
        let wallet = f.wallet;
        let s = f.env.sign_execute(&f.pk, &wallet, &a, vec![w(alias_pda(h))], &Opts::default());
        let meta = f.env.relay(&[s.precompile, s.execute]).expect("registers");
        println!("register_alias {h:?}: {} CU", meta.compute_units_consumed);
        assert!(meta.compute_units_consumed < 150_000, "{h}: {} CU", meta.compute_units_consumed);
    }
}
