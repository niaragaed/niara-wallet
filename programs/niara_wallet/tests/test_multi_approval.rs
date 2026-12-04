//! Multi-device approval: approval threshold, high-value amounts, several
//! assertions in one precompile, and the migration of legacy wallets.
mod common;

use anchor_lang::{prelude::Pubkey, solana_program::instruction::AccountMeta, AnchorDeserialize};
use common::*;
use litesvm::types::TransactionResult;
use niara_wallet::{
    accounts, error::WalletError, instruction, AgentLimits, ClientDataJson, DailyAllowance, MintLimit,
    WalletAction, LEGACY_WALLET_SPACE, WALLET_SPACE,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

const SOL: u64 = 1_000_000_000;
/// Daily single-approval allowances set by `policy()`.
const ALLOW_SOL: u64 = SOL;
const ALLOW_TOKEN: u64 = 1_000_000;
/// One base unit over the allowance: needs the threshold.
const OVER_SOL: u64 = ALLOW_SOL + 1;
const OVER_TOKEN: u64 = ALLOW_TOKEN + 1;

struct Fixture {
    env: Env,
    a: TestPasskey,
    b: TestPasskey,
    wallet: Pubkey,
    mint: Pubkey,
    source: Pubkey,
    merchant: Pubkey,
    merchant_ata: Pubkey,
}

/// Wallet with passkey A; tokens on an SPL mint.
fn one_device() -> Fixture {
    let mut env = Env::new();
    let a = TestPasskey::new("device A");
    let b = TestPasskey::new("device B");
    let wallet = env.create_wallet(&a);
    let program = spl_token_id();
    let mint = env.create_mint(&program, 6);
    let source = env.create_token_account(&program, &mint, &wallet, 100 * ALLOW_TOKEN);
    let merchant = Pubkey::new_unique();
    let merchant_ata = env.create_token_account(&program, &mint, &merchant, 0);
    Fixture { env, a, b, wallet, mint, source, merchant, merchant_ata }
}

/// Passkeys A and B, threshold 2, high values for SOL and the mint.
fn two_of_two() -> Fixture {
    let mut f = one_device();
    assert_ok(f.by(&["a"], WalletAction::AddPasskey { passkey: f.b.record() }, vec![]));
    assert_ok(f.by(&["a"], f.policy(2), vec![]));
    let w = f.env.wallet(&f.wallet);
    assert_eq!(w.approval_threshold, 2);
    assert_eq!(w.sol_daily_allowance, ALLOW_SOL);
    assert_eq!(w.allowances.len(), 1);
    assert_eq!((w.allowances[0].mint, w.allowances[0].amount, w.allowances[0].spent_today), (f.mint, ALLOW_TOKEN, 0));
    f
}

impl Fixture {
    fn pk(&self, name: &str) -> &TestPasskey {
        match name {
            "a" => &self.a,
            "b" => &self.b,
            _ => unreachable!(),
        }
    }

    fn by(&mut self, who: &[&str], action: WalletAction, rem: Vec<AccountMeta>) -> TransactionResult {
        let signers: Vec<TestPasskey> = who.iter().map(|n| clone_pk(self.pk(n))).collect();
        let refs: Vec<&TestPasskey> = signers.iter().collect();
        let wallet = self.wallet;
        self.env.exec_by(&refs, &wallet, action, rem)
    }

    fn policy(&self, threshold: u8) -> WalletAction {
        WalletAction::SetPolicy {
            threshold,
            sol_daily_allowance: ALLOW_SOL,
            allowances: vec![DailyAllowance { mint: self.mint, amount: ALLOW_TOKEN }],
        }
    }

    fn pay_token(&self, amount: u64) -> (WalletAction, Vec<AccountMeta>) {
        (
            WalletAction::TransferToken {
                mint: self.mint,
                recipient: self.merchant,
                amount,
                decimals: 6,
                reference: None,
            },
            vec![w(self.source), r(self.mint), w(self.merchant_ata), r(spl_token_id())],
        )
    }

    fn pay_sol(&self, lamports: u64) -> (WalletAction, Vec<AccountMeta>) {
        (
            WalletAction::TransferSol { recipient: self.merchant, lamports, reference: None },
            vec![w(self.merchant)],
        )
    }

    fn nonce(&self) -> u64 {
        self.env.wallet(&self.wallet).nonce
    }
}

fn clone_pk(pk: &TestPasskey) -> TestPasskey {
    TestPasskey { sk: pk.sk.clone(), pubkey: pk.pubkey, credential_id_hash: pk.credential_id_hash }
}

// ------------------------------------------------------------ 1-of-1

#[test]
fn one_of_one_unchanged() {
    // A new wallet: threshold 1, no high-value amounts; one passkey does
    // everything, including protected actions and large transfers.
    let mut f = one_device();
    let w = f.env.wallet(&f.wallet);
    assert_eq!((w.approval_threshold, w.sol_daily_allowance, w.allowances.len()), (1, 0, 0));
    assert_eq!(f.env.svm.get_account(&f.wallet).unwrap().data.len(), WALLET_SPACE);

    let (a, rem) = f.pay_sol(3 * SOL);
    assert_ok(f.by(&["a"], a, rem));
    let (a, rem) = f.pay_token(50 * ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
    assert_ok(f.by(&["a"], WalletAction::AddPasskey { passkey: f.b.record() }, vec![]));
    assert_ok(f.by(&["a"], WalletAction::RemovePasskey { pubkey: f.b.pubkey }, vec![]));
    assert_eq!(f.nonce(), 4);
}

#[test]
fn threshold_one_is_unaffected_by_allowances() {
    // Threshold 1 with allowances set: every transfer has one approval, the
    // allowances never apply and nothing is counted.
    let mut f = one_device();
    assert_ok(f.by(&["a"], f.policy(1), vec![]));
    for _ in 0..3 {
        let (a, rem) = f.pay_token(2 * ALLOW_TOKEN);
        assert_ok(f.by(&["a"], a, rem));
        let (a, rem) = f.pay_sol(OVER_SOL);
        assert_ok(f.by(&["a"], a, rem));
    }
    let w = f.env.wallet(&f.wallet);
    assert_eq!((w.sol_spent_today, w.allowances[0].spent_today), (0, 0));
}

// ------------------------------------------------------------ 2-of-2

#[test]
fn two_of_two_with_one_signature_refused() {
    let mut f = two_of_two();
    let nonce = f.nonce();
    for who in [["a"], ["b"]] {
        let (a, rem) = f.pay_sol(OVER_SOL);
        assert_wallet_err(f.by(&who, a, rem), WalletError::NotEnoughApprovals);
        let a = WalletAction::AddPasskey { passkey: TestPasskey::new("c").record() };
        assert_wallet_err(f.by(&who, a, vec![]), WalletError::NotEnoughApprovals);
    }
    assert_eq!(f.nonce(), nonce);
    assert_eq!(f.env.lamports(&f.merchant), 0);

    // Both devices, in either order.
    let (a, rem) = f.pay_sol(OVER_SOL);
    assert_ok(f.by(&["a", "b"], a, rem));
    let (a, rem) = f.pay_sol(OVER_SOL);
    assert_ok(f.by(&["b", "a"], a, rem));
    assert_eq!(f.env.lamports(&f.merchant), 2 * OVER_SOL);
}

#[test]
fn same_passkey_twice_refused() {
    let mut f = two_of_two();
    let (a, rem) = f.pay_sol(OVER_SOL);
    assert_wallet_err(f.by(&["a", "a"], a, rem), WalletError::DuplicateSigner);
    let (a, rem) = f.pay_sol(1);
    assert_wallet_err(f.by(&["b", "b"], a, rem), WalletError::DuplicateSigner);
    assert_eq!(f.env.lamports(&f.merchant), 0);
}

#[test]
fn small_single_approval_transfers_stop_at_the_allowance() {
    // The stolen-device case: many transfers, each small, from one device.
    let mut f = two_of_two();
    let step = ALLOW_TOKEN / 4;
    for _ in 0..4 {
        let (a, rem) = f.pay_token(step);
        assert_ok(f.by(&["a"], a, rem));
    }
    assert_eq!(f.env.wallet(&f.wallet).allowances[0].spent_today, ALLOW_TOKEN);
    // The allowance is used up: even one base unit needs both devices now.
    let (a, rem) = f.pay_token(1);
    assert_wallet_err(f.by(&["a"], a.clone(), rem.clone()), WalletError::NotEnoughApprovals);
    assert_wallet_err(f.by(&["b"], a.clone(), rem.clone()), WalletError::NotEnoughApprovals);
    assert_ok(f.by(&["a", "b"], a, rem));
    assert_eq!(f.env.token(&f.merchant_ata).amount, ALLOW_TOKEN + 1);

    // Exactly the allowance in one transfer fits; one unit more does not.
    let mut g = two_of_two();
    let (a, rem) = g.pay_token(OVER_TOKEN);
    assert_wallet_err(g.by(&["a"], a, rem), WalletError::NotEnoughApprovals);
    let (a, rem) = g.pay_token(ALLOW_TOKEN);
    assert_ok(g.by(&["b"], a, rem));
}

#[test]
fn the_next_day_resets_the_allowance() {
    let mut f = two_of_two();
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
    let (a, rem) = f.pay_token(1);
    assert_wallet_err(f.by(&["a"], a, rem), WalletError::NotEnoughApprovals);
    // Next UTC day: the counter starts again.
    let now = f.env.now();
    f.env.set_time((now / DAY + 1) * DAY + 5);
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
    let w = f.env.wallet(&f.wallet);
    assert_eq!(w.day_index, f.env.now() / DAY);
    assert_eq!(w.allowances[0].spent_today, ALLOW_TOKEN);
}

#[test]
fn threshold_approved_transfers_do_not_consume_the_allowance() {
    let mut f = two_of_two();
    let (a, rem) = f.pay_token(5 * ALLOW_TOKEN);
    assert_ok(f.by(&["a", "b"], a, rem));
    let (a, rem) = f.pay_sol(2 * SOL);
    assert_ok(f.by(&["b", "a"], a, rem));
    let w = f.env.wallet(&f.wallet);
    assert_eq!((w.sol_spent_today, w.allowances[0].spent_today), (0, 0));
    // The whole allowance is still there for one device.
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
}

#[test]
fn sol_and_tokens_are_tracked_separately() {
    let mut f = two_of_two();
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
    // Tokens used up; SOL untouched.
    let (a, rem) = f.pay_sol(ALLOW_SOL);
    assert_ok(f.by(&["a"], a, rem));
    let state = f.env.wallet(&f.wallet);
    assert_eq!((state.sol_spent_today, state.allowances[0].spent_today), (ALLOW_SOL, ALLOW_TOKEN));
    let (a, rem) = f.pay_sol(1);
    assert_wallet_err(f.by(&["b"], a, rem), WalletError::NotEnoughApprovals);

    // A mint without an allowance has none: every single-device transfer needs both.
    let other = f.env.create_mint(&spl_token_id(), 6);
    let wallet = f.wallet;
    let src = f.env.create_token_account(&spl_token_id(), &other, &wallet, 10 * ALLOW_TOKEN);
    let dst = f.env.create_token_account(&spl_token_id(), &other, &f.merchant, 0);
    let a = WalletAction::TransferToken { mint: other, recipient: f.merchant, amount: 1, decimals: 6, reference: None };
    let rem = vec![w(src), r(other), w(dst), r(spl_token_id())];
    assert_wallet_err(f.by(&["a"], a.clone(), rem.clone()), WalletError::NotEnoughApprovals);
    assert_ok(f.by(&["a", "b"], a, rem));
}

#[test]
fn a_policy_change_keeps_todays_spending() {
    let mut f = two_of_two();
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["a"], a, rem));
    let (a, rem) = f.pay_sol(ALLOW_SOL / 2);
    assert_ok(f.by(&["a"], a, rem));
    // Same policy set again (both devices): counters are not reset.
    assert_ok(f.by(&["a", "b"], f.policy(2), vec![]));
    let w = f.env.wallet(&f.wallet);
    assert_eq!((w.sol_spent_today, w.allowances[0].spent_today), (ALLOW_SOL / 2, ALLOW_TOKEN));
    let (a, rem) = f.pay_token(1);
    assert_wallet_err(f.by(&["a"], a, rem), WalletError::NotEnoughApprovals);
}

