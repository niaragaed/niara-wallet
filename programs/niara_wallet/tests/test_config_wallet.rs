//! Config, create_wallet, and the LiteSVM secp256r1 precompile spike.
mod common;

use anchor_lang::solana_program::system_program;
use common::*;
use niara_wallet::{accounts, error::WalletError, instruction, CONFIG_SPACE, MAX_ORIGIN_LEN, MAX_RELYING_PARTIES};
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
    assert_eq!(c.chain_tag, CHAIN_TAG);
    assert_eq!(c.relying_parties.len(), 2);
    assert_eq!(c.relying_parties[0].rp_id_hash, sha256(b"niaraglobal.com"));
    assert_eq!(c.relying_parties[0].origin, "https://wallet.niaraglobal.com");
    assert_eq!(c.relying_parties[1].rp_id_hash, sha256(b"localhost"));
    assert_eq!(c.relying_parties[1].origin, "http://localhost:3000");
}

#[test]
fn init_config_requires_upgrade_authority() {
    let mut env = Env::deployed();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let res = env.init_config(&stranger, CHAIN_TAG, default_rps());
    assert_wallet_err(res, WalletError::InvalidProgramData);
}

#[test]
fn init_config_fails_without_upgrade_authority() {
    let mut env = Env::deployed();
    env.set_upgrade_authority(None);
    let admin = env.admin.insecure_clone();
    let res = env.init_config(&admin, CHAIN_TAG, default_rps());
    assert_wallet_err(res, WalletError::InvalidProgramData);
}

#[test]
fn init_config_validates_relying_parties() {
    let mut env = Env::deployed();
    let admin = env.admin.insecure_clone();
    for bad in [
        vec![],
        vec![rp(RP_ID, "")],
        // The same pair twice.
        vec![rp(RP_ID, ORIGIN), rp(RP_ID_2, ORIGIN_2), rp(RP_ID, ORIGIN)],
        vec![rp(RP_ID, &"a".repeat(MAX_ORIGIN_LEN + 1))],
        (0..=MAX_RELYING_PARTIES).map(|i| rp(RP_ID, &format!("https://{i}.test"))).collect(),
    ] {
        assert_wallet_err(env.init_config(&admin, CHAIN_TAG, bad), WalletError::InvalidRelyingParties);
    }
    // The same rpId may serve several origins and the same origin several
    // rpIds, up to MAX_RELYING_PARTIES pairs.
    let mut full = vec![rp(RP_ID, ORIGIN), rp(RP_ID_2, ORIGIN), rp(RP_ID, "https://niaraglobal.com")];
    full.extend((full.len()..MAX_RELYING_PARTIES).map(|i| rp(RP_ID, &format!("https://{i}.test"))));
    assert_ok(env.init_config(&admin, CHAIN_TAG, full.clone()));
    assert_eq!(env.config().relying_parties, full);
    assert_eq!(env.svm.get_account(&config_pda()).unwrap().data.len(), CONFIG_SPACE);
}

#[test]
fn init_config_validates_chain_tag() {
    let mut env = Env::deployed();
    let admin = env.admin.insecure_clone();
    let long = "s".repeat(33);
    for bad in ["", long.as_str(), "solana devnet", "solana:dévnet", "solana:\ndevnet"] {
        assert_wallet_err(env.init_config(&admin, bad, default_rps()), WalletError::InvalidChainTag);
    }
    assert_ok(env.init_config(&admin, &"s".repeat(32), default_rps()));
    assert_eq!(env.config().chain_tag, "s".repeat(32));
}

#[test]
fn init_config_only_once() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    assert_failed_at(env.init_config(&admin, CHAIN_TAG, default_rps()), 0);
}

#[test]
fn update_config_admin_only() {
    let mut env = Env::new();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let i = update_config_ix(&stranger, vec![rp("evil.test", "https://evil.test")], stranger.pubkey());
    assert_failed_at(env.send(&[i], &[&stranger]), 0);
    assert_eq!(env.config().admin, env.admin.pubkey());

    let admin = env.admin.insecure_clone();
    let new_admin = Keypair::new();
    let i = update_config_ix(&admin, vec![rp(RP_ID, ORIGIN)], new_admin.pubkey());
    assert_ok(env.send(&[i], &[&admin]));
    let c = env.config();
    assert_eq!(c.admin, new_admin.pubkey());
    assert_eq!(c.relying_parties, vec![rp(RP_ID, ORIGIN)]);
    // The chain tag is fixed at init.
    assert_eq!(c.chain_tag, CHAIN_TAG);
}

#[test]
fn update_config_validates_relying_parties() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let i = update_config_ix(&admin, vec![], admin.pubkey());
    assert_wallet_err(env.send(&[i], &[&admin]), WalletError::InvalidRelyingParties);
    assert_eq!(env.config().relying_parties, default_rps());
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

/// Same inputs and hashes as client/test/program.test.ts and
/// scripts/payload_vectors.py.
#[test]
fn payload_vectors_match_client() {
    use anchor_lang::prelude::Pubkey;
    use niara_wallet::{webauthn::execute_payload_hash, AgentLimits, DailyAllowance, MintLimit, WalletAction};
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
    let policy = WalletAction::SetPolicy {
        threshold: 2,
        sol_daily_allowance: 1_000_000_000,
        allowances: vec![DailyAllowance { mint: key(1), amount: 500_000_000 }],
    };
    let hex = |b: [u8; 32]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    for (tag, action, nonce, expected) in [
        ("solana:devnet", &transfer, 5, "db992b5396eb60e305d0d82fe6c02eb36a9109621d2cd7bd5b5ca5bad464779d"),
        ("solana:devnet", &agent, 0, "7a7de30763fab2e843e3e239f0f3ad2264e414456d765ad7b33731cc5f7b7858"),
        ("solana:mainnet", &transfer, 5, "f5485271f0382ec2f211e47f9428a437ad1bb859c7ba95d875b897aef186afe7"),
        ("solana:devnet", &policy, 3, "05d4f7d65df75229a8a9dce414c154f5ca7d795705d2343c18fd8434f1018480"),
    ] {
        let mut bytes = Vec::new();
        anchor_lang::AnchorSerialize::serialize(action, &mut bytes).unwrap();
        let program = execute_payload_hash(tag.as_bytes(), &niara_wallet::ID, &wallet, &bytes, nonce, 1_795_781_100);
        assert_eq!(hex(program), expected);
        assert_eq!(hex(payload_hash(tag, &wallet, action, nonce, 1_795_781_100)), expected);
    }
    // execute_proposal (W7j): the same transfer proposed by agent key(4).
    let mut bytes = Vec::new();
    anchor_lang::AnchorSerialize::serialize(&transfer, &mut bytes).unwrap();
    let expected = "e2be7b25582f103d250572cd7fa205016cbd58cde0e6f3c5b84a40ed9c282543";
    let program = niara_wallet::webauthn::execute_origin_payload_hash(
        b"solana:devnet",
        &niara_wallet::ID,
        &wallet,
        &key(4),
        &bytes,
        5,
        1_795_781_100,
    );
    assert_eq!(hex(program), expected);
    assert_eq!(hex(origin_payload_hash("solana:devnet", &wallet, &key(4), &transfer, 5, 1_795_781_100)), expected);
}
