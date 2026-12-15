//! Shared LiteSVM harness. Requires `scripts/build.sh` first (loads the `.so`).
#![allow(dead_code)]

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program_option::COption,
        program_pack::Pack,
        system_program,
    },
    AccountDeserialize, AnchorSerialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::state::{
    Account as SplAccount, AccountState, Mint as SplMint,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use litesvm::{types::TransactionResult, LiteSVM};
use niara_wallet::{
    accounts, error::WalletError, instruction, AgentPolicy, Alias, ClientDataJson, Config,
    RelyingParty, Wallet, WalletAction, AGENT_SEED, ALIAS_SEED, CONFIG_SEED, LEGACY_WALLET_SPACE,
    WALLET_SEED,
};
use p256::ecdsa::{signature::Signer as _, Signature, SigningKey};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

/// The planned devnet pairs: production and local development.
pub const RP_ID: &str = "niaraglobal.com";
pub const ORIGIN: &str = "https://wallet.niaraglobal.com";
pub const RP_ID_2: &str = "localhost";
pub const ORIGIN_2: &str = "http://localhost:3000";
pub const CHAIN_TAG: &str = "solana:devnet";
/// 2026-11-27 12:00:00 UTC.
pub const START_TS: i64 = 1_795_780_800;
pub const DAY: i64 = 86_400;

pub const SECP256R1_ID: Pubkey =
    anchor_lang::pubkey!("Secp256r1SigVerify1111111111111111111111111");
const BPF_LOADER_UPGRADEABLE: Pubkey =
    anchor_lang::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
const INSTRUCTIONS_SYSVAR: Pubkey =
    anchor_lang::pubkey!("Sysvar1nstructions1111111111111111111111111");

pub fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

pub fn rp(rp_id: &str, origin: &str) -> RelyingParty {
    RelyingParty { rp_id_hash: sha256(rp_id.as_bytes()), origin: origin.into() }
}

pub fn default_rps() -> Vec<RelyingParty> {
    vec![rp(RP_ID, ORIGIN), rp(RP_ID_2, ORIGIN_2)]
}

/// `update_config` signed by `admin`, who also pays any growth of the config.
pub fn update_config_ix(admin: &Keypair, relying_parties: Vec<RelyingParty>, new_admin: Pubkey) -> Instruction {
    ix(
        accounts::UpdateConfig { admin: admin.pubkey(), config: config_pda(), system_program: system_program::ID },
        instruction::UpdateConfig { relying_parties, new_admin },
    )
}

pub fn program_id() -> Pubkey {
    niara_wallet::ID
}

pub fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &program_id()).0
}

pub fn wallet_pda(first_passkey: &[u8; 33]) -> Pubkey {
    Pubkey::find_program_address(&[WALLET_SEED, &sha256(first_passkey)], &program_id()).0
}

pub fn agent_pda(wallet: &Pubkey, agent: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[AGENT_SEED, wallet.as_ref(), agent.as_ref()], &program_id()).0
}

pub fn alias_pda(handle: &str) -> Pubkey {
    Pubkey::find_program_address(
        &[ALIAS_SEED, &sha256(handle.to_ascii_lowercase().as_bytes())],
        &program_id(),
    )
    .0
}

/// The devnet allowlist's settlement authority (Solana Exchange vault authority).
pub const EXCHANGE: Pubkey = anchor_lang::pubkey!("84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U");

pub fn delegation_pda(wallet: &Pubkey, mint: &Pubkey, delegate: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[niara_wallet::DELEGATION_SEED, wallet.as_ref(), mint.as_ref(), delegate.as_ref()],
        &program_id(),
    )
    .0
}

pub fn device_history_pda(wallet: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[niara_wallet::DEVICE_HISTORY_SEED, wallet.as_ref()], &program_id()).0
}

pub fn event_authority() -> Pubkey {
    Pubkey::find_program_address(&[b"__event_authority"], &program_id()).0
}

