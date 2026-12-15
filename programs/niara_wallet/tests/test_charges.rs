//! On-chain charges (spec §15.6): create, pay, revoke, sessions, agents.
mod common;

use anchor_lang::{
    prelude::Pubkey,
    solana_program::{instruction::Instruction, system_program},
    AnchorDeserialize, Discriminator,
};
use common::*;
use litesvm::types::TransactionResult;
use niara_wallet::{
    accounts, charge::{charge_pda, session_pda}, error::WalletError,
    events::{ChargeCreated, ChargePaid, ChargeRevoked}, instruction, AgentLimits, Charge, ChargeSession,
    DailyAllowance, MintLimit, WalletAction,
};
use sha2::{Digest, Sha256};
use solana_keypair::Keypair;
use solana_signer::Signer;

const AMOUNT: u64 = 2_500_000; // 2.5 at 6 decimals
const AGENT_MAX: u64 = 3_000_000;
const AGENT_CAP: u64 = 5_000_000;
const INSTRUCTIONS_SYSVAR: Pubkey = anchor_lang::pubkey!("Sysvar1nstructions1111111111111111111111111");
const LABEL: [u8; 32] = [7u8; 32];

struct Fixture {
    env: Env,
    /// The charging wallet (recipient).
    pk: TestPasskey,
    wallet: Pubkey,
    wallet_ata: Pubkey,
    mint: Pubkey,
    /// An ordinary payer (Phantom-like) and its token account.
    payer: Keypair,
    payer_ata: Pubkey,
    /// An agent of the charging wallet (creates charges).
    agent: Keypair,
}

fn fixture() -> Fixture {
    let mut env = Env::new();
    let pk = TestPasskey::new("merchant");
    let wallet = env.create_wallet(&pk);
    let mint = env.create_mint(&spl_token_id(), 6);
    let wallet_ata = env.create_token_account(&spl_token_id(), &mint, &wallet, 0);
    let payer = Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    let payer_ata = env.create_token_account(&spl_token_id(), &mint, &payer.pubkey(), 100_000_000);
    let agent = Keypair::new();
    env.svm.airdrop(&agent.pubkey(), 1_000_000_000).unwrap();
    let mut f = Fixture { env, pk, wallet, wallet_ata, mint, payer, payer_ata, agent };
    let limits = AgentLimits {
        mints: vec![MintLimit { mint, max_per_payment: AGENT_MAX, daily_cap: AGENT_CAP }],
        recipients: vec![],
        expires_at: f.env.now() + 3 * DAY,
    };
    let policy = agent_pda(&f.wallet, &f.agent.pubkey());
    let (pk, wallet) = (TestPasskey::new("merchant"), f.wallet);
    assert_ok(f.env.exec(&pk, &wallet, WalletAction::AddAgent { agent: f.agent.pubkey(), limits }, vec![w(policy)]));
    f
}

fn session_payload(wallet: &Pubkey, session_key: &[u8; 33], nonce: u64, op: u8, body: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"niara-wallet:charge-session:v1");
    h.update((CHAIN_TAG.len() as u32).to_le_bytes());
    h.update(CHAIN_TAG.as_bytes());
    h.update(program_id().as_ref());
    h.update(wallet.as_ref());
    h.update(session_key);
    h.update(nonce.to_le_bytes());
    h.update([op]);
    h.update(body);
    h.finalize().into()
}

fn create_body(reference: &Pubkey, mint: &Pubkey, amount: u64, label: &[u8; 32]) -> Vec<u8> {
    let mut b = reference.to_bytes().to_vec();
    b.extend_from_slice(mint.as_ref());
    b.extend_from_slice(&amount.to_le_bytes());
    b.extend_from_slice(label);
    b
}

/// The event carried by an emit_cpi! self-invocation.
fn cpi_event<E: AnchorDeserialize + Discriminator>(meta: &litesvm::types::TransactionMetadata) -> Option<E> {
    let tag = anchor_lang::event::EVENT_IX_TAG_LE;
    meta.inner_instructions
        .iter()
        .flatten()
        .map(|i| &i.instruction.data)
        .find(|d| d.starts_with(tag) && d[8..].starts_with(E::DISCRIMINATOR))
        .map(|d| E::try_from_slice(&d[16..]).unwrap())
}

/// The event logged with emit! ("Program data: <base64>").
fn log_event<E: AnchorDeserialize + Discriminator>(meta: &litesvm::types::TransactionMetadata) -> Option<E> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    meta.logs.iter().filter_map(|l| l.strip_prefix("Program data: ")).find_map(|b| {
        let d = STANDARD.decode(b).ok()?;
        d.starts_with(E::DISCRIMINATOR).then(|| E::try_from_slice(&d[8..]).unwrap())
    })
}

impl Fixture {
    fn charge(&self, reference: &Pubkey) -> Pubkey {
        charge_pda(&self.wallet, reference).0
    }

    fn exists(&self, key: &Pubkey) -> bool {
        self.env.svm.get_account(key).is_some_and(|a| a.lamports > 0 && !a.data.is_empty())
    }

    fn balance(&self, ata: &Pubkey) -> u64 {
        self.env.token(ata).amount
    }

    // ------------------------------------------------------------ owner path

    fn owner_exec(&mut self, action: WalletAction, remaining: Vec<anchor_lang::solana_program::instruction::AccountMeta>) -> TransactionResult {
        let (pk, wallet) = (TestPasskey::new("merchant"), self.wallet);
        self.env.exec(&pk, &wallet, action, remaining)
    }

    /// The owner opens a charge (relayer pays the rent). Returns the reference.
    fn owner_create(&mut self, amount: u64) -> Pubkey {
        let reference = Pubkey::new_unique();
        let res = self.owner_create_ref(reference, amount);
        assert_ok(res);
        reference
    }

