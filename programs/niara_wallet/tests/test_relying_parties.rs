//! Relying parties as (rpId, origin) pairs: uniqueness on the pair, an
//! assertion matched against ONE pair (never an rpId of one pair with the
//! origin of another), the growth of a config created with room for 4 pairs
//! (the devnet config), and the worst-case cost of a full config.
mod common;

use anchor_lang::prelude::Pubkey;
use base64::{engine::general_purpose::STANDARD, Engine};
use common::*;
use litesvm::types::TransactionResult;
use niara_wallet::{
    error::WalletError, RelyingParty, WalletAction, CONFIG_SPACE, LEGACY_CONFIG_SPACE, MAX_ORIGIN_LEN,
    MAX_RELYING_PARTIES,
};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_signer::Signer;

const SOL: u64 = 1_000_000_000;
/// The rpId new wallets use under T1 (docs/unified-account-design.md §5.1).
const RP_ID_T1: &str = "wallet.niaraglobal.com";
/// Fee of a transaction with one signature.
const FEE: u64 = 5_000;

struct Fixture {
    env: Env,
    pk: TestPasskey,
    wallet: Pubkey,
}

fn fixture(env: Env) -> Fixture {
    let mut env = env;
    let pk = TestPasskey::new("owner");
    let wallet = env.create_wallet(&pk);
    env.svm.airdrop(&wallet, 10 * SOL).unwrap();
    Fixture { env, pk, wallet }
}

impl Fixture {
    /// Sends 0.01 SOL to a new account, asserted by (rp_id, origin); `compact` passes the
    /// clientDataJSON as Compact with that pair number.
    fn pay(&mut self, rp_id: &str, origin: &str, compact: Option<u8>) -> TransactionResult {
        let to = Pubkey::new_unique();
        let action = WalletAction::TransferSol { recipient: to, lamports: SOL / 100, reference: None };
        let opts = Opts { rp_id: rp_id.into(), origin: origin.into(), compact, ..Opts::default() };
        let Fixture { env, pk, wallet } = self;
        env.exec_with(pk, wallet, action, vec![w(to)], &opts)
    }

    fn nonce(&self) -> u64 {
        self.env.wallet(&self.wallet).nonce
    }

    fn update(&mut self, signer: &Keypair, rps: Vec<RelyingParty>) -> TransactionResult {
        let new_admin = self.env.config().admin;
        let i = update_config_ix(signer, rps, new_admin);
        self.env.send(&[i], &[signer])
    }
}

/// The T1 configuration: one origin serving two rpIds, one development pair.
fn t1_rps() -> Vec<RelyingParty> {
    vec![rp(RP_ID_2, ORIGIN_2), rp(RP_ID, ORIGIN), rp(RP_ID_T1, ORIGIN)]
}

// ------------------------------------------------------------ uniqueness on the pair

#[test]
fn one_origin_may_serve_several_rp_ids() {
    let mut f = fixture(Env::new());
    let admin = f.env.admin.insecure_clone();
    assert_ok(f.update(&admin, t1_rps()));
    assert_eq!(f.env.config().relying_parties, t1_rps());

    // The same pair twice is refused, in any position; the config is unchanged.
    let mut twice = t1_rps();
    twice.push(rp(RP_ID, ORIGIN));
    assert_wallet_err(f.update(&admin, twice), WalletError::InvalidRelyingParties);
    // Too many pairs.
    let many: Vec<_> = (0..=MAX_RELYING_PARTIES).map(|i| rp(RP_ID, &format!("https://{i}.test"))).collect();
    assert_wallet_err(f.update(&admin, many), WalletError::InvalidRelyingParties);
    assert_eq!(f.env.config().relying_parties, t1_rps());
}

#[test]
fn both_rp_ids_of_one_origin_are_accepted() {
    let mut f = fixture(Env::new());
    let admin = f.env.admin.insecure_clone();
    assert_ok(f.update(&admin, t1_rps()));
    assert_ok(f.pay(RP_ID, ORIGIN, None));
    assert_ok(f.pay(RP_ID_T1, ORIGIN, None));
    assert_ok(f.pay(RP_ID_2, ORIGIN_2, None));
    // Compact names the pair by number; the rebuilt origin is that pair's.
    assert_ok(f.pay(RP_ID, ORIGIN, Some(1)));
    assert_ok(f.pay(RP_ID_T1, ORIGIN, Some(2)));
    // Pair 1 and pair 2 have the same origin, so the rebuilt bytes are the
    // same: the assertion matches pair 2 (its rpId), whichever number is given.
    assert_ok(f.pay(RP_ID_T1, ORIGIN, Some(1)));
    assert_eq!(f.nonce(), 6);
}

// ------------------------------------------------------------ no cross-combination

