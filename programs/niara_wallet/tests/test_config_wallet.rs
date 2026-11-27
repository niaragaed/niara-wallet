//! Config, create_wallet, and the LiteSVM secp256r1 precompile spike.
mod common;

use anchor_lang::solana_program::system_program;
use common::*;
use niara_wallet::{accounts, error::WalletError, instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;

// ------------------------------------------------------------ precompile spike

#[test]
fn litesvm_runs_secp256r1_precompile() {
    let mut env = Env::deployed();
    let pk = TestPasskey::new("spike");
    let msg = b"niara spike message";
    let sig = pk.sign(msg, false);
    assert_ok(env.relay(&[secp256r1_ix(&pk.pubkey, &sig, msg)]));
}

#[test]
fn precompile_rejects_tampered_message() {
    let mut env = Env::deployed();
    let pk = TestPasskey::new("spike");
    let sig = pk.sign(b"original", false);
    assert_failed_at(env.relay(&[secp256r1_ix(&pk.pubkey, &sig, b"tampered")]), 0);
}

#[test]
fn precompile_rejects_high_s() {
    // Browsers may return high-S DER signatures; the client must normalize.
    let mut env = Env::deployed();
    let pk = TestPasskey::new("spike");
    let msg = b"high s";
    let sig = pk.sign(msg, true);
    assert_failed_at(env.relay(&[secp256r1_ix(&pk.pubkey, &sig, msg)]), 0);
}

// ------------------------------------------------------------ config

#[test]
fn init_config_sets_fields() {
    let env = Env::new();
    let c = env.config();
    assert_eq!(c.admin, env.admin.pubkey());
    assert_eq!(c.rp_id_hash, sha256(RP_ID.as_bytes()));
    assert_eq!(c.origins, vec![ORIGIN.to_string(), ORIGIN_2.to_string()]);
}

#[test]
fn init_config_requires_upgrade_authority() {
    let mut env = Env::deployed();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let res = env.init_config(&stranger, [1; 32], vec![ORIGIN.into()]);
    assert_wallet_err(res, WalletError::InvalidProgramData);
}

#[test]
fn init_config_fails_without_upgrade_authority() {
    let mut env = Env::deployed();
    env.set_upgrade_authority(None);
    let admin = env.admin.insecure_clone();
    let res = env.init_config(&admin, [1; 32], vec![ORIGIN.into()]);
    assert_wallet_err(res, WalletError::InvalidProgramData);
}

#[test]
fn init_config_validates_origins() {
    let mut env = Env::deployed();
    let admin = env.admin.insecure_clone();
    for bad in [
        vec![],
        vec!["".to_string()],
        vec![ORIGIN.to_string(), ORIGIN.to_string()],
        vec!["a".repeat(97)],
        vec!["a".into(), "b".into(), "c".into(), "d".into(), "e".into()],
    ] {
        assert_wallet_err(env.init_config(&admin, [1; 32], bad), WalletError::InvalidOrigins);
    }
}

#[test]
fn init_config_only_once() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    assert_failed_at(env.init_config(&admin, [1; 32], vec![ORIGIN.into()]), 0);
}

fn update_ix(admin: &solana_keypair::Keypair, rp: [u8; 32], origins: Vec<String>, new_admin: anchor_lang::prelude::Pubkey) -> anchor_lang::solana_program::instruction::Instruction {
    ix(
        accounts::UpdateConfig { admin: admin.pubkey(), config: config_pda() },
        instruction::UpdateConfig { rp_id_hash: rp, origins, new_admin },
    )
}

#[test]
fn update_config_admin_only() {
    let mut env = Env::new();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let i = update_ix(&stranger, [2; 32], vec!["https://evil.test".into()], stranger.pubkey());
    assert_failed_at(env.send(&[i], &[&stranger]), 0);
    assert_eq!(env.config().admin, env.admin.pubkey());

    let admin = env.admin.insecure_clone();
    let new_admin = Keypair::new();
    let i = update_ix(&admin, [3; 32], vec![ORIGIN.into()], new_admin.pubkey());
    assert_ok(env.send(&[i], &[&admin]));
    let c = env.config();
    assert_eq!(c.admin, new_admin.pubkey());
    assert_eq!(c.rp_id_hash, [3; 32]);
    assert_eq!(c.origins, vec![ORIGIN.to_string()]);
}