    fn owner_create_ref(&mut self, reference: Pubkey, amount: u64) -> TransactionResult {
        let charge = self.charge(&reference);
        let mint = self.mint;
        self.owner_exec(
            WalletAction::CreateCharge { reference, mint, amount, label_hash: LABEL },
            vec![w(charge), r(mint), r(reference)],
        )
    }

    fn owner_revoke(&mut self, reference: Pubkey, rent_payer: Pubkey) -> TransactionResult {
        let charge = self.charge(&reference);
        self.owner_exec(WalletAction::RevokeCharge { reference }, vec![w(charge), w(rent_payer), r(reference)])
    }

    // ------------------------------------------------------------ direct pay

    #[allow(clippy::too_many_arguments)]
    fn pay_ix(&self, reference: Pubkey, rent_payer: Pubkey, mint: Pubkey, source: Pubkey, dest: Pubkey, amount: u64, payer: Pubkey) -> Instruction {
        ix(
            accounts::PayCharge {
                payer,
                charge: self.charge(&reference),
                rent_payer,
                mint,
                source,
                destination: dest,
                reference,
                token_program: spl_token_id(),
                event_authority: event_authority(),
                program: program_id(),
            },
            instruction::PayCharge { amount },
        )
    }

    /// The Phantom-like payer pays exactly, to the wallet's token account.
    fn pay(&mut self, reference: Pubkey, rent_payer: Pubkey) -> TransactionResult {
        let i = self.pay_ix(reference, rent_payer, self.mint, self.payer_ata, self.wallet_ata, AMOUNT, self.payer.pubkey());
        let payer = self.payer.insecure_clone();
        self.env.send(&[i], &[&payer])
    }

    // ------------------------------------------------------------ agent / session create, revoke

    fn create_ix(&self, payer: Pubkey, signer: Pubkey, authority: Pubkey, reference: Pubkey, amount: u64) -> Instruction {
        ix(
            accounts::CreateCharge {
                payer,
                signer,
                config: config_pda(),
                wallet: self.wallet,
                authority,
                charge: self.charge(&reference),
                mint: self.mint,
                reference,
                instructions: INSTRUCTIONS_SYSVAR,
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: program_id(),
            },
            instruction::CreateCharge { amount, label_hash: LABEL },
        )
    }

    fn revoke_ix(&self, signer: Pubkey, authority: Pubkey, reference: Pubkey, rent_payer: Pubkey) -> Instruction {
        ix(
            accounts::RevokeCharge {
                signer,
                config: config_pda(),
                wallet: self.wallet,
                authority,
                charge: self.charge(&reference),
                rent_payer,
                reference,
                instructions: INSTRUCTIONS_SYSVAR,
                event_authority: event_authority(),
                program: program_id(),
            },
            instruction::RevokeCharge {},
        )
    }

    fn agent_create(&mut self, reference: Pubkey, amount: u64) -> TransactionResult {
        let a = self.agent.insecure_clone();
        self.agent_create_by(&a, reference, amount)
    }

    fn agent_create_by(&mut self, agent: &Keypair, reference: Pubkey, amount: u64) -> TransactionResult {
        let policy = agent_pda(&self.wallet, &agent.pubkey());
        let i = self.create_ix(agent.pubkey(), agent.pubkey(), policy, reference, amount);
        self.env.send(&[i], &[agent])
    }

    fn agent_revoke(&mut self, agent: &Keypair, reference: Pubkey, rent_payer: Pubkey) -> TransactionResult {
        let policy = agent_pda(&self.wallet, &agent.pubkey());
        let i = self.revoke_ix(agent.pubkey(), policy, reference, rent_payer);
        self.env.send(&[i], &[agent])
    }

    /// The owner opens a session for `key`, valid `secs`. Returns its PDA.
    fn open_session(&mut self, key: &TestPasskey, secs: i64) -> Pubkey {
        let res = self.open_session_res(key, secs);
        assert_ok(res);
        session_pda(&self.wallet, &key.pubkey).0
    }

    fn open_session_res(&mut self, key: &TestPasskey, secs: i64) -> TransactionResult {
        let session = session_pda(&self.wallet, &key.pubkey).0;
        let expires_at = self.env.now() + secs;
        self.owner_exec(WalletAction::OpenChargeSession { session_key: key.pubkey, expires_at }, vec![w(session)])
    }

    fn session_nonce(&self, key: &TestPasskey) -> u64 {
        self.env.fetch::<ChargeSession>(&session_pda(&self.wallet, &key.pubkey).0).nonce
    }

    /// [precompile (session key over the create payload), create_charge]; the relayer pays.
    fn session_create_ixs(&self, key: &TestPasskey, nonce: u64, reference: Pubkey, amount: u64) -> Vec<Instruction> {
        let payload = session_payload(&self.wallet, &key.pubkey, nonce, 1, &create_body(&reference, &self.mint, amount, &LABEL));
        let sig = key.sign(&payload, false);
        let session = session_pda(&self.wallet, &key.pubkey).0;
        let relayer = self.env.relayer.pubkey();
        vec![secp256r1_ix(&key.pubkey, &sig, &payload), self.create_ix(relayer, relayer, session, reference, amount)]
    }

    fn session_create(&mut self, key: &TestPasskey, reference: Pubkey, amount: u64) -> TransactionResult {
        let nonce = self.session_nonce(key);
        let ixs = self.session_create_ixs(key, nonce, reference, amount);
        self.env.relay(&ixs)
    }

    fn session_revoke_ixs(&self, key: &TestPasskey, nonce: u64, reference: Pubkey, rent_payer: Pubkey) -> Vec<Instruction> {
        let payload = session_payload(&self.wallet, &key.pubkey, nonce, 2, reference.as_ref());
        let sig = key.sign(&payload, false);
        let session = session_pda(&self.wallet, &key.pubkey).0;
        vec![secp256r1_ix(&key.pubkey, &sig, &payload), self.revoke_ix(self.env.relayer.pubkey(), session, reference, rent_payer)]
    }