#[test]
fn protected_actions_need_two() {
    let mut f = two_of_two();
    let agent = Keypair::new().pubkey();
    let policy = agent_pda(&f.wallet, &agent);
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: 10, daily_cap: 100 }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    let c = TestPasskey::new("device C");
    let cases: Vec<(WalletAction, Vec<AccountMeta>)> = vec![
        (WalletAction::AddPasskey { passkey: c.record() }, vec![]),
        (WalletAction::RemovePasskey { pubkey: c.pubkey }, vec![]),
        (WalletAction::AddAgent { agent, limits: limits.clone() }, vec![w(policy)]),
        (WalletAction::UpdateAgentLimits { agent, limits }, vec![w(policy)]),
        (
            WalletAction::ApproveDelegation {
                token_account: f.source,
                delegate: EXCHANGE,
                amount: 5,
                decimals: 6,
                expires_at: f.env.now() + DAY,
            },
            vec![w(f.source), r(f.mint), r(EXCHANGE), r(spl_token_id()), w(delegation_pda(&f.wallet, &f.mint, &EXCHANGE))],
        ),
        (f.policy(2), vec![]),
    ];
    for (action, rem) in cases {
        let before = f.nonce();
        assert_wallet_err(f.by(&["a"], action.clone(), rem.clone()), WalletError::NotEnoughApprovals);
        assert_eq!(f.nonce(), before, "{action:?} ran with one approval");
        assert_ok(f.by(&["a", "b"], action, rem));
    }
    assert_eq!(
        f.env.token(&f.source).delegate,
        anchor_lang::solana_program::program_option::COption::Some(EXCHANGE)
    );

    // Only reducing risk needs one device: revoking the agent and the delegate.
    assert_ok(f.by(&["b"], WalletAction::RevokeAgent { agent }, vec![w(policy)]));
    assert!(f.env.policy(&policy).revoked);
    // Alias changes need one too.
    let src = f.source;
    let record = delegation_pda(&f.wallet, &f.mint, &EXCHANGE);
    let relayer = f.env.relayer.pubkey();
    assert_ok(f.by(
        &["b"],
        WalletAction::Revoke { token_account: src },
        vec![w(src), r(spl_token_id()), w(record), w(relayer)],
    ));
    assert!(f.env.svm.get_account(&record).is_none_or(|a| a.data.is_empty()), "record closed");
    let alias = alias_pda("two.devices");
    assert_ok(f.by(&["a"], WalletAction::RegisterAlias { handle: "two.devices".into() }, vec![w(alias)]));
}