pub fn program_data_address() -> Pubkey {
    Pubkey::find_program_address(&[program_id().as_ref()], &BPF_LOADER_UPGRADEABLE).0
}

pub fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction::new_with_bytes(program_id(), &data.data(), accounts.to_account_metas(None))
}

/// Custom error code of a WalletError variant (Anchor offset 6000).
pub fn code(e: WalletError) -> u32 {
    e as u32 + 6000
}

pub fn assert_wallet_err(res: TransactionResult, e: WalletError) {
    let expected = code(e);
    match res {
        Ok(_) => panic!("expected {e:?} ({expected}), transaction succeeded"),
        Err(f) => match f.err {
            solana_transaction_error::TransactionError::InstructionError(
                _,
                solana_instruction_error::InstructionError::Custom(c),
            ) if c == expected => {}
            other => panic!(
                "expected {e:?} ({expected}), got {other:?}\nlogs: {:#?}",
                f.meta.logs
            ),
        },
    }
}

/// The transaction failed in instruction `index` (any error).
pub fn assert_failed_at(res: TransactionResult, index: u8) {
    match res {
        Ok(_) => panic!("expected failure at instruction {index}, transaction succeeded"),
        Err(f) => match f.err {
            solana_transaction_error::TransactionError::InstructionError(i, _) if i == index => {}
            other => panic!("expected failure at {index}, got {other:?}\nlogs: {:#?}", f.meta.logs),
        },
    }
}

pub fn assert_ok(res: TransactionResult) {
    if let Err(f) = res {
        panic!("transaction failed: {:?}\nlogs: {:#?}", f.err, f.meta.logs);
    }
}

// ------------------------------------------------------------------ passkeys

pub struct TestPasskey {
    pub sk: SigningKey,
    pub pubkey: [u8; 33],
    pub credential_id_hash: [u8; 32],
}

impl TestPasskey {
    /// Deterministic P-256 key from a label.
    pub fn new(label: &str) -> Self {
        let sk = SigningKey::from_slice(&sha256(label.as_bytes())).unwrap();
        let point = sk.verifying_key().to_encoded_point(true);
        let pubkey: [u8; 33] = point.as_bytes().try_into().unwrap();
        Self {
            sk,
            pubkey,
            credential_id_hash: sha256(format!("cred:{label}").as_bytes()),
        }
    }

    pub fn record(&self) -> niara_wallet::Passkey {
        niara_wallet::Passkey {
            pubkey: self.pubkey,
            credential_id_hash: self.credential_id_hash,
        }
    }

    /// ECDSA-SHA256 over `message`; low-S unless `high_s`.
    pub fn sign(&self, message: &[u8], high_s: bool) -> [u8; 64] {
        let sig: Signature = self.sk.sign(message);
        let sig = sig.normalize_s().unwrap_or(sig);
        let sig = if high_s {
            let (r, s) = sig.split_scalars();
            let s_high = -*s.as_ref();
            Signature::from_scalars(r.to_bytes(), s_high.to_bytes()).unwrap()
        } else {
            sig
        };
        sig.to_bytes().into()
    }
}

/// One signature for the secp256r1 precompile.
#[derive(Clone)]
pub struct PrecompileSig {
    pub pubkey: [u8; 33],
    pub signature: [u8; 64],
    pub message: Vec<u8>,
}

/// secp256r1 precompile instruction with one self-contained signature.
pub fn secp256r1_ix(pubkey: &[u8; 33], signature: &[u8; 64], message: &[u8]) -> Instruction {
    secp256r1_multi_ix(&[PrecompileSig { pubkey: *pubkey, signature: *signature, message: message.to_vec() }])
}