    fn session_revoke(&mut self, key: &TestPasskey, reference: Pubkey, rent_payer: Pubkey) -> TransactionResult {
        let nonce = self.session_nonce(key);
        let ixs = self.session_revoke_ixs(key, nonce, reference, rent_payer);
        self.env.relay(&ixs)
    }
}

// ================================================================== pay

#[test]
fn pay_once_ok_closes_and_refunds_rent() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let reference = f.owner_create(AMOUNT);
    let charge_key = f.charge(&reference);
    let c: Charge = f.env.fetch(&charge_key);
    assert_eq!((c.wallet, c.mint, c.amount, c.reference, c.label_hash), (f.wallet, f.mint, AMOUNT, reference, LABEL));
    assert_eq!((c.creator_kind, c.creator, c.rent_payer, c.version), (0, f.wallet, relayer, 1));
    assert_eq!(c.created_at, f.env.now());
    let rent = f.env.lamports(&charge_key);
    let relayer_before = f.env.lamports(&relayer);

    let meta = f.pay(reference, relayer).expect("pay");
    assert_eq!(f.balance(&f.wallet_ata), AMOUNT);
    assert_eq!(f.balance(&f.payer_ata), 100_000_000 - AMOUNT);
    assert!(!f.exists(&charge_key), "charge closed");
    assert_eq!(f.env.lamports(&relayer), relayer_before + rent, "rent back to the rent payer");

    let ev: ChargePaid = cpi_event(&meta).expect("ChargePaid event");
    assert_eq!((ev.charge, ev.wallet, ev.reference, ev.mint, ev.amount), (charge_key, f.wallet, reference, f.mint, AMOUNT));
    assert_eq!((ev.payer, ev.source, ev.destination, ev.path, ev.label_hash), (f.payer.pubkey(), f.payer_ata, f.wallet_ata, 0, LABEL));
    // The reference is in the transaction, read-only, so getSignaturesForAddress finds it.
    assert!(meta.logs.iter().any(|l| l.contains("PayCharge")));
}

#[test]
fn pay_twice_fails() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let reference = f.owner_create(AMOUNT);
    assert_ok(f.pay(reference, relayer));
    assert_wallet_err(f.pay(reference, relayer), WalletError::ChargeNotOpen);
    assert_eq!(f.balance(&f.wallet_ata), AMOUNT, "paid exactly once");
}

#[test]
fn pay_after_owner_revoke_fails_and_rent_is_refunded() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let reference = f.owner_create(AMOUNT);
    let charge_key = f.charge(&reference);
    let rent = f.env.lamports(&charge_key);
    let before = f.env.lamports(&relayer);
    let meta = f.owner_revoke(reference, relayer).expect("revoke");
    assert!(!f.exists(&charge_key));
    // The relayer also pays the revoke's fee: 5000 for its signature and 5000 for the passkey's precompile signature.
    assert_eq!(f.env.lamports(&relayer), before + rent - 10_000);
    let ev: ChargeRevoked = log_event(&meta).expect("ChargeRevoked log");
    assert_eq!((ev.charge, ev.reference, ev.by_kind, ev.by, ev.amount), (charge_key, reference, 0, f.wallet, AMOUNT));

    assert_wallet_err(f.pay(reference, relayer), WalletError::ChargeNotOpen);
    assert_eq!(f.balance(&f.wallet_ata), 0);
    // Revoking twice fails the same way.
    assert_wallet_err(f.owner_revoke(reference, relayer), WalletError::ChargeNotOpen);
}

#[test]
fn wrong_amount_mint_or_recipient_fail() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let reference = f.owner_create(AMOUNT);
    let payer = f.payer.insecure_clone();

    for amount in [AMOUNT - 1, AMOUNT + 1] {
        let i = f.pay_ix(reference, relayer, f.mint, f.payer_ata, f.wallet_ata, amount, payer.pubkey());
        assert_wallet_err(f.env.send(&[i], &[&payer]), WalletError::ChargeMismatch);
    }

    // Wrong mint: a mint the payer holds, to a wallet token account of that mint.
    let other = f.env.create_mint(&spl_token_id(), 6);
    let other_src = f.env.create_token_account(&spl_token_id(), &other, &payer.pubkey(), 100_000_000);
    let other_dst = f.env.create_token_account(&spl_token_id(), &other, &f.wallet, 0);
    let i = f.pay_ix(reference, relayer, other, other_src, other_dst, AMOUNT, payer.pubkey());
    assert_wallet_err(f.env.send(&[i], &[&payer]), WalletError::ChargeMismatch);

    // Wrong recipient: a token account of the right mint owned by someone else.
    let thief = Pubkey::new_unique();
    let thief_ata = f.env.create_token_account(&spl_token_id(), &f.mint, &thief, 0);
    let i = f.pay_ix(reference, relayer, f.mint, f.payer_ata, thief_ata, AMOUNT, payer.pubkey());
    assert_wallet_err(f.env.send(&[i], &[&payer]), WalletError::ChargeMismatch);

    // Wrong rent payer.
    let i = f.pay_ix(reference, payer.pubkey(), f.mint, f.payer_ata, f.wallet_ata, AMOUNT, payer.pubkey());
    assert_wallet_err(f.env.send(&[i], &[&payer]), WalletError::WrongRentPayer);

    // Wrong reference account (another key, or the right one writable).
    let mut i = f.pay_ix(reference, relayer, f.mint, f.payer_ata, f.wallet_ata, AMOUNT, payer.pubkey());
    i.accounts[6].pubkey = Pubkey::new_unique();
    assert_wallet_err(f.env.send(&[i.clone()], &[&payer]), WalletError::InvalidReference);
    i.accounts[6] = w(reference);
    assert_wallet_err(f.env.send(&[i], &[&payer]), WalletError::InvalidReference);

    // Nothing moved; the charge is still open and still payable.
    assert_eq!(f.balance(&f.wallet_ata), 0);
    assert!(f.exists(&f.charge(&reference)));
    assert_ok(f.pay(reference, relayer));
}