#[test]
fn more_approvals_than_needed_are_fine() {
    let mut f = two_of_two();
    let c = TestPasskey::new("device C");
    assert_ok(f.by(&["a", "b"], WalletAction::AddPasskey { passkey: c.record() }, vec![]));
    let wallet = f.wallet;
    let (a, rem) = f.pay_sol(OVER_SOL);
    let (pa, pb) = (clone_pk(&f.a), clone_pk(&f.b));
    assert_ok(f.env.exec_by(&[&c, &pa, &pb], &wallet, a, rem));
    // A low-value payment with three signatures also works.
    let (a, rem) = f.pay_sol(1);
    assert_ok(f.env.exec_by(&[&pb, &c, &pa], &wallet, a, rem));
}

#[test]
fn every_assertion_is_fully_checked() {
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(OVER_SOL);
    let good = Opts::default();
    let bad_cases: Vec<(Opts, WalletError)> = vec![
        (Opts { origin: "https://evil.example".into(), ..Opts::default() }, WalletError::OriginNotAllowed),
        (Opts { rp_id: "evil.example".into(), ..Opts::default() }, WalletError::RpIdMismatch),
        (Opts { flags: 0x01, ..Opts::default() }, WalletError::UserNotVerified),
        (Opts { flags: 0x04, ..Opts::default() }, WalletError::UserNotPresent),
        (Opts { typ: "webauthn.create".into(), ..Opts::default() }, WalletError::WrongClientDataType),
        (Opts { cross_origin: true, ..Opts::default() }, WalletError::CrossOrigin),
        (Opts { signed_action: Some(f.pay_sol(1).0), ..Opts::default() }, WalletError::ChallengeMismatch),
        (Opts { auth_data_override: Some(vec![5u8; 36]), ..Opts::default() }, WalletError::AuthenticatorDataTooShort),
    ];
    for (bad, err) in bad_cases {
        // Bad second assertion, then bad first assertion.
        let s = f.env.sign_execute_by(&[(&f.a, &good), (&f.b, &bad)], &wallet, &action, rem.clone());
        assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), err);
        let s = f.env.sign_execute_by(&[(&f.b, &bad), (&f.a, &good)], &wallet, &action, rem.clone());
        assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), err);
    }
    // A key that is not on the wallet, as second signer.
    let stranger = TestPasskey::new("stranger");
    let s = f.env.sign_execute_by(&[(&f.a, &good), (&stranger, &good)], &wallet, &action, rem.clone());
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::UnknownPasskey);
    assert_eq!(f.env.lamports(&f.merchant), 0);
}

