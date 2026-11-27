use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const WALLET_SEED: &[u8] = b"wallet";
pub const AGENT_SEED: &[u8] = b"agent";
pub const ALIAS_SEED: &[u8] = b"alias";

pub const MAX_PASSKEYS: usize = 4;
pub const MAX_RELYING_PARTIES: usize = 4;
pub const MAX_ORIGIN_LEN: usize = 96;
pub const MAX_CHAIN_TAG_LEN: usize = 32;
pub const MAX_AGENT_MINTS: usize = 4;
pub const MAX_AGENT_RECIPIENTS: usize = 8;
pub const MIN_HANDLE_LEN: usize = 3;
pub const MAX_HANDLE_LEN: usize = 32;
pub const SECONDS_PER_DAY: i64 = 86_400;

/// Compressed SEC1 P-256 public key: 0x02/0x03 prefix + 32-byte X.
pub const P256_COMPRESSED_LEN: usize = 33;

/// One accepted WebAuthn context: an exact clientDataJSON `origin` and the
/// sha256 of the relying party id the authenticator must have signed for.
/// An assertion is accepted only if its origin is listed and its
/// authenticatorData rpIdHash equals that same pair's hash.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, InitSpace, Debug)]
pub struct RelyingParty {
    /// sha256 of the rpId (e.g. "niaraglobal.com").
    pub rp_id_hash: [u8; 32],
    /// Exact origin (e.g. "https://wallet.niaraglobal.com").
    #[max_len(MAX_ORIGIN_LEN)]
    pub origin: String,
}

/// Program-wide WebAuthn settings. Set by the program's upgrade authority.
/// The admin can only change which (rpId, origin) pairs are accepted; it can
/// never sign for a wallet (assertions need the owner's passkey).
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Cluster this deployment serves (e.g. "solana:devnet"). Part of every
    /// signed owner payload; fixed at init.
    #[max_len(MAX_CHAIN_TAG_LEN)]
    pub chain_tag: String,
    /// 1..=4 pairs, origins unique.
    #[max_len(MAX_RELYING_PARTIES)]
    pub relying_parties: Vec<RelyingParty>,
    pub bump: u8,
}

impl Config {
    pub fn relying_party(&self, origin: &[u8]) -> Option<&RelyingParty> {
        self.relying_parties.iter().find(|rp| rp.origin.as_bytes() == origin)
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Passkey {
    pub pubkey: [u8; P256_COMPRESSED_LEN],
    /// sha256 of the WebAuthn credential id (lets the client build
    /// `allowCredentials`; not used for authorization).
    pub credential_id_hash: [u8; 32],
}

/// Wallet PDA: ["wallet", id], id = sha256(first passkey pubkey). The id is
/// kept even after that passkey is removed, so the address never changes.
/// The PDA holds SOL directly and is the owner of the wallet's token accounts.
#[account]
#[derive(InitSpace)]
pub struct Wallet {
    pub id: [u8; 32],
    #[max_len(MAX_PASSKEYS)]
    pub passkeys: Vec<Passkey>,
    /// Next nonce the owner path accepts.
    pub nonce: u64,
    pub bump: u8,
}

impl Wallet {
    pub fn has_passkey(&self, pubkey: &[u8; P256_COMPRESSED_LEN]) -> bool {
        self.passkeys.iter().any(|p| &p.pubkey == pubkey)
    }
}

/// One allowed mint in an agent policy, as the owner signs it.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct MintLimit {
    pub mint: Pubkey,
    pub max_per_payment: u64,
    pub daily_cap: u64,
}

/// Limits the owner signs in add_agent / update_agent_limits.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct AgentLimits {
    /// 1..=4 mints, no duplicates.
    pub mints: Vec<MintLimit>,
    /// 0..=8 recipient wallets (token account owners). Empty = any recipient.
    pub recipients: Vec<Pubkey>,
    /// Unix timestamp after which the agent can no longer pay.
    pub expires_at: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct MintAllowance {
    pub mint: Pubkey,
    pub max_per_payment: u64,
    pub daily_cap: u64,
    /// Spent on `AgentPolicy::day_index`.
    pub spent_today: u64,
}

/// AgentPolicy PDA: ["agent", wallet, agent]. The agent signs agent_transfer
/// with its own ed25519 key; every limit here is enforced on-chain.
#[account]
#[derive(InitSpace)]
pub struct AgentPolicy {
    pub wallet: Pubkey,
    pub agent: Pubkey,
    pub expires_at: i64,
    pub revoked: bool,
    /// unix_ts / 86400 of the day `spent_today` refers to.
    pub day_index: i64,
    #[max_len(MAX_AGENT_MINTS)]
    pub mints: Vec<MintAllowance>,
    #[max_len(MAX_AGENT_RECIPIENTS)]
    pub recipients: Vec<Pubkey>,
    pub bump: u8,
}

/// Alias ("payment key") PDA: ["alias", sha256(lowercase handle)] -> wallet.
#[account]
#[derive(InitSpace)]
pub struct Alias {
    pub wallet: Pubkey,
    #[max_len(MAX_HANDLE_LEN)]
    pub handle: String,
    /// Who paid the rent; refunded on release.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

pub fn day_index(unix_ts: i64) -> i64 {
    unix_ts.div_euclid(SECONDS_PER_DAY)
}