#[test]
fn a_charge_of_another_wallet_or_a_fake_account_is_not_payable() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    // A system account at no charge address.
    let reference = Pubkey::new_unique();
    assert_wallet_err(f.pay(reference, relayer), WalletError::ChargeNotOpen);
    // Create twice with the same reference: refused while open.
    let reference = f.owner_create(AMOUNT);
    assert_wallet_err(f.owner_create_ref(reference, AMOUNT), WalletError::AccountInUse);
    // Zero amount and a non-mint are refused at creation.
    assert_wallet_err(f.owner_create_ref(Pubkey::new_unique(), 0), WalletError::ZeroAmount);
    let reference2 = Pubkey::new_unique();
    let charge = f.charge(&reference2);
    let not_mint = f.payer_ata;
    let res = f.owner_exec(
        WalletAction::CreateCharge { reference: reference2, mint: not_mint, amount: AMOUNT, label_hash: LABEL },
        vec![w(charge), r(not_mint), r(reference2)],
    );
    assert_wallet_err(res, WalletError::MintMismatch);
}

// ================================================================== agents

#[test]
fn agent_creates_and_revokes_its_own_charge_rent_back_to_agent() {
    let mut f = fixture();
    let agent = f.agent.insecure_clone();
    let reference = Pubkey::new_unique();
    let meta = f.agent_create(reference, AMOUNT).expect("agent create");
    let ev: ChargeCreated = cpi_event(&meta).expect("ChargeCreated");
    assert_eq!((ev.creator_kind, ev.creator), (1, agent.pubkey()));
    let charge_key = f.charge(&reference);
    let c: Charge = f.env.fetch(&charge_key);
    assert_eq!((c.creator_kind, c.creator, c.rent_payer), (1, agent.pubkey(), agent.pubkey()));

    // Another agent of the same wallet cannot revoke it.
    let other = Keypair::new();
    f.env.svm.airdrop(&other.pubkey(), 1_000_000_000).unwrap();
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: 1, daily_cap: 1 }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    let other_policy = agent_pda(&f.wallet, &other.pubkey());
    assert_ok(f.owner_exec(WalletAction::AddAgent { agent: other.pubkey(), limits }, vec![w(other_policy)]));
    assert_wallet_err(f.agent_revoke(&other, reference, agent.pubkey()), WalletError::NotChargeCreator);
    // Signing with another key than the policy's agent.
    let i = f.revoke_ix(other.pubkey(), agent_pda(&f.wallet, &agent.pubkey()), reference, agent.pubkey());
    assert_wallet_err(f.env.send(&[i], &[&other]), WalletError::InvalidAgent);

    let rent = f.env.lamports(&charge_key);
    let before = f.env.lamports(&agent.pubkey());
    let meta = f.agent_revoke(&agent, reference, agent.pubkey()).expect("agent revoke");
    assert_eq!(f.env.lamports(&agent.pubkey()), before + rent - 5000);
    let ev: ChargeRevoked = cpi_event(&meta).expect("ChargeRevoked");
    assert_eq!((ev.by_kind, ev.by), (1, agent.pubkey()));
    assert_wallet_err(f.pay(reference, agent.pubkey()), WalletError::ChargeNotOpen);
}

#[test]
fn revoked_or_expired_agent_cannot_create_or_revoke() {
    let mut f = fixture();
    let agent = f.agent.insecure_clone();
    let reference = Pubkey::new_unique();
    assert_ok(f.agent_create(reference, AMOUNT));
    let policy = agent_pda(&f.wallet, &agent.pubkey());
    assert_ok(f.owner_exec(WalletAction::RevokeAgent { agent: agent.pubkey() }, vec![w(policy)]));
    assert_wallet_err(f.agent_create(Pubkey::new_unique(), AMOUNT), WalletError::AgentRevoked);
    assert_wallet_err(f.agent_revoke(&agent, reference, agent.pubkey()), WalletError::AgentRevoked);
    // The owner can still revoke it (rent back to the agent that paid it).
    assert_ok(f.owner_revoke(reference, agent.pubkey()));

    let mut f = fixture();
    let agent = f.agent.insecure_clone();
    let reference = Pubkey::new_unique();
    assert_ok(f.agent_create(reference, AMOUNT));
    f.env.warp(3 * DAY + 1);
    assert_wallet_err(f.agent_create(Pubkey::new_unique(), AMOUNT), WalletError::AgentExpired);
    assert_wallet_err(f.agent_revoke(&agent, reference, agent.pubkey()), WalletError::AgentExpired);
    // An agent key with no policy at all.
    let stranger = Keypair::new();
    f.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    assert_wallet_err(f.agent_create_by(&stranger, Pubkey::new_unique(), AMOUNT), WalletError::InvalidChargeAuthority);
}

#[test]
fn agent_of_another_wallet_cannot_create() {
    let mut f = fixture();
    let other_pk = TestPasskey::new("other");
    let other_wallet = f.env.create_wallet(&other_pk);
    let agent = Keypair::new();
    f.env.svm.airdrop(&agent.pubkey(), 1_000_000_000).unwrap();
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: 1, daily_cap: 1 }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    let policy = agent_pda(&other_wallet, &agent.pubkey());
    assert_ok(f.env.exec(&other_pk, &other_wallet, WalletAction::AddAgent { agent: agent.pubkey(), limits }, vec![w(policy)]));
    // Its policy passed as the authority of a charge to f.wallet.
    let i = f.create_ix(agent.pubkey(), agent.pubkey(), policy, Pubkey::new_unique(), AMOUNT);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::InvalidChargeAuthority);
}

// ================================================================== sessions