// ------------------------------------------------------------ create_wallet

#[test]
fn create_wallet_any_payer() {
    let mut env = Env::new();
    let payer = Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    let pk = TestPasskey::new("alice");
    let i = env.create_wallet_ix(&payer.pubkey(), &pk);
    assert_ok(env.send(&[i], &[&payer]));

    let addr = wallet_pda(&pk.pubkey);
    let wallet = env.wallet(&addr);
    assert_eq!(wallet.id, sha256(&pk.pubkey));
    assert_eq!(wallet.passkeys.len(), 1);
    assert_eq!(wallet.passkeys[0].pubkey, pk.pubkey);
    assert_eq!(wallet.passkeys[0].credential_id_hash, pk.credential_id_hash);
    assert_eq!(wallet.nonce, 0);
}

#[test]
fn create_wallet_twice_fails() {
    let mut env = Env::new();
    let pk = TestPasskey::new("alice");
    env.create_wallet(&pk);
    let i = env.create_wallet_ix(&env.relayer.pubkey(), &pk);
    assert_failed_at(env.relay(&[i]), 0);
}

#[test]
fn create_wallet_rejects_uncompressed_prefix() {
    let mut env = Env::new();
    let mut pk = TestPasskey::new("alice");
    pk.pubkey[0] = 0x04;
    let i = env.create_wallet_ix(&env.relayer.pubkey(), &pk);
    assert_wallet_err(env.relay(&[i]), WalletError::InvalidPasskey);
}

#[test]
fn create_wallet_seed_must_match_pubkey() {
    // The PDA is bound to sha256(pubkey): a wallet for key A cannot be
    // created at key B's address.
    let mut env = Env::new();
    let a = TestPasskey::new("a");
    let b = TestPasskey::new("b");
    let i = ix(
        accounts::CreateWallet {
            payer: env.relayer.pubkey(),
            wallet: wallet_pda(&b.pubkey),
            system_program: system_program::ID,
        },
        instruction::CreateWallet { pubkey: a.pubkey, credential_id_hash: a.credential_id_hash },
    );
    assert_failed_at(env.relay(&[i]), 0);
}

// ------------------------------------------------------------ cross-language vectors

/// Same inputs and hashes as client/test/program.test.ts.
#[test]
fn payload_vectors_match_client() {
    use anchor_lang::prelude::Pubkey;
    use niara_wallet::{webauthn::execute_payload_hash, AgentLimits, MintLimit, WalletAction};
    let key = |n: u8| Pubkey::new_from_array([n; 32]);
    let wallet = key(7);
    let transfer = WalletAction::TransferToken {
        mint: key(1),
        recipient: key(2),
        amount: 1_234_567,
        decimals: 6,
        reference: Some(key(3)),
    };
    let agent = WalletAction::AddAgent {
        agent: key(4),
        limits: AgentLimits {
            mints: vec![MintLimit { mint: key(1), max_per_payment: 100, daily_cap: 250 }],
            recipients: vec![key(2)],
            expires_at: 1_796_000_000,
        },
    };
    let hex = |b: [u8; 32]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    for (action, nonce, expected) in [
        (&transfer, 5, "656ab1c39a809cf45c29230b019d484d13c881e82c7712f247c02b49c7c7966b"),
        (&agent, 0, "0a48642389057ce63e3f4f21752e7bb3122337f1efebae9797771c114ce08a81"),
    ] {
        let mut bytes = Vec::new();
        anchor_lang::AnchorSerialize::serialize(action, &mut bytes).unwrap();
        let program = execute_payload_hash(&niara_wallet::ID, &wallet, &bytes, nonce, 1_795_781_100);
        assert_eq!(hex(program), expected);
        assert_eq!(hex(payload_hash(&wallet, action, nonce, 1_795_781_100)), expected);
    }
}