#[test]
fn client_data_count_must_match_signatures() {
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(OVER_SOL);
    let opts = Opts::default();
    let s = f.env.sign_execute_by(&[(&f.a, &opts), (&f.b, &opts)], &wallet, &action, rem.clone());
    // Drop the second clientDataJSON.
    let nonce = f.nonce();
    let decoded = instruction::Execute::try_from_slice(&s.execute.data[8..]).unwrap();
    let one = f.env.execute_ix(&wallet, &action, nonce, decoded.expires_at, decoded.client_data[..1].to_vec(), rem);
    assert_wallet_err(f.env.relay(&[s.precompile, one]), WalletError::PrecompileSignatureCount);
}

#[test]
fn precompile_with_five_signatures_rejected() {
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(1);
    let keys: Vec<TestPasskey> = (0..5).map(|i| TestPasskey::new(&format!("k{i}"))).collect();
    let opts = Opts::default();
    let list: Vec<_> = keys.iter().map(|k| (k, &opts)).collect();
    let s = f.env.sign_execute_by(&list, &wallet, &action, rem);
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::PrecompileSignatureCount);
}

#[test]
fn shared_message_bytes_in_precompile_accepted() {
    // Two signatures over identical messages may point at the same bytes.
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(OVER_SOL);
    let opts = Opts::default();
    let nonce = f.nonce();
    let exp = f.env.now() + 300;
    let (sa, ca) = f.env.assertion(&f.a, &wallet, &action, nonce, exp, &opts);
    let (sb, cb) = f.env.assertion(&f.b, &wallet, &action, nonce, exp, &opts);
    assert_eq!(sa.message, sb.message);
    // header | 2 offsets | pkA sigA pkB sigB | message
    let mut data = vec![2u8, 0];
    let body = 2 + 2 * 14;
    let msg_off = body + 2 * 97;
    for i in 0..2 {
        let pk = (body + i * 97) as u16;
        for v in [pk + 33, u16::MAX, pk, u16::MAX, msg_off as u16, sa.message.len() as u16, u16::MAX] {
            data.extend_from_slice(&v.to_le_bytes());
        }
    }
    for s in [&sa, &sb] {
        data.extend_from_slice(&s.pubkey);
        data.extend_from_slice(&s.signature);
    }
    data.extend_from_slice(&sa.message);
    let pre = anchor_lang::solana_program::instruction::Instruction::new_with_bytes(SECP256R1_ID, &data, vec![]);
    let exec = f.env.execute_ix(&wallet, &action, nonce, exp, vec![ca, cb], rem);
    assert_ok(f.env.relay(&[pre, exec]));
    assert_eq!(f.env.lamports(&f.merchant), OVER_SOL);
}