#[test]
fn session_creates_and_revokes_without_a_passkey() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let key = TestPasskey::new("session-1");
    let session = f.open_session(&key, 12 * 3600);
    let s: ChargeSession = f.env.fetch(&session);
    assert_eq!((s.wallet, s.session_key, s.passkey, s.nonce, s.rent_payer), (f.wallet, key.pubkey, f.pk.pubkey, 0, relayer));

    let reference = Pubkey::new_unique();
    let meta = f.session_create(&key, reference, AMOUNT).expect("session create");
    let ev: ChargeCreated = cpi_event(&meta).expect("ChargeCreated");
    assert_eq!((ev.creator_kind, ev.creator), (2, session));
    assert_eq!(f.session_nonce(&key), 1);
    let c: Charge = f.env.fetch(&f.charge(&reference));
    assert_eq!((c.creator_kind, c.creator, c.rent_payer, c.amount), (2, session, relayer, AMOUNT));

    let meta = f.session_revoke(&key, reference, relayer).expect("session revoke");
    let ev: ChargeRevoked = cpi_event(&meta).expect("ChargeRevoked");
    assert_eq!((ev.by_kind, ev.by), (2, session));
    assert_eq!(f.session_nonce(&key), 2);
    assert_wallet_err(f.pay(reference, relayer), WalletError::ChargeNotOpen);

    // A session may revoke a charge the owner or an agent created.
    let r2 = f.owner_create(AMOUNT);
    assert_ok(f.session_revoke(&key, r2, relayer));
    let r3 = Pubkey::new_unique();
    assert_ok(f.agent_create(r3, AMOUNT));
    let agent = f.agent.pubkey();
    assert_ok(f.session_revoke(&key, r3, agent));
}

#[test]
fn session_signature_is_single_use_and_bound_to_its_fields() {
    let mut f = fixture();
    let key = TestPasskey::new("session-2");
    f.open_session(&key, 3600);
    let reference = Pubkey::new_unique();
    let ixs = f.session_create_ixs(&key, 0, reference, AMOUNT);
    assert_ok(f.env.relay(&ixs));
    // Replay after the charge is paid: the nonce moved on.
    let relayer = f.env.relayer.pubkey();
    assert_ok(f.pay(reference, relayer));
    assert_wallet_err(f.env.relay(&ixs), WalletError::SessionSignatureMismatch);

    // Signed for another amount than the instruction carries.
    let mut ixs = f.session_create_ixs(&key, 1, Pubkey::new_unique(), AMOUNT);
    ixs[1] = f.create_ix(relayer, relayer, session_pda(&f.wallet, &key.pubkey).0, Pubkey::new_unique(), AMOUNT + 1);
    assert_wallet_err(f.env.relay(&ixs), WalletError::SessionSignatureMismatch);
    // Signed by another P-256 key.
    let stranger = TestPasskey::new("not-the-session");
    let reference = Pubkey::new_unique();
    let payload = session_payload(&f.wallet, &key.pubkey, 1, 1, &create_body(&reference, &f.mint, AMOUNT, &LABEL));
    let sig = stranger.sign(&payload, false);
    let session = session_pda(&f.wallet, &key.pubkey).0;
    let ixs = vec![secp256r1_ix(&stranger.pubkey, &sig, &payload), f.create_ix(relayer, relayer, session, reference, AMOUNT)];
    assert_wallet_err(f.env.relay(&ixs), WalletError::SessionSignatureMismatch);
    // No precompile at all.
    let i = f.create_ix(relayer, relayer, session, Pubkey::new_unique(), AMOUNT);
    assert_wallet_err(f.env.relay(&[i]), WalletError::SessionSignatureMismatch);
    // In session mode the signer must be the payer.
    let other = Keypair::new();
    f.env.svm.airdrop(&other.pubkey(), 1_000_000_000).unwrap();
    let reference = Pubkey::new_unique();
    let mut ixs = f.session_create_ixs(&key, 1, reference, AMOUNT);
    ixs[1] = f.create_ix(relayer, other.pubkey(), session, reference, AMOUNT);
    let relayer_kp = f.env.relayer.insecure_clone();
    assert_wallet_err(f.env.send(&ixs, &[&relayer_kp, &other]), WalletError::InvalidChargeAuthority);
    // The valid one still works at nonce 1.
    let ixs = f.session_create_ixs(&key, 1, Pubkey::new_unique(), AMOUNT);
    assert_ok(f.env.relay(&ixs));
}

#[test]
fn expired_session_cannot_create_or_revoke_and_can_be_closed() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let key = TestPasskey::new("session-3");
    let session = f.open_session(&key, 3600);
    let reference = Pubkey::new_unique();
    assert_ok(f.session_create(&key, reference, AMOUNT));

    let close = |f: &Fixture, rent_payer: Pubkey| {
        ix(
            accounts::CloseChargeSession { session, wallet: f.wallet, rent_payer },
            instruction::CloseChargeSession {},
        )
    };
    let i = close(&f, relayer);
    assert_wallet_err(f.env.relay(&[i]), WalletError::SessionStillValid);

    f.env.warp(3601);
    assert_wallet_err(f.session_create(&key, Pubkey::new_unique(), AMOUNT), WalletError::SessionExpired);
    assert_wallet_err(f.session_revoke(&key, reference, relayer), WalletError::SessionExpired);

    // Anyone closes it now; the rent goes back to its payer only.
    let anyone = Keypair::new();
    f.env.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    let i = close(&f, anyone.pubkey());
    assert_wallet_err(f.env.send(&[i], &[&anyone]), WalletError::WrongRentPayer);
    let rent = f.env.lamports(&session);
    let before = f.env.lamports(&relayer);
    let i = close(&f, relayer);
    assert_ok(f.env.send(&[i], &[&anyone]));
    assert!(!f.exists(&session));
    assert_eq!(f.env.lamports(&relayer), before + rent);
    // The charge it created is still open and payable.
    assert_ok(f.pay(reference, relayer));
}