/// Every configured rpId is combined with every configured origin: only the
/// combinations that ARE a configured pair pass. An rpId that some pair
/// lists, with an origin that another pair lists, is refused.
#[test]
fn cross_combination_is_refused() {
    let mut f = fixture(Env::new());
    let admin = f.env.admin.insecure_clone();
    let rps = t1_rps();
    assert_ok(f.update(&admin, rps.clone()));

    let mut accepted = 0;
    for rp_id in [RP_ID, RP_ID_T1, RP_ID_2] {
        for origin in [ORIGIN, ORIGIN_2] {
            let configured = rps.contains(&rp(rp_id, origin));
            let res = f.pay(rp_id, origin, None);
            if configured {
                assert_ok(res);
                accepted += 1;
            } else {
                // Both halves are configured, in different pairs.
                assert!(rps.iter().any(|p| p.rp_id_hash == sha256(rp_id.as_bytes())));
                assert!(rps.iter().any(|p| p.origin == origin));
                assert_wallet_err(res, WalletError::RpIdMismatch);
            }
        }
    }
    assert_eq!(accepted, 3);
    assert_eq!(f.nonce(), 3);

    // Same through Compact: pair 0's origin with pair 1's and pair 2's rpIds.
    assert_wallet_err(f.pay(RP_ID, ORIGIN_2, Some(0)), WalletError::RpIdMismatch);
    assert_wallet_err(f.pay(RP_ID_T1, ORIGIN_2, Some(0)), WalletError::RpIdMismatch);
    // And pair 1's origin with pair 0's rpId.
    assert_wallet_err(f.pay(RP_ID_2, ORIGIN, Some(1)), WalletError::RpIdMismatch);
    // An origin of no pair, with a configured rpId.
    assert_wallet_err(f.pay(RP_ID_T1, "https://niaraglobal.com", None), WalletError::OriginNotAllowed);
    assert_eq!(f.nonce(), 3);
}

// ------------------------------------------------------------ migration of the devnet config

/// The devnet config (ASijCij4LL39FnWPjYSUorwuikBgrkSwYJPHGVGmvasA) as read on
/// 2026-12-06: 609 bytes, "solana:devnet", pairs (localhost,
/// http://localhost:3000) and (niaraglobal.com, https://wallet.niaraglobal.com).
/// Its admin is replaced by the test admin; nothing else changes.
fn legacy_devnet_env() -> Env {
    let mut env = Env::deployed();
    // Sizes the docs and scripts/t1-config-update.ts quote.
    assert_eq!((LEGACY_CONFIG_SPACE, CONFIG_SPACE), (609, 1_137));
    let b64 = include_str!("fixtures/devnet_config_legacy.b64").trim();
    let mut data = STANDARD.decode(b64).unwrap();
    assert_eq!(data.len(), LEGACY_CONFIG_SPACE);
    data[8..40].copy_from_slice(env.admin.pubkey().as_ref());
    let lamports = env.svm.minimum_balance_for_rent_exemption(data.len());
    let account = Account { lamports, data, owner: program_id(), executable: false, rent_epoch: 0 };
    env.svm.set_account(config_pda(), account).unwrap();
    env
}

#[test]
fn devnet_config_grows_on_update_and_keeps_its_pairs() {
    let mut f = fixture(legacy_devnet_env());
    let admin = f.env.admin.insecure_clone();
    let before = f.env.config();
    assert_eq!(before.chain_tag, "solana:devnet");
    assert_eq!(before.relying_parties, vec![rp(RP_ID_2, ORIGIN_2), rp(RP_ID, ORIGIN)]);

    // Read as it is: existing wallets keep working before any update.
    assert_ok(f.pay(RP_ID, ORIGIN, None));
    assert_ok(f.pay(RP_ID, ORIGIN, Some(1)));
    assert_ok(f.pay(RP_ID_2, ORIGIN_2, None));

    // Only the admin can grow it.
    let stranger = Keypair::new();
    f.env.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    assert_failed_at(f.update(&stranger, t1_rps()), 0);
    assert_eq!(f.env.svm.get_account(&config_pda()).unwrap().data.len(), LEGACY_CONFIG_SPACE);

    // The T1 update: existing pairs first and unchanged, the new pair appended.
    let rent_new = f.env.svm.minimum_balance_for_rent_exemption(CONFIG_SPACE);
    let admin_before = f.env.lamports(&admin.pubkey());
    let config_before = f.env.lamports(&config_pda());
    assert_ok(f.update(&admin, t1_rps()));
    let account = f.env.svm.get_account(&config_pda()).unwrap();
    assert_eq!(account.data.len(), CONFIG_SPACE);
    assert_eq!(account.lamports, rent_new);
    let growth_rent = rent_new - config_before;
    assert_eq!(admin_before - f.env.lamports(&admin.pubkey()), growth_rent + FEE);
    let after = f.env.config();
    assert_eq!(after.relying_parties, t1_rps());
    assert_eq!((after.admin, after.chain_tag, after.bump), (before.admin, before.chain_tag, before.bump));

    // Old and new pairs work; the cross-combination does not.
    assert_ok(f.pay(RP_ID, ORIGIN, None));
    assert_ok(f.pay(RP_ID_T1, ORIGIN, None));
    assert_ok(f.pay(RP_ID_2, ORIGIN_2, None));
    assert_wallet_err(f.pay(RP_ID_T1, ORIGIN_2, None), WalletError::RpIdMismatch);

    // Grown once: a full update later costs only the fee.
    let full: Vec<_> = t1_rps()
        .into_iter()
        .chain((3..MAX_RELYING_PARTIES).map(|i| rp(RP_ID_T1, &format!("https://app{i}.niaraglobal.com"))))
        .collect();
    let admin_before = f.env.lamports(&admin.pubkey());
    assert_ok(f.update(&admin, full.clone()));
    assert_eq!(admin_before - f.env.lamports(&admin.pubkey()), FEE);
    assert_eq!(f.env.config().relying_parties, full);
    assert_eq!(f.env.svm.get_account(&config_pda()).unwrap().data.len(), CONFIG_SPACE);
}

