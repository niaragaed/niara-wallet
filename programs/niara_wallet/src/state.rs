use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const WALLET_SEED: &[u8] = b"wallet";
pub const AGENT_SEED: &[u8] = b"agent";
pub const ALIAS_SEED: &[u8] = b"alias";
pub const CHARGE_SEED: &[u8] = b"charge";
pub const CHARGE_SESSION_SEED: &[u8] = b"charge_session";
pub const DELEGATION_SEED: &[u8] = b"delegation";
pub const DEVICE_HISTORY_SEED: &[u8] = b"device_history";

pub const MAX_PASSKEYS: usize = 4;
/// Most (rpId, origin) pairs a config holds: web origins plus the native
/// apps' (Play, Solana dApp Store, iOS: docs/kyc-kyb-design.md §7.3).
pub const MAX_RELYING_PARTIES: usize = 8;
pub const MAX_ORIGIN_LEN: usize = 96;
pub const MAX_CHAIN_TAG_LEN: usize = 32;
pub const MAX_AGENT_MINTS: usize = 4;
pub const MAX_AGENT_RECIPIENTS: usize = 8;
/// Per-mint daily allowances a wallet can set (plus one for SOL).
pub const MAX_ALLOWANCE_MINTS: usize = 4;
pub const MIN_HANDLE_LEN: usize = 3;
pub const MAX_HANDLE_LEN: usize = 32;
pub const SECONDS_PER_DAY: i64 = 86_400;
/// Longest charges session the owner can open.
pub const MAX_CHARGE_SESSION_SECS: i64 = 12 * 60 * 60;
pub const CHARGE_VERSION: u8 = 1;
pub const DELEGATION_VERSION: u8 = 1;
pub const DEVICE_HISTORY_VERSION: u8 = 1;
/// Most entries a device history keeps (H3). When an append would go past it,
/// the oldest REMOVED device's entry is dropped first (current devices, at most
/// `MAX_PASSKEYS`, are never dropped): records signed by that device can no
/// longer be verified. 64 entries = 3,182 bytes.
pub const MAX_DEVICE_HISTORY: usize = 64;
/// Longest token delegation the owners can grant (DL2, a proposal for the
/// founder's review: spec §4).
pub const MAX_DELEGATION_SECS: i64 = 30 * SECONDS_PER_DAY;

/// Compressed SEC1 P-256 public key: 0x02/0x03 prefix + 32-byte X.
pub const P256_COMPRESSED_LEN: usize = 33;

/// One accepted WebAuthn context: an exact clientDataJSON `origin` and the
/// sha256 of the relying party id the authenticator must have signed for.
/// An assertion is accepted only if ONE configured pair has both its origin
/// and its authenticatorData rpIdHash (`Config::check_relying_party`). An
/// origin may appear in several pairs (one per rpId it serves) and an rpId
/// in several pairs (one per origin); the same pair never twice.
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
    /// 1..=MAX_RELYING_PARTIES pairs, no pair twice.
    #[max_len(MAX_RELYING_PARTIES)]
    pub relying_parties: Vec<RelyingParty>,
    pub bump: u8,
}

/// Account size of configs created from now on (8 pairs of the longest
/// origin). `update_config` grows a smaller config to it.
pub const CONFIG_SPACE: usize = 8 + Config::INIT_SPACE;
/// Account size of configs created when a config held at most 4 pairs (the
/// devnet config until its first `update_config` under this version).
pub const LEGACY_CONFIG_SPACE: usize =
    8 + 32 + 4 + MAX_CHAIN_TAG_LEN + 4 + 4 * RelyingParty::INIT_SPACE + 1;