/// secp256r1 precompile instruction with N self-contained signatures:
/// header | N offsets | (pubkey | signature | message) per signature.
pub fn secp256r1_multi_ix(sigs: &[PrecompileSig]) -> Instruction {
    let mut data = vec![sigs.len() as u8, 0u8];
    let mut body = Vec::new();
    let body_start = 2 + 14 * sigs.len();
    for s in sigs {
        let pk_off = (body_start + body.len()) as u16;
        let sig_off = pk_off + 33;
        let msg_off = sig_off + 64;
        for v in [sig_off, u16::MAX, pk_off, u16::MAX, msg_off, s.message.len() as u16, u16::MAX] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        body.extend_from_slice(&s.pubkey);
        body.extend_from_slice(&s.signature);
        body.extend_from_slice(&s.message);
    }
    data.extend_from_slice(&body);
    Instruction::new_with_bytes(SECP256R1_ID, &data, vec![])
}

/// Independent re-implementation of the signed payload (spec, not program code).
pub fn payload_hash(
    chain_tag: &str,
    wallet: &Pubkey,
    action: &WalletAction,
    nonce: u64,
    expires_at: i64,
) -> [u8; 32] {
    let mut action_bytes = Vec::new();
    action.serialize(&mut action_bytes).unwrap();
    let mut h = Sha256::new();
    h.update(b"niara-wallet:execute:v2");
    h.update((chain_tag.len() as u32).to_le_bytes());
    h.update(chain_tag.as_bytes());
    h.update(program_id().as_ref());
    h.update(wallet.as_ref());
    h.update((action_bytes.len() as u32).to_le_bytes());
    h.update(&action_bytes);
    h.update(nonce.to_le_bytes());
    h.update(expires_at.to_le_bytes());
    h.finalize().into()
}

/// Independent re-implementation of the payload of `execute_proposal`.
pub fn origin_payload_hash(
    chain_tag: &str,
    wallet: &Pubkey,
    agent: &Pubkey,
    action: &WalletAction,
    nonce: u64,
    expires_at: i64,
) -> [u8; 32] {
    let mut action_bytes = Vec::new();
    action.serialize(&mut action_bytes).unwrap();
    let mut h = Sha256::new();
    h.update(b"niara-wallet:execute-origin:v1");
    h.update((chain_tag.len() as u32).to_le_bytes());
    h.update(chain_tag.as_bytes());
    h.update(program_id().as_ref());
    h.update(wallet.as_ref());
    h.update(agent.as_ref());
    h.update((action_bytes.len() as u32).to_le_bytes());
    h.update(&action_bytes);
    h.update(nonce.to_le_bytes());
    h.update(expires_at.to_le_bytes());
    h.finalize().into()
}

/// Knobs for building (possibly invalid) assertions.
#[derive(Clone)]
pub struct Opts {
    pub nonce: Option<u64>,
    pub expires_in: i64,
    pub origin: String,
    pub rp_id: String,
    pub flags: u8,
    pub typ: String,
    pub cross_origin: bool,
    pub high_s: bool,
    /// Chain tag put in the signed payload.
    pub chain_tag: String,
    /// Sign this action instead of the one submitted (tampering).
    pub signed_action: Option<WalletAction>,
    /// Sign for this wallet instead of the one submitted.
    pub signed_wallet: Option<Pubkey>,
    /// Use this clientDataJSON verbatim.
    pub client_data_override: Option<String>,
    /// Use this authenticatorData verbatim.
    pub auth_data_override: Option<Vec<u8>>,
    /// Pass clientDataJSON as ClientDataJson::Compact (relying party number
    /// `compact.0`, the bytes after `"crossOrigin":false`) instead of Raw.
    pub compact: Option<u8>,
    /// Sign the challenge of `execute_proposal` naming this agent (None: the
    /// plain `execute` challenge).
    pub origin_agent: Option<Pubkey>,
}

impl Default for Opts {
    fn default() -> Self {
        Self {
            nonce: None,
            expires_in: 300,
            origin: ORIGIN.into(),
            rp_id: RP_ID.into(),
            flags: 0x05, // UP | UV
            typ: "webauthn.get".into(),
            cross_origin: false,
            high_s: false,
            chain_tag: CHAIN_TAG.into(),
            signed_action: None,
            signed_wallet: None,
            client_data_override: None,
            auth_data_override: None,
            compact: None,
            origin_agent: None,
        }
    }
}