#[test]
fn devnet_config_growth_needs_the_admin_to_pay() {
    let mut f = fixture(legacy_devnet_env());
    let admin = f.env.admin.insecure_clone();
    // An admin that cannot pay the growth rent leaves the config as it was.
    let mut account = f.env.svm.get_account(&admin.pubkey()).unwrap();
    account.lamports = FEE + 1;
    f.env.svm.set_account(admin.pubkey(), account).unwrap();
    assert!(f.update(&admin, t1_rps()).is_err());
    let account = f.env.svm.get_account(&config_pda()).unwrap();
    assert_eq!(account.data.len(), LEGACY_CONFIG_SPACE);
    assert_eq!(f.env.config().relying_parties, vec![rp(RP_ID_2, ORIGIN_2), rp(RP_ID, ORIGIN)]);
}

// ------------------------------------------------------------ cost

/// `MAX_RELYING_PARTIES` pairs with distinct rpIds and origins of the
/// longest length, alike up to their last characters (the slowest byte
/// comparisons).
fn full_pairs() -> Vec<(String, String)> {
    (0..MAX_RELYING_PARTIES)
        .map(|i| {
            let pad = MAX_ORIGIN_LEN - "https://".len() - 1 - ".test".len();
            let origin = format!("https://{}{i}.test", "a".repeat(pad));
            assert_eq!(origin.len(), MAX_ORIGIN_LEN);
            (format!("rp{i}.test"), origin)
        })
        .collect()
}

/// Worst case: a full config, every assertion matching its LAST pair, with
/// one assertion (Raw clientDataJSON) and with four (Compact).
#[test]
fn worst_case_compute_units() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let pairs = full_pairs();
    let rps = pairs.iter().map(|(id, o)| rp(id, o)).collect();
    assert_ok(env.send(&[update_config_ix(&admin, rps, admin.pubkey())], &[&admin]));
    let (last_rp, last_origin) = pairs.last().unwrap().clone();
    let last = (pairs.len() - 1) as u8;

    let pks: Vec<TestPasskey> = ["a", "b", "c", "d"].iter().map(|l| TestPasskey::new(l)).collect();
    let wallet = env.create_wallet(&pks[0]);
    env.svm.airdrop(&wallet, 10 * SOL).unwrap();
    let to = Pubkey::new_unique();
    let opts = Opts { origin: last_origin.clone(), rp_id: last_rp.clone(), ..Opts::default() };
    for pk in &pks[1..] {
        let s = env.sign_execute(&pks[0], &wallet, &WalletAction::AddPasskey { passkey: pk.record() }, vec![], &opts);
        assert_ok(env.relay(&[s.precompile, s.execute]));
    }

    let action = WalletAction::TransferSol { recipient: to, lamports: SOL, reference: None };
    let s = env.sign_execute(&pks[0], &wallet, &action, vec![w(to)], &opts);
    let one = env.relay(&[s.precompile, s.execute]).expect("one assertion");

    let compact = Opts { compact: Some(last), ..opts.clone() };
    let signers: Vec<_> = pks.iter().map(|pk| (pk, &compact)).collect();
    let s = env.sign_execute_by(&signers, &wallet, &action, vec![w(to)]);
    let four = env.relay(&[s.precompile, s.execute]).expect("four assertions");

    println!(
        "{} pairs: execute TransferSol, 1 assertion (Raw) {} CU, 4 assertions (Compact) {} CU",
        MAX_RELYING_PARTIES, one.compute_units_consumed, four.compute_units_consumed
    );
    assert!(four.compute_units_consumed < 200_000, "{} CU", four.compute_units_consumed);
}