impl Config {
    /// Accepts the assertion's (rpIdHash, origin) only if both belong to the
    /// SAME configured pair; an rpIdHash of one pair with the origin of
    /// another is refused. Errors: `OriginNotAllowed` when no pair has this
    /// origin, `RpIdMismatch` when pairs have it but none with this rpIdHash.
    pub fn check_relying_party(&self, rp_id_hash: &[u8], origin: &[u8]) -> Result<()> {
        let mut origin_known = false;
        for rp in &self.relying_parties {
            if rp.origin.as_bytes() == origin {
                if rp.rp_id_hash[..] == *rp_id_hash {
                    return Ok(());
                }
                origin_known = true;
            }
        }
        if origin_known {
            err!(crate::error::WalletError::RpIdMismatch)
        } else {
            err!(crate::error::WalletError::OriginNotAllowed)
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Passkey {
    pub pubkey: [u8; P256_COMPRESSED_LEN],
    /// sha256 of the WebAuthn credential id (lets the client build
    /// `allowCredentials`; not used for authorization).
    pub credential_id_hash: [u8; 32],
}

/// A daily allowance as the owners sign it in `SetPolicy`: transfers of
/// `mint` approved by fewer than `approval_threshold` passkeys may total at
/// most `amount` (base units) per UTC day.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct DailyAllowance {
    pub mint: Pubkey,
    pub amount: u64,
}

/// A daily allowance as stored on the wallet, with today's single-approval
/// spending (on `Wallet::day_index`).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct AllowanceState {
    pub mint: Pubkey,
    pub amount: u64,
    pub spent_today: u64,
}

/// Wallet PDA: ["wallet", id], id = sha256(first passkey pubkey). The id is
/// kept even after that passkey is removed, so the address never changes.
/// The PDA holds SOL directly and is the owner of the wallet's token accounts.
///
/// Layout history: wallets created before the approval policy existed are
/// `LEGACY_WALLET_SPACE` bytes and end at `bump`. `Wallet::load` reads both
/// sizes (legacy = threshold 1, no high-value amounts) and the first owner
/// `execute` grows a legacy wallet to `WALLET_SPACE`.
#[account]
#[derive(InitSpace)]
pub struct Wallet {
    pub id: [u8; 32],
    #[max_len(MAX_PASSKEYS)]
    pub passkeys: Vec<Passkey>,
    /// Next nonce the owner path accepts.
    pub nonce: u64,
    pub bump: u8,
    /// Distinct passkeys a protected action needs (1..=passkeys.len()), and
    /// a transfer above its daily allowance.
    pub approval_threshold: u8,
    /// unix_ts / 86400 of the day the `*spent_today` counters refer to.
    pub day_index: i64,
    /// Lamports per UTC day that transfers approved by fewer than
    /// `approval_threshold` passkeys may move (0 = none).
    pub sol_daily_allowance: u64,
    pub sol_spent_today: u64,
    /// Same for tokens (unique mints; a mint not listed has allowance 0).
    #[max_len(MAX_ALLOWANCE_MINTS)]
    pub allowances: Vec<AllowanceState>,
}

/// Account size of every wallet created from now on.
pub const WALLET_SPACE: usize = 8 + Wallet::INIT_SPACE;
/// Account size of wallets created before the approval policy (8 + id +
/// passkeys + nonce + bump).
pub const LEGACY_WALLET_SPACE: usize = 8 + 32 + 4 + MAX_PASSKEYS * Passkey::INIT_SPACE + 8 + 1;

/// The fields of a legacy wallet, in their original order.
#[derive(AnchorDeserialize)]
struct LegacyWallet {
    id: [u8; 32],
    passkeys: Vec<Passkey>,
    nonce: u64,
    bump: u8,
}

impl Wallet {
    pub fn has_passkey(&self, pubkey: &[u8; P256_COMPRESSED_LEN]) -> bool {
        self.passkeys.iter().any(|p| &p.pubkey == pubkey)
    }

    /// Never below 1, also for a legacy wallet read field by field.
    pub fn threshold(&self) -> u8 {
        self.approval_threshold.max(1)
    }

    /// Starts a new UTC day: zeroes every single-approval counter.
    pub fn roll_day(&mut self, today: i64) {
        if self.day_index != today {
            self.day_index = today;
            self.sol_spent_today = 0;
            for a in self.allowances.iter_mut() {
                a.spent_today = 0;
            }
        }
    }

    /// (allowance, spent today) for SOL (`None`) or a mint. Unlisted mints: (0, 0).
    pub fn allowance(&self, mint: Option<&Pubkey>) -> (u64, u64) {
        match mint {
            None => (self.sol_daily_allowance, self.sol_spent_today),
            Some(m) => self
                .allowances
                .iter()
                .find(|a| &a.mint == m)
                .map_or((0, 0), |a| (a.amount, a.spent_today)),
        }
    }

