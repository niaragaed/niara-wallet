//! Aliases ("payment keys"): register and release through the owner path.
mod common;

use anchor_lang::prelude::Pubkey;
use common::*;
use niara_wallet::{error::WalletError, WalletAction};
use solana_signer::Signer;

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
        let rem = vec![w(alias_pda(handle))];
        self.env.exec(&self.pk, &self.wallet, a, rem)
    }
    fn release(&mut self, handle: &str) -> litesvm::types::TransactionResult {
        let a = WalletAction::ReleaseAlias { handle: handle.into() };
        let rem = vec![w(alias_pda(handle)), w(self.env.relayer.pubkey())];
        self.env.exec(&self.pk, &self.wallet, a, rem)
    }
}

#[test]
fn register_alias() {
    let mut f = fixture();
    assert_ok(f.register("maria.silva"));
    let a = f.env.alias(&alias_pda("maria.silva"));
    assert_eq!(a.wallet, f.wallet);
    assert_eq!(a.handle, "maria.silva");
    assert_eq!(a.rent_payer, f.env.relayer.pubkey());
}

#[test]
fn handle_is_lowercased() {
    let mut f = fixture();
    // Same PDA as "maria"; stored lowercase.
    let a = WalletAction::RegisterAlias { handle: "MaRiA".into() };
    assert_ok(f.env.exec(&f.pk, &f.wallet.clone(), a, vec![w(alias_pda("maria"))]));
    assert_eq!(f.env.alias(&alias_pda("maria")).handle, "maria");
    assert_wallet_err(f.register("maria"), WalletError::AliasTaken);
}

#[test]
fn bad_handles_rejected() {
    let mut f = fixture();
    let long = "a".repeat(33);
    for bad in ["ab", long.as_str(), "maria silva", "maria@x", "maria/x", "ma+ria", "çaio", ""] {
        let a = WalletAction::RegisterAlias { handle: bad.into() };
        let rem = vec![w(Pubkey::new_unique())];
        assert_wallet_err(f.env.exec(&f.pk, &f.wallet.clone(), a, rem), WalletError::InvalidHandle);
    }
    // Edges that are fine.
    for ok in ["abc", "a.b", "a_b-c", "0x1", &"z".repeat(32)] {
        assert_ok(f.register(ok));
    }
}

#[test]
fn alias_taken_by_another_wallet() {
    let mut f = fixture();
    assert_ok(f.register("loja"));
    let pk_b = TestPasskey::new("bob");
    let wallet_b = f.env.create_wallet(&pk_b);
    let a = WalletAction::RegisterAlias { handle: "loja".into() };
    assert_wallet_err(f.env.exec(&pk_b, &wallet_b, a, vec![w(alias_pda("loja"))]), WalletError::AliasTaken);
    assert_eq!(f.env.alias(&alias_pda("loja")).wallet, f.wallet);
}

#[test]
fn alias_pda_must_match_handle() {
    let mut f = fixture();
    let a = WalletAction::RegisterAlias { handle: "loja".into() };
    assert_wallet_err(
        f.env.exec(&f.pk, &f.wallet.clone(), a, vec![w(alias_pda("other"))]),
        WalletError::InvalidActionAccount,
    );
}

#[test]
fn release_then_re_register() {
    let mut f = fixture();
    assert_ok(f.register("cafe"));
    let pda = alias_pda("cafe");
    let rent = f.env.lamports(&pda);
    let relayer_before = f.env.lamports(&f.env.relayer.pubkey());
    assert_ok(f.release("cafe"));
    assert_eq!(f.env.lamports(&pda), 0);
    // Rent back to whoever paid it (minus this transaction's fee).
    let relayer_after = f.env.lamports(&f.env.relayer.pubkey());
    assert!(relayer_after + 20_000 > relayer_before + rent && relayer_after < relayer_before + rent);

    // Someone else can take it now.
    let pk_b = TestPasskey::new("bob");
    let wallet_b = f.env.create_wallet(&pk_b);
    let a = WalletAction::RegisterAlias { handle: "cafe".into() };
    assert_ok(f.env.exec(&pk_b, &wallet_b, a, vec![w(pda)]));
    assert_eq!(f.env.alias(&pda).wallet, wallet_b);
}

#[test]
fn only_owner_can_release() {
    let mut f = fixture();
    assert_ok(f.register("cafe"));
    let pk_b = TestPasskey::new("bob");
    let wallet_b = f.env.create_wallet(&pk_b);
    let a = WalletAction::ReleaseAlias { handle: "cafe".into() };
    let rem = vec![w(alias_pda("cafe")), w(f.env.relayer.pubkey())];
    assert_wallet_err(f.env.exec(&pk_b, &wallet_b, a, rem), WalletError::NotAliasOwner);
    assert_eq!(f.env.alias(&alias_pda("cafe")).wallet, f.wallet);
}

#[test]
fn release_refunds_only_the_rent_payer() {
    let mut f = fixture();
    assert_ok(f.register("cafe"));
    let thief = Pubkey::new_unique();
    let a = WalletAction::ReleaseAlias { handle: "cafe".into() };
    let rem = vec![w(alias_pda("cafe")), w(thief)];
    assert_wallet_err(f.env.exec(&f.pk, &f.wallet.clone(), a, rem), WalletError::WrongRentPayer);
}

#[test]
fn release_unregistered_fails() {
    let mut f = fixture();
    assert_wallet_err(f.release("nobody"), WalletError::InvalidActionAccount);
}

#[test]
fn register_works_on_prefunded_pda() {
    let mut f = fixture();
    f.env.svm.airdrop(&alias_pda("grief"), 1_000_000).unwrap();
    assert_ok(f.register("grief"));
    assert_eq!(f.env.alias(&alias_pda("grief")).wallet, f.wallet);
}