// ------------------------------------------------------------ compact clientDataJSON

#[test]
fn compact_client_data_accepted_and_checked() {
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(OVER_SOL);
    // relying party 0 is (niaraglobal.com, https://wallet.niaraglobal.com).
    let compact = Opts { compact: Some(0), ..Opts::default() };
    let s = f.env.sign_execute_by(&[(&f.a, &compact), (&f.b, &Opts::default())], &wallet, &action, rem.clone());
    assert_ok(f.env.relay(&[s.precompile, s.execute]));

    // The rebuilt bytes must be what was signed: wrong relying party number.
    let (action, rem) = f.pay_sol(OVER_SOL);
    let wrong = Opts { compact: Some(1), ..Opts::default() };
    let s = f.env.sign_execute_by(&[(&f.a, &wrong), (&f.b, &compact)], &wallet, &action, rem.clone());
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::MessageMismatch);
    let none = Opts { compact: Some(7), ..Opts::default() };
    let s = f.env.sign_execute_by(&[(&f.a, &none), (&f.b, &compact)], &wallet, &action, rem.clone());
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::OriginNotAllowed);

    // Extra members after crossOrigin are kept and still parsed.
    let extra = Opts {
        compact: Some(0),
        client_data_override: None,
        ..Opts::default()
    };
    let nonce = f.nonce();
    let exp = f.env.now() + 300;
    let (sig_b, cdj_b) = f.env.assertion(&f.b, &wallet, &action, nonce, exp, &extra);
    let challenge = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        payload_hash(CHAIN_TAG, &wallet, &action, nonce, exp),
    );
    let chrome = format!(
        r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{ORIGIN}","crossOrigin":false,"other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}}"#
    );
    let mut msg_a = sha256(RP_ID.as_bytes()).to_vec();
    msg_a.extend_from_slice(&[0x05, 0, 0, 0, 1]);
    msg_a.extend_from_slice(&sha256(chrome.as_bytes()));
    let sig_a = PrecompileSig { pubkey: f.a.pubkey, signature: f.a.sign(&msg_a, false), message: msg_a };
    let rest = chrome.split(r#""crossOrigin":false"#).nth(1).unwrap().as_bytes().to_vec();
    let cdj_a = ClientDataJson::Compact { origin: 0, rest };
    let exec = f.env.execute_ix(&wallet, &action, nonce, exp, vec![cdj_a, cdj_b], rem.clone());
    assert_ok(f.env.relay(&[secp256r1_multi_ix(&[sig_a.clone(), sig_b.clone()]), exec]));

    // A rest that adds topOrigin is refused like any cross-origin assertion.
    let nonce = f.nonce();
    let (sig_b, cdj_b) = f.env.assertion(&f.b, &wallet, &action, nonce, exp, &extra);
    let challenge = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        payload_hash(CHAIN_TAG, &wallet, &action, nonce, exp),
    );
    let framed = format!(
        r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{ORIGIN}","crossOrigin":false,"topOrigin":"https://evil.example"}}"#
    );
    let mut msg_a = sha256(RP_ID.as_bytes()).to_vec();
    msg_a.extend_from_slice(&[0x05, 0, 0, 0, 2]);
    msg_a.extend_from_slice(&sha256(framed.as_bytes()));
    let sig_a = PrecompileSig { pubkey: f.a.pubkey, signature: f.a.sign(&msg_a, false), message: msg_a };
    let rest = framed.split(r#""crossOrigin":false"#).nth(1).unwrap().as_bytes().to_vec();
    let exec = f.env.execute_ix(&wallet, &action, nonce, exp, vec![ClientDataJson::Compact { origin: 0, rest }, cdj_b], rem);
    assert_wallet_err(f.env.relay(&[secp256r1_multi_ix(&[sig_a, sig_b]), exec]), WalletError::CrossOrigin);
}