    /// True if `amount` more fits in today's single-approval allowance.
    pub fn fits_allowance(&self, mint: Option<&Pubkey>, amount: u64) -> bool {
        let (allowance, spent) = self.allowance(mint);
        spent.checked_add(amount).is_some_and(|total| total <= allowance)
    }

    /// Counts a transfer approved by fewer than `threshold` passkeys.
    pub fn spend_allowance(&mut self, mint: Option<&Pubkey>, amount: u64) -> Result<()> {
        require!(self.fits_allowance(mint, amount), crate::error::WalletError::NotEnoughApprovals);
        match mint {
            None => self.sol_spent_today += amount,
            Some(m) => {
                let a = self
                    .allowances
                    .iter_mut()
                    .find(|a| &a.mint == m)
                    .ok_or(crate::error::WalletError::NotEnoughApprovals)?;
                a.spent_today += amount;
            }
        }
        Ok(())
    }

    /// Reads a wallet account of either layout and checks owner,
    /// discriminator and PDA. Returns the wallet and whether it is legacy
    /// (and so must be grown before it is written back).
    pub fn load(info: &AccountInfo) -> Result<(Wallet, bool)> {
        require_keys_eq!(
            *info.owner,
            crate::ID,
            anchor_lang::error::ErrorCode::AccountOwnedByWrongProgram
        );
        let data = info.try_borrow_data()?;
        require!(
            data.len() >= 8 && &data[..8] == Wallet::DISCRIMINATOR,
            anchor_lang::error::ErrorCode::AccountDiscriminatorMismatch
        );
        let legacy = data.len() == LEGACY_WALLET_SPACE;
        let wallet = if legacy {
            let old = LegacyWallet::deserialize(&mut &data[8..])
                .map_err(|_| error!(anchor_lang::error::ErrorCode::AccountDidNotDeserialize))?;
            Wallet {
                id: old.id,
                passkeys: old.passkeys,
                nonce: old.nonce,
                bump: old.bump,
                approval_threshold: 1,
                day_index: 0,
                sol_daily_allowance: 0,
                sol_spent_today: 0,
                allowances: Vec::new(),
            }
        } else {
            Wallet::try_deserialize(&mut &data[..])?
        };
        let expected = Pubkey::create_program_address(
            &[WALLET_SEED, &wallet.id, &[wallet.bump]],
            &crate::ID,
        )
        .map_err(|_| error!(anchor_lang::error::ErrorCode::ConstraintSeeds))?;
        require_keys_eq!(expected, info.key(), anchor_lang::error::ErrorCode::ConstraintSeeds);
        Ok((wallet, legacy))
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

/// Who created a charge (`Charge::creator_kind`) or revoked it (`ChargeRevoked::by_kind`).
pub mod charge_by {
    pub const OWNER: u8 = 0;
    pub const AGENT: u8 = 1;
    pub const SESSION: u8 = 2;
}

/// How a charge was paid (`ChargePaid::path`).
pub mod pay_path {
    pub const DIRECT: u8 = 0;
    pub const OWNER: u8 = 1;
    pub const AGENT: u8 = 2;
}

/// Charge PDA: ["charge", wallet, reference]. The account existing means the
/// charge is open; paying or revoking closes it (rent back to `rent_payer`).
#[account]
#[derive(InitSpace)]
pub struct Charge {
    /// Layout version (`CHARGE_VERSION`).
    pub version: u8,
    /// The Niara wallet that is paid.
    pub wallet: Pubkey,
    /// SPL Token or Token-2022 mint.
    pub mint: Pubkey,
    /// Exact amount in base units (> 0).
    pub amount: u64,
    pub reference: Pubkey,
    /// Hash of the label and message (app convention; opaque here).
    pub label_hash: [u8; 32],
    /// Chain clock at creation.
    pub created_at: i64,
    /// `charge_by::*`.
    pub creator_kind: u8,
    /// Owner: the wallet; agent: the agent key; session: the session account.
    pub creator: Pubkey,
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// ChargeSession PDA: ["charge_session", wallet, sha256(session_key)]. A P-256
/// key the owner delegated charge creation and revocation to, for at most 12
/// hours, while the device that opened it stays on the wallet. It can never
/// move funds.
#[account]
#[derive(InitSpace)]
pub struct ChargeSession {
    pub wallet: Pubkey,
    /// Compressed P-256 key (0x02/0x03 prefix + X).
    pub session_key: [u8; P256_COMPRESSED_LEN],
    /// The device key that opened the session.
    pub passkey: [u8; P256_COMPRESSED_LEN],
    pub expires_at: i64,
    /// Next nonce the session key must sign (replay protection).
    pub nonce: u64,
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// Why a delegation ended (`DelegationRevoked::reason`).
pub mod delegation_end {
    /// The owner revoked it (`Revoke`, one approval).
    pub const OWNER: u8 = 0;
    /// `expire_delegation` after `expires_at`.
    pub const EXPIRED: u8 = 1;
    /// `expire_delegation` on a record whose delegation was already gone (the
    /// delegate spent it all, another delegate replaced it, the token account
    /// was closed).
    pub const STALE: u8 = 2;
}

/// Delegation PDA: ["delegation", wallet, mint, delegate]. The record of an
/// SPL `approve` the owners granted to an allowlisted settlement authority
/// (spec §4, D3): the token program has no expiry, so `expire_delegation`
/// (anyone) revokes the delegate after `expires_at` and closes this account,
/// the rent going back to `rent_payer`.
#[account]
#[derive(InitSpace)]
pub struct Delegation {
    /// Layout version (`DELEGATION_VERSION`).
    pub version: u8,
    pub wallet: Pubkey,
    /// The wallet's token account the delegate may spend from.
    pub token_account: Pubkey,
    pub mint: Pubkey,
    pub delegate: Pubkey,
    /// Amount approved (base units); the token account's `delegated_amount`
    /// goes down as the delegate spends.
    pub amount: u64,
    pub expires_at: i64,
    /// Chain clock at the last approval.
    pub approved_at: i64,
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// One device (passkey) of a wallet over time. `added_at` / `removed_at` are
/// chain clock times; `added_at` 0 = on the wallet before the history existed
/// (its time is unknown), `removed_at` 0 = still on the wallet.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct DeviceRecord {
    pub pubkey: [u8; P256_COMPRESSED_LEN],
    pub added_at: i64,
    pub removed_at: i64,
}

/// DeviceHistory PDA: ["device_history", wallet] (spec §7). Appended by every
/// `AddPasskey` and `RemovePasskey`, so a record signed by a device stays
/// verifiable after the device is removed, however it was removed. Created by
/// the first add or removal after phase 2b, seeded with the devices on the
/// wallet at that moment (`added_at` 0). Grows by one entry per change (the
/// payer adds the rent) up to `MAX_DEVICE_HISTORY` entries.
#[account]
pub struct DeviceHistory {
    /// Layout version (`DEVICE_HISTORY_VERSION`).
    pub version: u8,
    pub wallet: Pubkey,
    pub bump: u8,
    /// In the order the changes happened.
    pub devices: Vec<DeviceRecord>,
}

impl DeviceHistory {
    /// Account size holding `n` entries.
    pub const fn space(n: usize) -> usize {
        8 + 1 + 32 + 1 + 4 + n * DeviceRecord::INIT_SPACE
    }

    /// The reader rule (spec §7): a record signed by `pubkey` at time `at`
    /// verifies if one of the key's entries covers it: `added_at <= at` and
    /// (still on the wallet, or `at < removed_at`). A record claiming a time
    /// at or after the removal is refused.
    pub fn was_device_at(&self, pubkey: &[u8; P256_COMPRESSED_LEN], at: i64) -> bool {
        self.devices
            .iter()
            .any(|d| &d.pubkey == pubkey && d.added_at <= at && (d.removed_at == 0 || at < d.removed_at))
    }
}

pub fn day_index(unix_ts: i64) -> i64 {
    unix_ts.div_euclid(SECONDS_PER_DAY)
}
