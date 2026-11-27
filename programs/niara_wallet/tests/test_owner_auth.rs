//! Owner path authorization: every WebAuthn / precompile / nonce check.
mod common;

use anchor_lang::prelude::Pubkey;
use common::*;
use niara_wallet::{error::WalletError, WalletAction};
use solana_signer::Signer;

const AMOUNT: u64 = 1_000_000_000;

struct Fixture {
    env: Env,
    pk: TestPasskey,
    wallet: Pubkey,
    recipient: Pubkey,
}

fn fixture() -> Fixture {
    let mut env = Env::new();
    let pk = TestPasskey::new("owner");
    let wallet = env.create_wallet(&pk);
    Fixture { env, pk, wallet, recipient: Pubkey::new_unique() }
}

impl Fixture {
    fn action(&self, lamports: u64) -> WalletAction {
        WalletAction::TransferSol { recipient: self.recipient, lamports, reference: None }
    }
    fn run(&mut self, opts: &Opts) -> litesvm::types::TransactionResult {
        let action = self.action(AMOUNT);
        let rem = vec![w(self.recipient)];
        self.env.exec_with(&self.pk, &self.wallet, action, rem, opts)
    }
    fn run_with(&mut self, pk: &TestPasskey, opts: &Opts) -> litesvm::types::TransactionResult {
        let action = self.action(AMOUNT);
        let rem = vec![w(self.recipient)];
        self.env.exec_with(pk, &self.wallet, action, rem, opts)
    }
    fn assert_untouched(&self) {
        assert_eq!(self.env.wallet(&self.wallet).nonce, 0);
        assert_eq!(self.env.lamports(&self.recipient), 0);
    }
}

#[test]
fn valid_assertion_executes_and_bumps_nonce() {
    let mut f = fixture();
    let relayer_before = f.env.lamports(&f.env.relayer.pubkey());
    let wallet_before = f.env.lamports(&f.wallet);
    assert_ok(f.run(&Opts::default()));
    assert_eq!(f.env.wallet(&f.wallet).nonce, 1);
    assert_eq!(f.env.lamports(&f.recipient), AMOUNT);
    assert_eq!(f.env.lamports(&f.wallet), wallet_before - AMOUNT);
    // The relayer only paid the transaction fee and nothing else.
    let paid = relayer_before - f.env.lamports(&f.env.relayer.pubkey());
    assert!(paid > 0 && paid <= 10_000, "relayer paid {paid}");
}

#[test]
fn second_allowed_origin_works() {
    let mut f = fixture();
    assert_ok(f.run(&Opts { origin: ORIGIN_2.into(), ..Opts::default() }));
}

#[test]
fn wrong_passkey_rejected() {
    let mut f = fixture();
    let stranger = TestPasskey::new("stranger");
    assert_wallet_err(f.run_with(&stranger, &Opts::default()), WalletError::UnknownPasskey);
    f.assert_untouched();
}

#[test]
fn wrong_origin_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { origin: "https://wallet.niara.test.evil.com".into(), ..Opts::default() });
    assert_wallet_err(res, WalletError::OriginNotAllowed);
    let res = f.run(&Opts { origin: "https://wallet.niara.tes".into(), ..Opts::default() });
    assert_wallet_err(res, WalletError::OriginNotAllowed);
    f.assert_untouched();
}

#[test]
fn wrong_rp_id_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { rp_id: "evil.test".into(), ..Opts::default() });
    assert_wallet_err(res, WalletError::RpIdMismatch);
    f.assert_untouched();
}

#[test]
fn missing_uv_rejected() {
    let mut f = fixture();
    assert_wallet_err(f.run(&Opts { flags: 0x01, ..Opts::default() }), WalletError::UserNotVerified);
    f.assert_untouched();
}

#[test]
fn missing_up_rejected() {
    let mut f = fixture();
    assert_wallet_err(f.run(&Opts { flags: 0x04, ..Opts::default() }), WalletError::UserNotPresent);
    f.assert_untouched();
}

#[test]
fn wrong_type_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { typ: "webauthn.create".into(), ..Opts::default() });
    assert_wallet_err(res, WalletError::WrongClientDataType);
    f.assert_untouched();
}

#[test]
fn cross_origin_rejected() {
    let mut f = fixture();
    assert_wallet_err(f.run(&Opts { cross_origin: true, ..Opts::default() }), WalletError::CrossOrigin);
    f.assert_untouched();
}

#[test]
fn malformed_client_data_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { client_data_override: Some("{\"type\":".into()), ..Opts::default() });
    assert_wallet_err(res, WalletError::ClientDataMalformed);
    f.assert_untouched();
}

#[test]
fn short_authenticator_data_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { auth_data_override: Some(vec![0u8; 36]), ..Opts::default() });
    assert_wallet_err(res, WalletError::AuthenticatorDataTooShort);
    f.assert_untouched();
}

#[test]
fn replayed_nonce_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    assert_ok(f.env.relay(&[s.precompile.clone(), s.execute.clone()]));
    // Same signed instructions, new transaction (fresh blockhash).
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::BadNonce);
    assert_eq!(f.env.lamports(&f.recipient), AMOUNT);
    assert_eq!(f.env.wallet(&f.wallet).nonce, 1);
}

#[test]
fn future_nonce_rejected() {
    let mut f = fixture();
    assert_wallet_err(f.run(&Opts { nonce: Some(1), ..Opts::default() }), WalletError::BadNonce);
    f.assert_untouched();
}