#[test]
fn same_client_data_reused_and_checked() {
    let mut f = two_of_two();
    let wallet = f.wallet;
    let (action, rem) = f.pay_sol(OVER_SOL);
    let opts = Opts::default();
    let nonce = f.nonce();
    let exp = f.env.now() + 300;
    let (sa, ca) = f.env.assertion(&f.a, &wallet, &action, nonce, exp, &opts);
    let (sb, _) = f.env.assertion(&f.b, &wallet, &action, nonce, exp, &opts);
    // Forward references and out-of-range entries are refused.
    for bad in [vec![ClientDataJson::Same(0), ca.clone()], vec![ca.clone(), ClientDataJson::Same(1)]] {
        let exec = f.env.execute_ix(&wallet, &action, nonce, exp, bad, rem.clone());
        assert_wallet_err(f.env.relay(&[secp256r1_multi_ix(&[sa.clone(), sb.clone()]), exec]), WalletError::ClientDataMalformed);
    }
    let exec = f.env.execute_ix(&wallet, &action, nonce, exp, vec![ca, ClientDataJson::Same(0)], rem);
    assert_ok(f.env.relay(&[secp256r1_multi_ix(&[sa, sb]), exec]));
    assert_eq!(f.env.lamports(&f.merchant), OVER_SOL);
}

// ------------------------------------------------------------ policy rules

#[test]
fn remove_below_threshold_refused() {
    let mut f = two_of_two();
    let pb = f.b.pubkey;
    assert_wallet_err(
        f.by(&["a", "b"], WalletAction::RemovePasskey { pubkey: pb }, vec![]),
        WalletError::BelowThreshold,
    );
    assert_eq!(f.env.wallet(&f.wallet).passkeys.len(), 2);
    // Lower the threshold first (both devices), then one device may remove.
    assert_ok(f.by(&["a", "b"], f.policy(1), vec![]));
    assert_ok(f.by(&["a"], WalletAction::RemovePasskey { pubkey: pb }, vec![]));
    assert_eq!(f.env.wallet(&f.wallet).passkeys, vec![f.a.record()]);
}