pub struct Signed {
    pub precompile: Instruction,
    pub execute: Instruction,
}

// ------------------------------------------------------------------ env

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub relayer: Keypair,
}

impl Env {
    /// Program deployed with `admin` as upgrade authority; config NOT set.
    pub fn deployed() -> Self {
        let mut svm = LiteSVM::new();
        let bytes = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/niara_wallet.so"
        ));
        svm.add_program(program_id(), bytes).unwrap();
        let admin = Keypair::new();
        let relayer = Keypair::new();
        svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();
        svm.airdrop(&relayer.pubkey(), 100_000_000_000).unwrap();
        let mut env = Env { svm, admin, relayer };
        let admin_key = env.admin.pubkey();
        env.set_upgrade_authority(Some(admin_key));
        env.set_time(START_TS);
        env
    }

    /// Deployed + config (CHAIN_TAG, default_rps()).
    pub fn new() -> Self {
        Self::with_chain_tag(CHAIN_TAG)
    }

    /// Deployed + config (`chain_tag`, default_rps()).
    pub fn with_chain_tag(chain_tag: &str) -> Self {
        let mut env = Self::deployed();
        let admin = env.admin.insecure_clone();
        assert_ok(env.init_config(&admin, chain_tag, default_rps()));
        env
    }

    /// LiteSVM deploys with no upgrade authority; patch the ProgramData header.
    /// Layout (bincode): u32 variant | u64 slot | u8 option tag | [u8; 32] authority.
    pub fn set_upgrade_authority(&mut self, authority: Option<Pubkey>) {
        let address = program_data_address();
        let mut account = self.svm.get_account(&address).unwrap();
        match authority {
            Some(key) => {
                account.data[12] = 1;
                account.data[13..45].copy_from_slice(key.as_ref());
            }
            None => {
                account.data[12] = 0;
                account.data[13..45].fill(0);
            }
        }
        self.svm.set_account(address, account).unwrap();
    }

    pub fn init_config(
        &mut self,
        admin: &Keypair,
        chain_tag: &str,
        relying_parties: Vec<RelyingParty>,
    ) -> TransactionResult {
        let i = ix(
            accounts::InitConfig {
                admin: admin.pubkey(),
                config: config_pda(),
                program: program_id(),
                program_data: program_data_address(),
                system_program: system_program::ID,
            },
            instruction::InitConfig { chain_tag: chain_tag.into(), relying_parties },
        );
        self.send(&[i], &[admin])
    }

    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TransactionResult {
        let payer = signers[0].pubkey();
        let blockhash = self.svm.latest_blockhash();
        let msg = Message::new_with_blockhash(ixs, Some(&payer), &blockhash);
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
        let res = self.svm.send_transaction(tx);
        // Fresh blockhash so identical follow-up transactions are not deduplicated.
        self.svm.expire_blockhash();
        res
    }

    /// Sends with the relayer as fee payer and only signer.
    pub fn relay(&mut self, ixs: &[Instruction]) -> TransactionResult {
        let relayer = self.relayer.insecure_clone();
        self.send(ixs, &[&relayer])
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn set_time(&mut self, ts: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = ts;
        self.svm.set_sysvar(&clock);
    }

    pub fn warp(&mut self, secs: i64) {
        let t = self.now() + secs;
        self.set_time(t);
    }

    pub fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map_or(0, |a| a.lamports)
    }

    pub fn fetch<T: AccountDeserialize>(&self, key: &Pubkey) -> T {
        let acc = self.svm.get_account(key).expect("account missing");
        T::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn config(&self) -> Config {
        self.fetch(&config_pda())
    }
    pub fn wallet(&self, key: &Pubkey) -> Wallet {
        self.wallet_any(key)
    }
    pub fn policy(&self, key: &Pubkey) -> AgentPolicy {
        self.fetch(key)
    }
    pub fn alias(&self, key: &Pubkey) -> Alias {
        self.fetch(key)
    }

    pub fn create_wallet_ix(&self, payer: &Pubkey, pk: &TestPasskey) -> Instruction {
        ix(
            accounts::CreateWallet {
                payer: *payer,
                wallet: wallet_pda(&pk.pubkey),
                system_program: system_program::ID,
            },
            instruction::CreateWallet {
                pubkey: pk.pubkey,
                credential_id_hash: pk.credential_id_hash,
            },
        )
    }

    /// Creates the wallet (relayer pays) and funds it with 5 SOL.
    pub fn create_wallet(&mut self, pk: &TestPasskey) -> Pubkey {
        let i = self.create_wallet_ix(&self.relayer.pubkey(), pk);
        assert_ok(self.relay(&[i]));
        let w = wallet_pda(&pk.pubkey);
        self.svm.airdrop(&w, 5_000_000_000).unwrap();
        w
    }

    /// Builds [precompile, execute] for `action`, signed by `pk` per `opts`.
    pub fn sign_execute(
        &self,
        pk: &TestPasskey,
        wallet: &Pubkey,
        action: &WalletAction,
        remaining: Vec<AccountMeta>,
        opts: &Opts,
    ) -> Signed {
        self.sign_execute_by(&[(pk, opts)], wallet, action, remaining)
    }

    /// One assertion by `pk` over (wallet, action, nonce, expires_at), as
    /// shaped by `opts`: the precompile signature and the clientDataJSON
    /// argument.
    pub fn assertion(
        &self,
        pk: &TestPasskey,
        wallet: &Pubkey,
        action: &WalletAction,
        nonce: u64,
        expires_at: i64,
        opts: &Opts,
    ) -> (PrecompileSig, ClientDataJson) {
        let signed_action = opts.signed_action.as_ref().unwrap_or(action);
        let signed_wallet = opts.signed_wallet.as_ref().unwrap_or(wallet);
        let challenge = URL_SAFE_NO_PAD.encode(match &opts.origin_agent {
            None => payload_hash(&opts.chain_tag, signed_wallet, signed_action, nonce, expires_at),
            Some(agent) => origin_payload_hash(&opts.chain_tag, signed_wallet, agent, signed_action, nonce, expires_at),
        });

        let client_data = opts.client_data_override.clone().unwrap_or_else(|| {
            format!(
                r#"{{"type":"{}","challenge":"{}","origin":"{}","crossOrigin":{}}}"#,
                opts.typ, challenge, opts.origin, opts.cross_origin
            )
        });
        let auth = opts.auth_data_override.clone().unwrap_or_else(|| {
            let mut auth = sha256(opts.rp_id.as_bytes()).to_vec();
            auth.push(opts.flags);
            auth.extend_from_slice(&0u32.to_be_bytes());
            auth
        });

        let mut message = auth;
        message.extend_from_slice(&sha256(client_data.as_bytes()));
        let signature = pk.sign(&message, opts.high_s);
        let cdj = match opts.compact {
            None => ClientDataJson::Raw(client_data.into_bytes()),
            Some(origin) => {
                let marker = "\"crossOrigin\":false";
                let at = client_data.find(marker).expect("compact needs crossOrigin:false") + marker.len();
                ClientDataJson::Compact { origin, rest: client_data.as_bytes()[at..].to_vec() }
            }
        };
        (PrecompileSig { pubkey: pk.pubkey, signature, message }, cdj)
    }

    /// [precompile, execute] with one assertion per signer, in order. Nonce
    /// and expiry come from the first signer's opts.
    pub fn sign_execute_by(
        &self,
        signers: &[(&TestPasskey, &Opts)],
        wallet: &Pubkey,
        action: &WalletAction,
        remaining: Vec<AccountMeta>,
    ) -> Signed {
        let first = signers[0].1;
        let nonce = first.nonce.unwrap_or_else(|| self.wallet(wallet).nonce);
        let expires_at = self.now() + first.expires_in;
        let (sigs, client_data): (Vec<_>, Vec<_>) = signers
            .iter()
            .map(|(pk, opts)| self.assertion(pk, wallet, action, nonce, expires_at, opts))
            .unzip();
        let precompile = secp256r1_multi_ix(&sigs);
        let execute = self.execute_ix(wallet, action, nonce, expires_at, client_data, remaining);
        Signed { precompile, execute }
    }

    pub fn execute_ix(
        &self,
        wallet: &Pubkey,
        action: &WalletAction,
        nonce: u64,
        expires_at: i64,
        client_data: Vec<ClientDataJson>,
        remaining: Vec<AccountMeta>,
    ) -> Instruction {
        let mut metas = accounts::Execute {
            payer: self.relayer.pubkey(),
            config: config_pda(),
            wallet: *wallet,
            instructions: INSTRUCTIONS_SYSVAR,
            system_program: system_program::ID,
        }
        .to_account_metas(None);
        // AddPasskey / RemovePasskey always take the wallet's device history: filled in when a
        // test passes no accounts (tests of the account checks pass their own).
        let device_change = matches!(action, WalletAction::AddPasskey { .. } | WalletAction::RemovePasskey { .. });
        if device_change && remaining.is_empty() {
            metas.push(AccountMeta::new(device_history_pda(wallet), false));
        }
        metas.extend(remaining);
        Instruction::new_with_bytes(
            program_id(),
            &instruction::Execute { action: action.clone(), nonce, expires_at, client_data }.data(),
            metas,
        )
    }

    /// [precompile, execute_proposal] for `action` proposed by `agent`, one
    /// assertion per signer as shaped by its opts (set `origin_agent` to sign
    /// the origin challenge).
    pub fn sign_proposal_by(
        &self,
        signers: &[(&TestPasskey, &Opts)],
        wallet: &Pubkey,
        agent: &Pubkey,
        action: &WalletAction,
        remaining: Vec<AccountMeta>,
    ) -> Signed {
        let first = signers[0].1;
        let nonce = first.nonce.unwrap_or_else(|| self.wallet(wallet).nonce);
        let expires_at = self.now() + first.expires_in;
        let (sigs, client_data): (Vec<_>, Vec<_>) = signers
            .iter()
            .map(|(pk, opts)| self.assertion(pk, wallet, action, nonce, expires_at, opts))
            .unzip();
        let precompile = secp256r1_multi_ix(&sigs);
        let execute = self.proposal_ix(wallet, agent, &agent_pda(wallet, agent), action, nonce, expires_at, client_data, remaining);
        Signed { precompile, execute }
    }

    pub fn proposal_ix(
        &self,
        wallet: &Pubkey,
        origin: &Pubkey,
        agent_policy: &Pubkey,
        action: &WalletAction,
        nonce: u64,
        expires_at: i64,
        client_data: Vec<ClientDataJson>,
        remaining: Vec<AccountMeta>,
    ) -> Instruction {
        let mut metas = accounts::ExecuteProposal {
            payer: self.relayer.pubkey(),
            config: config_pda(),
            wallet: *wallet,
            instructions: INSTRUCTIONS_SYSVAR,
            system_program: system_program::ID,
            agent_policy: *agent_policy,
        }
        .to_account_metas(None);
        metas.extend(remaining);
        Instruction::new_with_bytes(
            program_id(),
            &instruction::ExecuteProposal { origin: *origin, action: action.clone(), nonce, expires_at, client_data }.data(),
            metas,
        )
    }

    /// The owner approves with `pk` what `agent` proposed.
    pub fn exec_proposal(
        &mut self,
        pk: &TestPasskey,
        wallet: &Pubkey,
        agent: &Pubkey,
        action: WalletAction,
        remaining: Vec<AccountMeta>,
    ) -> TransactionResult {
        let opts = Opts { origin_agent: Some(*agent), ..Opts::default() };
        let s = self.sign_proposal_by(&[(pk, &opts)], wallet, agent, &action, remaining);
        self.relay(&[s.precompile, s.execute])
    }

    pub fn exec_with(
        &mut self,
        pk: &TestPasskey,
        wallet: &Pubkey,
        action: WalletAction,
        remaining: Vec<AccountMeta>,
        opts: &Opts,
    ) -> TransactionResult {
        let s = self.sign_execute(pk, wallet, &action, remaining, opts);
        self.relay(&[s.precompile, s.execute])
    }

    pub fn exec(
        &mut self,
        pk: &TestPasskey,
        wallet: &Pubkey,
        action: WalletAction,
        remaining: Vec<AccountMeta>,
    ) -> TransactionResult {
        self.exec_with(pk, wallet, action, remaining, &Opts::default())
    }

    /// Executes with one default assertion per passkey in `signers`.
    pub fn exec_by(
        &mut self,
        signers: &[&TestPasskey],
        wallet: &Pubkey,
        action: WalletAction,
        remaining: Vec<AccountMeta>,
    ) -> TransactionResult {
        let opts = Opts::default();
        let list: Vec<_> = signers.iter().map(|pk| (*pk, &opts)).collect();
        let s = self.sign_execute_by(&list, wallet, &action, remaining);
        self.relay(&[s.precompile, s.execute])
    }

    /// Rewrites a wallet in the layout used before the approval policy
    /// (LEGACY_WALLET_SPACE bytes, ending at `bump`), as wallets created by
    /// the previous program version are. Bytes after the last field are
    /// `tail_fill`, standing in for leftovers of a removed passkey.
    pub fn make_legacy(&mut self, wallet: &Pubkey, tail_fill: u8) {
        let state = self.wallet(wallet);
        assert_eq!(state.approval_threshold, 1, "legacy wallets have no policy");
        let mut data = vec![tail_fill; LEGACY_WALLET_SPACE];
        let mut body = <Wallet as anchor_lang::Discriminator>::DISCRIMINATOR.to_vec();
        state.id.serialize(&mut body).unwrap();
        state.passkeys.serialize(&mut body).unwrap();
        state.nonce.serialize(&mut body).unwrap();
        state.bump.serialize(&mut body).unwrap();
        data[..body.len()].copy_from_slice(&body);
        let mut acc = self.svm.get_account(wallet).unwrap();
        acc.data = data;
        self.svm.set_account(*wallet, acc).unwrap();
    }

    /// Rewrites a wallet in the layout used before W7j (DAY_COUNTER_WALLET_SPACE
    /// bytes: UTC-day counters), with `sol_spent` and `spent` (per allowance,
    /// in order) spent on UTC day `day`, as wallets written by the previous
    /// program version are.
    pub fn make_day_counter(&mut self, wallet: &Pubkey, day: i64, sol_spent: u64, spent: &[u64]) {
        let state = self.wallet(wallet);
        let mut data = vec![0u8; niara_wallet::DAY_COUNTER_WALLET_SPACE];
        let mut body = <Wallet as anchor_lang::Discriminator>::DISCRIMINATOR.to_vec();
        state.id.serialize(&mut body).unwrap();
        state.passkeys.serialize(&mut body).unwrap();
        state.nonce.serialize(&mut body).unwrap();
        state.bump.serialize(&mut body).unwrap();
        state.approval_threshold.serialize(&mut body).unwrap();
        day.serialize(&mut body).unwrap();
        state.sol_daily_allowance.serialize(&mut body).unwrap();
        sol_spent.serialize(&mut body).unwrap();
        (state.allowances.len() as u32).serialize(&mut body).unwrap();
        for (a, s) in state.allowances.iter().zip(spent) {
            a.mint.serialize(&mut body).unwrap();
            a.amount.serialize(&mut body).unwrap();
            s.serialize(&mut body).unwrap();
        }
        data[..body.len()].copy_from_slice(&body);
        let mut acc = self.svm.get_account(wallet).unwrap();
        acc.data = data;
        self.svm.set_account(*wallet, acc).unwrap();
    }

    /// Wallet state read like the program does (either layout).
    pub fn wallet_any(&self, key: &Pubkey) -> Wallet {
        let acc = self.svm.get_account(key).expect("account missing");
        if acc.data.len() == LEGACY_WALLET_SPACE {
            #[derive(anchor_lang::AnchorDeserialize)]
            struct Legacy {
                id: [u8; 32],
                passkeys: Vec<niara_wallet::Passkey>,
                nonce: u64,
                bump: u8,
            }
            let l = <Legacy as anchor_lang::AnchorDeserialize>::deserialize(&mut &acc.data[8..]).unwrap();
            Wallet {
                id: l.id,
                passkeys: l.passkeys,
                nonce: l.nonce,
                bump: l.bump,
                approval_threshold: 1,
                sol_daily_allowance: 0,
                sol_window: Default::default(),
                allowances: vec![],
            }
        } else {
            self.fetch(key)
        }
    }

    // -------------------------------------------------------------- tokens

    pub fn create_mint(&mut self, token_program: &Pubkey, decimals: u8) -> Pubkey {
        let key = Pubkey::new_unique();
        let mint = SplMint {
            mint_authority: COption::Some(Pubkey::new_unique()),
            supply: 1_000_000_000_000,
            decimals,
            is_initialized: true,
            freeze_authority: COption::None,
        };
        let mut data = vec![0u8; SplMint::LEN];
        SplMint::pack(mint, &mut data).unwrap();
        self.put(key, *token_program, data);
        key
    }

    pub fn create_token_account(
        &mut self,
        token_program: &Pubkey,
        mint: &Pubkey,
        owner: &Pubkey,
        amount: u64,
    ) -> Pubkey {
        let key = Pubkey::new_unique();
        let acc = SplAccount {
            mint: *mint,
            owner: *owner,
            amount,
            delegate: COption::None,
            state: AccountState::Initialized,
            is_native: COption::None,
            delegated_amount: 0,
            close_authority: COption::None,
        };
        let mut data = vec![0u8; SplAccount::LEN];
        SplAccount::pack(acc, &mut data).unwrap();
        self.put(key, *token_program, data);
        key
    }

    /// Overwrites a token account's delegate (stands in for a delegation set
    /// before phase 2b, or one the delegate spent in full).
    pub fn set_delegate(&mut self, key: &Pubkey, delegate: Option<(Pubkey, u64)>) {
        let mut acc = self.svm.get_account(key).unwrap();
        let mut t = SplAccount::unpack(&acc.data[..SplAccount::LEN]).unwrap();
        match delegate {
            Some((d, amount)) => {
                t.delegate = COption::Some(d);
                t.delegated_amount = amount;
            }
            None => {
                t.delegate = COption::None;
                t.delegated_amount = 0;
            }
        }
        SplAccount::pack(t, &mut acc.data[..SplAccount::LEN]).unwrap();
        self.svm.set_account(*key, acc).unwrap();
    }

    pub fn token(&self, key: &Pubkey) -> SplAccount {
        let acc = self.svm.get_account(key).unwrap();
        SplAccount::unpack(&acc.data[..SplAccount::LEN]).unwrap()
    }

    fn put(&mut self, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                key,
                Account {
                    lamports,
                    data,
                    owner,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
    }
}

pub fn w(key: Pubkey) -> AccountMeta {
    AccountMeta::new(key, false)
}
pub fn r(key: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(key, false)
}

pub fn spl_token_id() -> Pubkey {
    anchor_spl::token::ID
}
pub fn token_2022_id() -> Pubkey {
    anchor_spl::token_2022::ID
}