#[test]
fn session_dies_with_the_device_that_opened_it() {
    let mut f = fixture();
    let relayer = f.env.relayer.pubkey();
    let second = TestPasskey::new("merchant-laptop");
    assert_ok(f.owner_exec(WalletAction::AddPasskey { passkey: second.record() }, vec![]));
    // The session is opened by the second device.
    let key = TestPasskey::new("session-4");
    let session = session_pda(&f.wallet, &key.pubkey).0;
    let expires_at = f.env.now() + 3600;
    let wallet = f.wallet;
    assert_ok(f.env.exec(&second, &wallet, WalletAction::OpenChargeSession { session_key: key.pubkey, expires_at }, vec![w(session)]));
    assert_eq!(f.env.fetch::<ChargeSession>(&session).passkey, second.pubkey);
    let reference = Pubkey::new_unique();
    assert_ok(f.session_create(&key, reference, AMOUNT));

    // The first device removes the second.
    assert_ok(f.owner_exec(WalletAction::RemovePasskey { pubkey: second.pubkey }, vec![]));
    assert_wallet_err(f.session_create(&key, Pubkey::new_unique(), AMOUNT), WalletError::SessionDeviceRemoved);
    assert_wallet_err(f.session_revoke(&key, reference, relayer), WalletError::SessionDeviceRemoved);
    // Closable at once, before its expiry.
    let i = ix(accounts::CloseChargeSession { session, wallet: f.wallet, rent_payer: relayer }, instruction::CloseChargeSession {});
    assert_ok(f.env.relay(&[i]));
}

#[test]
fn open_session_rules() {
    let mut f = fixture();
    let key = TestPasskey::new("session-5");
    assert_wallet_err(f.open_session_res(&key, 12 * 3600 + 1), WalletError::InvalidSessionExpiry);
    assert_wallet_err(f.open_session_res(&key, 0), WalletError::InvalidSessionExpiry);
    let mut bad = TestPasskey::new("session-6");
    bad.pubkey[0] = 0x04;
    assert_wallet_err(f.open_session_res(&bad, 3600), WalletError::InvalidSessionKey);
    f.open_session(&key, 12 * 3600);
    assert_wallet_err(f.open_session_res(&key, 3600), WalletError::AccountInUse);
    // A session of another wallet is not an authority for this one.
    let other_pk = TestPasskey::new("other-merchant");
    let other_wallet = f.env.create_wallet(&other_pk);
    let other_session = session_pda(&other_wallet, &key.pubkey).0;
    let expires_at = f.env.now() + 3600;
    assert_ok(f.env.exec(&other_pk, &other_wallet, WalletAction::OpenChargeSession { session_key: key.pubkey, expires_at }, vec![w(other_session)]));
    let reference = Pubkey::new_unique();
    let payload = session_payload(&other_wallet, &key.pubkey, 0, 1, &create_body(&reference, &f.mint, AMOUNT, &LABEL));
    let sig = key.sign(&payload, false);
    let relayer = f.env.relayer.pubkey();
    let ixs = vec![secp256r1_ix(&key.pubkey, &sig, &payload), f.create_ix(relayer, relayer, other_session, reference, AMOUNT)];
    assert_wallet_err(f.env.relay(&ixs), WalletError::InvalidChargeAuthority);
}

#[test]
fn session_key_can_never_move_funds() {
    let mut f = fixture();
    let key = TestPasskey::new("session-7");
    let session = f.open_session(&key, 3600);
    // Fund the charging wallet's token account.
    let funded = f.env.create_token_account(&spl_token_id(), &f.mint, &f.wallet, 50_000_000);
    let thief = Pubkey::new_unique();
    let thief_ata = f.env.create_token_account(&spl_token_id(), &f.mint, &thief, 0);
    let relayer = f.env.relayer.pubkey();

    // 1. execute signed by the session key (as if it were a passkey): refused.
    let action = WalletAction::TransferToken { mint: f.mint, recipient: thief, amount: 1, decimals: 6, reference: None };
    let s = f.env.sign_execute(&key, &f.wallet, &action, vec![w(funded), r(f.mint), w(thief_ata), r(spl_token_id())], &Opts::default());
    assert_wallet_err(f.env.relay(&[s.precompile, s.execute]), WalletError::UnknownPasskey);

    // 2. The session account as an agent policy: agent_transfer and agent_pay_charge refuse it.
    let i = ix(
        accounts::AgentTransfer {
            agent: relayer,
            wallet: f.wallet,
            policy: session,
            mint: f.mint,
            source: funded,
            destination: thief_ata,
            reference: Pubkey::new_unique(),
            token_program: spl_token_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::AgentTransfer { amount: 1, recipient: thief },
    );
    assert_failed_at(f.env.relay(&[i]), 0);
    let reference = f.owner_create(AMOUNT);
    let i = ix(
        accounts::AgentPayCharge {
            agent: relayer,
            wallet: f.wallet,
            policy: session,
            charge: f.charge(&reference),
            rent_payer: relayer,
            mint: f.mint,
            source: funded,
            destination: thief_ata,
            reference,
            token_program: spl_token_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::AgentPayCharge { amount: AMOUNT },
    );
    assert_failed_at(f.env.relay(&[i]), 0);

    // 3. The only things it can do are create and revoke; the wallet's tokens never moved.
    assert_eq!(f.balance(&funded), 50_000_000);
    assert_eq!(f.balance(&thief_ata), 0);
}

// ================================================================== a Niara wallet pays

struct PayerWallet {
    pk: TestPasskey,
    wallet: Pubkey,
    ata: Pubkey,
    agent: Keypair,
}

/// A second Niara wallet with tokens, a 2-of-2 policy with a daily allowance of
/// `allowance`, and an agent limited to AGENT_MAX per payment and AGENT_CAP a day.
fn payer_wallet(f: &mut Fixture, allowance: u64) -> PayerWallet {
    let pk = TestPasskey::new("customer");
    let wallet = f.env.create_wallet(&pk);
    let ata = f.env.create_token_account(&spl_token_id(), &f.mint, &wallet, 100_000_000);
    let laptop = TestPasskey::new("customer-laptop");
    assert_ok(f.env.exec(&pk, &wallet, WalletAction::AddPasskey { passkey: laptop.record() }, vec![]));
    let policy = WalletAction::SetPolicy { threshold: 2, sol_daily_allowance: 0, allowances: vec![DailyAllowance { mint: f.mint, amount: allowance }] };
    assert_ok(f.env.exec_by(&[&pk, &laptop], &wallet, policy, vec![]));
    let agent = Keypair::new();
    f.env.svm.airdrop(&agent.pubkey(), 1_000_000_000).unwrap();
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: AGENT_MAX, daily_cap: AGENT_CAP }],
        recipients: vec![],
        expires_at: f.env.now() + DAY,
    };
    let agent_policy = agent_pda(&wallet, &agent.pubkey());
    assert_ok(f.env.exec_by(&[&pk, &laptop], &wallet, WalletAction::AddAgent { agent: agent.pubkey(), limits }, vec![w(agent_policy)]));
    PayerWallet { pk, wallet, ata, agent }
}