#[test]
fn set_policy_validation() {
    let mut f = one_device();
    let m = f.mint;
    let al = |amount| DailyAllowance { mint: m, amount };
    let cases: Vec<(u8, Vec<DailyAllowance>, WalletError)> = vec![
        (0, vec![], WalletError::InvalidThreshold),
        (2, vec![], WalletError::InvalidThreshold),
        (1, vec![al(0)], WalletError::InvalidAllowances),
        (1, vec![al(5), al(6)], WalletError::InvalidAllowances),
        (1, vec![DailyAllowance { mint: Pubkey::default(), amount: 1 }], WalletError::InvalidAllowances),
        (
            1,
            (0..5).map(|_| DailyAllowance { mint: Pubkey::new_unique(), amount: 1 }).collect(),
            WalletError::InvalidAllowances,
        ),
    ];
    for (threshold, allowances, err) in cases {
        let a = WalletAction::SetPolicy { threshold, sol_daily_allowance: 0, allowances };
        assert_wallet_err(f.by(&["a"], a, vec![]), err);
    }
    assert_wallet_err(
        f.by(&["a"], f.policy(1), vec![w(Pubkey::new_unique())]),
        WalletError::UnexpectedAccounts,
    );
    // Four mints and a SOL allowance, then clear everything.
    let four: Vec<DailyAllowance> = (0..4).map(|i| DailyAllowance { mint: Pubkey::new_unique(), amount: i + 1 }).collect();
    let a = WalletAction::SetPolicy { threshold: 1, sol_daily_allowance: 7, allowances: four.clone() };
    assert_ok(f.by(&["a"], a, vec![]));
    let w = f.env.wallet(&f.wallet);
    assert_eq!(w.allowances.iter().map(|x| (x.mint, x.amount)).collect::<Vec<_>>(), four.iter().map(|x| (x.mint, x.amount)).collect::<Vec<_>>());
    assert_eq!(w.sol_daily_allowance, 7);
    let a = WalletAction::SetPolicy { threshold: 1, sol_daily_allowance: 0, allowances: vec![] };
    assert_ok(f.by(&["a"], a, vec![]));
    let w = f.env.wallet(&f.wallet);
    assert_eq!((w.sol_daily_allowance, w.allowances.len()), (0, 0));
}

#[test]
fn lowering_the_threshold_needs_the_current_threshold() {
    let mut f = two_of_two();
    assert_wallet_err(f.by(&["b"], f.policy(1), vec![]), WalletError::NotEnoughApprovals);
    assert_ok(f.by(&["b", "a"], f.policy(1), vec![]));
    let (a, rem) = f.pay_sol(OVER_SOL);
    assert_ok(f.by(&["b"], a, rem));
}

// ------------------------------------------------------------ migration