#[test]
fn expired_rejected() {
    let mut f = fixture();
    assert_wallet_err(f.run(&Opts { expires_in: -1, ..Opts::default() }), WalletError::Expired);

    // Signed in time, submitted late.
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    f.env.warp(301);
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::Expired);
    f.assert_untouched();
}

#[test]
fn tampered_action_rejected() {
    let mut f = fixture();
    // The owner signed 1 lamport; the submitted action says AMOUNT.
    let res = f.run(&Opts { signed_action: Some(f.action(1)), ..Opts::default() });
    assert_wallet_err(res, WalletError::ChallengeMismatch);

    // A relayer swapping the recipient is the same case.
    let thief = Pubkey::new_unique();
    let evil = WalletAction::TransferSol { recipient: thief, lamports: AMOUNT, reference: None };
    let honest = f.action(AMOUNT);
    let res = f.env.exec_with(&f.pk, &f.wallet, evil, vec![w(thief)], &Opts {
        signed_action: Some(honest),
        ..Opts::default()
    });
    assert_wallet_err(res, WalletError::ChallengeMismatch);
    assert_eq!(f.env.lamports(&thief), 0);
    f.assert_untouched();
}

#[test]
fn signature_for_other_wallet_rejected() {
    let mut f = fixture();
    let res = f.run(&Opts { signed_wallet: Some(Pubkey::new_unique()), ..Opts::default() });
    assert_wallet_err(res, WalletError::ChallengeMismatch);
    f.assert_untouched();
}

#[test]
fn passkey_on_two_wallets_cannot_cross_replay() {
    // The same passkey owns wallet A and (as second key) wallet B. An
    // assertion for A must not authorize the same action on B.
    let mut f = fixture();
    let other = TestPasskey::new("other-first");
    let wallet_b = f.env.create_wallet(&other);
    assert_ok(f.env.exec(&other, &wallet_b, WalletAction::AddPasskey { passkey: f.pk.record() }, vec![]));
    // Bring A to the same nonce as B (1).
    assert_ok(f.run(&Opts::default()));
    let before = f.env.lamports(&f.recipient);

    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    let mut execute_b = s.execute.clone();
    execute_b.accounts[2].pubkey = wallet_b; // [payer, config, wallet, ...]
    assert_wallet_err(f.env.relay(&[s.precompile, execute_b]), WalletError::ChallengeMismatch);
    assert_eq!(f.env.lamports(&f.recipient), before);
    assert_eq!(f.env.wallet(&wallet_b).nonce, 1);
}

#[test]
fn missing_precompile_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    assert_wallet_err(f.env.relay(&[s.execute]), WalletError::PrecompileCount);
    f.assert_untouched();
}

#[test]
fn precompile_signature_reused_by_second_execute_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    let res = f.env.relay(&[s.precompile, s.execute.clone(), s.execute]);
    assert_wallet_err(res, WalletError::ExecuteCount);
    f.assert_untouched();
}

#[test]
fn two_precompiles_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    let res = f.env.relay(&[s.precompile.clone(), s.precompile, s.execute]);
    assert_wallet_err(res, WalletError::PrecompileCount);
    f.assert_untouched();
}

#[test]
fn precompile_with_two_signatures_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    // Same signature twice in one precompile instruction (both verify).
    let d = &s.precompile.data;
    let (offsets, body) = (d[2..16].to_vec(), d[16..].to_vec());
    let shift = 14u16;
    let mut data = vec![2u8, 0u8];
    for _ in 0..2 {
        for k in 0..7 {
            let mut v = u16::from_le_bytes([offsets[2 * k], offsets[2 * k + 1]]);
            if matches!(k, 0 | 2 | 4) {
                v += shift; // signature, pubkey and message offsets
            }
            data.extend_from_slice(&v.to_le_bytes());
        }
    }
    data.extend_from_slice(&body);
    let mut pre = s.precompile.clone();
    pre.data = data;
    assert_wallet_err(f.env.relay(&[pre, s.execute]), WalletError::PrecompileSignatureCount);
    f.assert_untouched();
}

#[test]
fn precompile_external_data_rejected() {
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    // Point the message at instruction 0 explicitly (the precompile itself):
    // it still verifies, but the program only accepts u16::MAX.
    let mut pre = s.precompile.clone();
    pre.data[14..16].copy_from_slice(&0u16.to_le_bytes());
    assert_wallet_err(f.env.relay(&[pre, s.execute]), WalletError::PrecompileExternalData);
    f.assert_untouched();
}

#[test]
fn precompile_message_must_be_the_assertion() {
    // A valid passkey signature over some other message.
    let mut f = fixture();
    let action = f.action(AMOUNT);
    let s = f.env.sign_execute(&f.pk, &f.wallet, &action, vec![w(f.recipient)], &Opts::default());
    let other = b"some other message the passkey once signed".to_vec();
    let sig = f.pk.sign(&other, false);
    let pre = secp256r1_ix(&f.pk.pubkey, &sig, &other);
    assert_wallet_err(f.env.relay(&[pre, s.execute]), WalletError::MessageMismatch);
    f.assert_untouched();
}

#[test]
fn high_s_signature_rejected_by_precompile() {
    let mut f = fixture();
    assert_failed_at(f.run(&Opts { high_s: true, ..Opts::default() }), 0);
    f.assert_untouched();
}