fn pay_action(f: &Fixture, reference: Pubkey, amount: u64) -> WalletAction {
    WalletAction::PayCharge { recipient: f.wallet, reference, mint: f.mint, amount }
}

fn pay_accounts(f: &Fixture, p: &PayerWallet, reference: Pubkey) -> Vec<anchor_lang::solana_program::instruction::AccountMeta> {
    let relayer = f.env.relayer.pubkey();
    vec![w(f.charge(&reference)), w(relayer), w(p.ata), r(f.mint), w(f.wallet_ata), r(spl_token_id()), r(reference)]
}

#[test]
fn niara_wallet_pays_through_execute_within_its_allowance() {
    let mut f = fixture();
    let p = payer_wallet(&mut f, 3 * AMOUNT);
    let reference = f.owner_create(AMOUNT);
    let action = pay_action(&f, reference, AMOUNT);
    let meta = f.env.exec(&p.pk, &p.wallet, action, pay_accounts(&f, &p, reference)).expect("pay via execute");
    assert_eq!(f.balance(&f.wallet_ata), AMOUNT);
    assert_eq!(f.balance(&p.ata), 100_000_000 - AMOUNT);
    assert!(!f.exists(&f.charge(&reference)));
    assert_eq!(f.env.wallet(&p.wallet).allowances[0].window.spent(f.env.now()), AMOUNT, "counts against the daily allowance");
    let ev: ChargePaid = log_event(&meta).expect("ChargePaid log");
    assert_eq!((ev.payer, ev.path, ev.amount, ev.reference), (p.wallet, 1, AMOUNT, reference));

    // Paying it again through execute: closed.
    let action = pay_action(&f, reference, AMOUNT);
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action, pay_accounts(&f, &p, reference)), WalletError::ChargeNotOpen);
}

#[test]
fn niara_wallet_above_its_allowance_needs_the_threshold() {
    let mut f = fixture();
    let p = payer_wallet(&mut f, 1_000_000);
    let reference = f.owner_create(AMOUNT);
    let action = pay_action(&f, reference, AMOUNT);
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action.clone(), pay_accounts(&f, &p, reference)), WalletError::NotEnoughApprovals);
    assert!(f.exists(&f.charge(&reference)));
    // With both devices it goes through, and does not count against the allowance.
    let laptop = TestPasskey::new("customer-laptop");
    assert_ok(f.env.exec_by(&[&p.pk, &laptop], &p.wallet, action, pay_accounts(&f, &p, reference)));
    assert_eq!(f.balance(&f.wallet_ata), AMOUNT);
    assert_eq!(f.env.wallet(&p.wallet).allowances[0].window.spent(f.env.now()), 0);
}

#[test]
fn niara_wallet_execute_must_match_the_charge() {
    let mut f = fixture();
    let p = payer_wallet(&mut f, 50_000_000);
    let reference = f.owner_create(AMOUNT);
    // Wrong amount in the signed action.
    let action = pay_action(&f, reference, AMOUNT - 1);
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action, pay_accounts(&f, &p, reference)), WalletError::ChargeMismatch);
    // Wrong recipient in the signed action (the charge address is then another one).
    let action = WalletAction::PayCharge { recipient: p.wallet, reference, mint: f.mint, amount: AMOUNT };
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action, pay_accounts(&f, &p, reference)), WalletError::SelfTransfer);
    let action = WalletAction::PayCharge { recipient: Pubkey::new_unique(), reference, mint: f.mint, amount: AMOUNT };
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action, pay_accounts(&f, &p, reference)), WalletError::InvalidActionAccount);
    // Destination of the right mint but owned by someone else.
    let thief_ata = f.env.create_token_account(&spl_token_id(), &f.mint, &Pubkey::new_unique(), 0);
    let mut acc = pay_accounts(&f, &p, reference);
    acc[4] = w(thief_ata);
    let action = pay_action(&f, reference, AMOUNT);
    assert_wallet_err(f.env.exec(&p.pk, &p.wallet, action, acc), WalletError::ChargeMismatch);
    assert_eq!(f.balance(&p.ata), 100_000_000);
}