#[test]
fn existing_wallet_migrated() {
    let mut f = one_device();
    // An agent created before the upgrade.
    let agent = Keypair::new();
    f.env.svm.airdrop(&agent.pubkey(), SOL).unwrap();
    let policy = agent_pda(&f.wallet, &agent.pubkey());
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: 10, daily_cap: 100 }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    assert_ok(f.by(&["a"], WalletAction::AddAgent { agent: agent.pubkey(), limits }, vec![w(policy)]));
    assert_ok(f.by(&["a"], WalletAction::AddPasskey { passkey: f.b.record() }, vec![]));

    // Turn it into a wallet as the previous program version left it: 313
    // bytes, stale bytes after `bump` (as after a passkey removal).
    let wallet = f.wallet;
    f.env.make_legacy(&wallet, 0xAB);
    let legacy_rent = f.env.svm.minimum_balance_for_rent_exemption(LEGACY_WALLET_SPACE);
    let mut acc = f.env.svm.get_account(&wallet).unwrap();
    acc.lamports = legacy_rent + 3 * SOL;
    f.env.svm.set_account(wallet, acc).unwrap();
    let before = f.env.wallet(&wallet);
    assert_eq!(f.env.svm.get_account(&wallet).unwrap().data.len(), LEGACY_WALLET_SPACE);

    // The agent can still pay from the legacy wallet (read only).
    let pay_ix = ix(
        accounts::AgentTransfer {
            agent: agent.pubkey(),
            wallet,
            policy,
            mint: f.mint,
            source: f.source,
            destination: f.merchant_ata,
            reference: Pubkey::new_unique(),
            token_program: spl_token_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::AgentTransfer { amount: 10, recipient: f.merchant },
    );
    assert_ok(f.env.send(&[pay_ix], &[&agent]));
    assert_eq!(f.env.svm.get_account(&wallet).unwrap().data.len(), LEGACY_WALLET_SPACE);

    // First owner action: grown to the new size, threshold 1, no limits;
    // everything else kept. The payer added the rent difference, so the
    // wallet's own SOL is untouched.
    let relayer_before = f.env.lamports(&f.env.relayer.pubkey());
    let (a, rem) = f.pay_sol(SOL);
    assert_ok(f.by(&["b"], a, rem));
    let acc = f.env.svm.get_account(&wallet).unwrap();
    assert_eq!(acc.data.len(), WALLET_SPACE);
    let new_rent = f.env.svm.minimum_balance_for_rent_exemption(WALLET_SPACE);
    assert_eq!(acc.lamports, new_rent + 2 * SOL);
    let relayer_paid = relayer_before - f.env.lamports(&f.env.relayer.pubkey());
    assert!(relayer_paid >= new_rent - legacy_rent && relayer_paid <= new_rent - legacy_rent + 20_000);
    let after: niara_wallet::Wallet = f.env.fetch(&wallet);
    assert_eq!(after.id, before.id);
    assert_eq!(after.passkeys, before.passkeys);
    assert_eq!(after.bump, before.bump);
    assert_eq!(after.nonce, before.nonce + 1);
    assert_eq!((after.approval_threshold, after.sol_daily_allowance, after.allowances.len()), (1, 0, 0));

    // The migrated wallet takes a policy like any other, allowances included.
    assert_ok(f.by(&["a"], f.policy(2), vec![]));
    let (a, rem) = f.pay_token(ALLOW_TOKEN);
    assert_ok(f.by(&["b"], a, rem));
    let (a, rem) = f.pay_token(1);
    assert_wallet_err(f.by(&["b"], a, rem), WalletError::NotEnoughApprovals);
    let (a, rem) = f.pay_sol(OVER_SOL);
    assert_wallet_err(f.by(&["a"], a.clone(), rem.clone()), WalletError::NotEnoughApprovals);
    assert_ok(f.by(&["a", "b"], a, rem));
    let pay_ix = ix(
        accounts::AgentTransfer {
            agent: agent.pubkey(),
            wallet,
            policy,
            mint: f.mint,
            source: f.source,
            destination: f.merchant_ata,
            reference: Pubkey::new_unique(),
            token_program: spl_token_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::AgentTransfer { amount: 10, recipient: f.merchant },
    );
    assert_ok(f.env.send(&[pay_ix], &[&agent]));
}

#[test]
fn full_legacy_wallet_migrated() {
    // Four passkeys fill a legacy account to its last byte.
    let mut f = one_device();
    let keys: Vec<TestPasskey> = (0..3).map(|i| TestPasskey::new(&format!("k{i}"))).collect();
    for k in &keys {
        assert_ok(f.by(&["a"], WalletAction::AddPasskey { passkey: k.record() }, vec![]));
    }
    let wallet = f.wallet;
    f.env.make_legacy(&wallet, 0);
    let a = WalletAction::SetPolicy { threshold: 3, sol_daily_allowance: ALLOW_SOL, allowances: vec![] };
    assert_ok(f.env.exec(&keys[2], &wallet, a, vec![]));
    let after: niara_wallet::Wallet = f.env.fetch(&wallet);
    assert_eq!(after.passkeys.len(), 4);
    assert_eq!(after.approval_threshold, 3);
    let (a, rem) = f.pay_sol(OVER_SOL);
    let pa = clone_pk(&f.a);
    assert_wallet_err(f.env.exec_by(&[&pa, &keys[0]], &wallet, a.clone(), rem.clone()), WalletError::NotEnoughApprovals);
    assert_ok(f.env.exec_by(&[&pa, &keys[0], &keys[1]], &wallet, a, rem));
}

#[test]
fn failed_action_leaves_legacy_wallet_unchanged() {
    let mut f = one_device();
    let wallet = f.wallet;
    f.env.make_legacy(&wallet, 0);
    let (a, rem) = f.pay_sol(1_000 * SOL);
    assert_wallet_err(f.by(&["a"], a, rem), WalletError::InsufficientFunds);
    assert_eq!(f.env.svm.get_account(&wallet).unwrap().data.len(), LEGACY_WALLET_SPACE);
}

#[test]
fn not_a_wallet_rejected() {
    // An account of another type at the wallet slot.
    let mut f = one_device();
    let alias = alias_pda("not-a-wallet");
    assert_ok(f.by(&["a"], WalletAction::RegisterAlias { handle: "not-a-wallet".into() }, vec![w(alias)]));
    let (a, rem) = f.pay_sol(1);
    let opts = Opts { nonce: Some(0), ..Opts::default() };
    let s = f.env.sign_execute_by(&[(&f.a, &opts)], &alias, &a, rem);
    assert_failed_at(f.env.relay(&[s.precompile, s.execute]), 1);
}