fn agent_pay_ix(f: &Fixture, p: &PayerWallet, reference: Pubkey, amount: u64) -> Instruction {
    ix(
        accounts::AgentPayCharge {
            agent: p.agent.pubkey(),
            wallet: p.wallet,
            policy: agent_pda(&p.wallet, &p.agent.pubkey()),
            charge: f.charge(&reference),
            rent_payer: f.env.relayer.pubkey(),
            mint: f.mint,
            source: p.ata,
            destination: f.wallet_ata,
            reference,
            token_program: spl_token_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::AgentPayCharge { amount },
    )
}

#[test]
fn niara_wallet_pays_through_its_agent_within_limits() {
    let mut f = fixture();
    let p = payer_wallet(&mut f, 1);
    let reference = f.owner_create(AMOUNT);
    let i = agent_pay_ix(&f, &p, reference, AMOUNT);
    let agent = p.agent.insecure_clone();
    let meta = f.env.send(&[i], &[&agent]).expect("agent pays");
    assert_eq!(f.balance(&f.wallet_ata), AMOUNT);
    assert!(!f.exists(&f.charge(&reference)));
    assert_eq!(f.env.policy(&agent_pda(&p.wallet, &agent.pubkey())).mints[0].spent_today, AMOUNT);
    let ev: ChargePaid = cpi_event(&meta).expect("ChargePaid");
    assert_eq!((ev.payer, ev.path), (p.wallet, 2));
    // Twice: closed.
    let i = agent_pay_ix(&f, &p, reference, AMOUNT);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::ChargeNotOpen);
}

#[test]
fn niara_wallet_agent_fails_above_its_limits() {
    let mut f = fixture();
    let p = payer_wallet(&mut f, 1);
    let agent = p.agent.insecure_clone();
    // Above the per-payment maximum.
    let big = f.owner_create(AGENT_MAX + 1);
    let i = agent_pay_ix(&f, &p, big, AGENT_MAX + 1);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::OverPerPaymentMax);
    // Within per payment but above the daily cap on the second one (2.5 + 2.5 + 2.5 > 5).
    let a = f.owner_create(AMOUNT);
    let b = f.owner_create(AMOUNT);
    let c = f.owner_create(AMOUNT);
    assert_ok(f.env.send(&[agent_pay_ix(&f, &p, a, AMOUNT)], &[&agent]));
    assert_ok(f.env.send(&[agent_pay_ix(&f, &p, b, AMOUNT)], &[&agent]));
    assert_wallet_err(f.env.send(&[agent_pay_ix(&f, &p, c, AMOUNT)], &[&agent]), WalletError::OverDailyCap);
    assert!(f.exists(&f.charge(&c)));
    // Wrong amount for the charge.
    let i = agent_pay_ix(&f, &p, c, AMOUNT - 1);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::ChargeMismatch);

    // A recipient allowlist that does not list the charging wallet.
    let laptop = TestPasskey::new("customer-laptop");
    let limits = AgentLimits {
        mints: vec![MintLimit { mint: f.mint, max_per_payment: AGENT_MAX, daily_cap: AGENT_CAP }],
        recipients: vec![Pubkey::new_unique()],
        expires_at: f.env.now() + DAY,
    };
    let policy = agent_pda(&p.wallet, &agent.pubkey());
    assert_ok(f.env.exec_by(&[&p.pk, &laptop], &p.wallet, WalletAction::UpdateAgentLimits { agent: agent.pubkey(), limits }, vec![w(policy)]));
    f.env.warp(DAY / 2);
    let i = agent_pay_ix(&f, &p, c, AMOUNT);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::RecipientNotAllowed);

    // A revoked agent cannot pay.
    assert_ok(f.env.exec(&p.pk, &p.wallet, WalletAction::RevokeAgent { agent: agent.pubkey() }, vec![w(policy)]));
    let i = agent_pay_ix(&f, &p, c, AMOUNT);
    assert_wallet_err(f.env.send(&[i], &[&agent]), WalletError::AgentRevoked);
    assert_eq!(f.balance(&f.wallet_ata), 2 * AMOUNT);
}

#[test]
fn token_2022_charge_is_paid_with_transfer_checked() {
    let mut env = Env::new();
    let pk = TestPasskey::new("merchant");
    let wallet = env.create_wallet(&pk);
    let mint = env.create_mint(&token_2022_id(), 6);
    let wallet_ata = env.create_token_account(&token_2022_id(), &mint, &wallet, 0);
    let payer = Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    let payer_ata = env.create_token_account(&token_2022_id(), &mint, &payer.pubkey(), 10_000_000);
    let reference = Pubkey::new_unique();
    let charge = charge_pda(&wallet, &reference).0;
    assert_ok(env.exec(&pk, &wallet, WalletAction::CreateCharge { reference, mint, amount: AMOUNT, label_hash: LABEL }, vec![w(charge), r(mint), r(reference)]));
    let i = ix(
        accounts::PayCharge {
            payer: payer.pubkey(),
            charge,
            rent_payer: env.relayer.pubkey(),
            mint,
            source: payer_ata,
            destination: wallet_ata,
            reference,
            token_program: token_2022_id(),
            event_authority: event_authority(),
            program: program_id(),
        },
        instruction::PayCharge { amount: AMOUNT },
    );
    assert_ok(env.send(&[i], &[&payer]));
    assert_eq!(env.token(&wallet_ata).amount, AMOUNT);
}

#[test]
fn reference_metas_are_read_only_in_every_builder() {
    // The reference is a read-only, non-signer account of create, pay and revoke,
    // so getSignaturesForAddress(reference) finds each of them.
    let f = fixture();
    let reference = Pubkey::new_unique();
    let relayer = f.env.relayer.pubkey();
    for i in [
        f.create_ix(relayer, relayer, Pubkey::new_unique(), reference, AMOUNT),
        f.revoke_ix(relayer, Pubkey::new_unique(), reference, relayer),
        f.pay_ix(reference, relayer, f.mint, f.payer_ata, f.wallet_ata, AMOUNT, f.payer.pubkey()),
    ] {
        let m = i.accounts.iter().find(|m| m.pubkey == reference).expect("reference listed");
        assert!(!m.is_writable && !m.is_signer);
    }
}
