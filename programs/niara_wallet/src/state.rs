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
/// most `amount` (base units) in any 24 hours (`SPEND_WINDOW_SECS`).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct DailyAllowance {
    pub mint: Pubkey,
    pub amount: u64,
}

/// The window a daily allowance applies to: any 86 400 consecutive seconds
/// of the chain clock (W7j; before, a UTC day, which let the full allowance
/// be spent just before and again just after midnight).
pub const SPEND_WINDOW_SECS: i64 = SECONDS_PER_DAY;
/// Entries a spend window keeps per asset.
pub const SPEND_WINDOW_ENTRIES: usize = 4;

/// One recorded single-approval spend: `amount` base units at chain time `at`
/// (or later, once merged). `amount` 0 = an empty entry.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub struct SpendEntry {
    pub at: i64,
    pub amount: u64,
}

/// Single-approval spending of one asset over the last `SPEND_WINDOW_SECS`,
/// in `SPEND_WINDOW_ENTRIES` entries (64 bytes).
///
/// A spend counts while `now - at < SPEND_WINDOW_SECS`. When every entry is
/// taken, the two oldest are merged into one that keeps the LATER time: a
/// spend may then count longer than 24 hours, never shorter. So at every
/// spend, everything spent in the 24 hours before it is counted, and no 86 400
/// consecutive seconds ever hold more single-approval spending than the
/// allowance (the property test in this file, and docs/program-v2-spec.md
/// §"Sliding daily allowance").
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub struct SpendWindow {
    pub entries: [SpendEntry; SPEND_WINDOW_ENTRIES],
}

impl SpendWindow {
    fn live(e: &SpendEntry, now: i64) -> bool {
        // A time ahead of `now` (the chain clock is not strictly monotonic) still counts.
        e.amount > 0 && now.saturating_sub(e.at) < SPEND_WINDOW_SECS
    }

    /// Spent in the 24 hours up to `now`.
    pub fn spent(&self, now: i64) -> u64 {
        self.entries
            .iter()
            .filter(|e| Self::live(e, now))
            .fold(0u64, |acc, e| acc.saturating_add(e.amount))
    }

    /// True if `amount` more at `now` keeps the last 24 hours within `cap`.
    pub fn fits(&self, now: i64, cap: u64, amount: u64) -> bool {
        self.spent(now).checked_add(amount).is_some_and(|total| total <= cap)
    }

    /// Records `amount` spent at `now` (call only after `fits`).
    pub fn record(&mut self, now: i64, amount: u64) {
        if amount == 0 {
            return;
        }
        for e in self.entries.iter_mut() {
            if !Self::live(e, now) {
                *e = SpendEntry::default();
            }
        }
        if let Some(e) = self.entries.iter_mut().find(|e| e.amount > 0 && e.at == now) {
            e.amount = e.amount.saturating_add(amount);
            return;
        }
        let slot = match self.entries.iter().position(|e| e.amount == 0) {
            Some(i) => i,
            None => {
                // Full: fold the oldest entry into the next oldest, which keeps its later time.
                let mut order: [usize; SPEND_WINDOW_ENTRIES] = core::array::from_fn(|i| i);
                order.sort_by_key(|&i| self.entries[i].at);
                let (oldest, next) = (order[0], order[1]);
                self.entries[next].amount = self.entries[next].amount.saturating_add(self.entries[oldest].amount);
                oldest
            }
        };
        self.entries[slot] = SpendEntry { at: now, amount };
    }

    /// The window of a wallet written before W7j: `spent` on UTC day `day`,
    /// read at `now`. Each spend's time is unknown, so the entry gets the
    /// latest time it can have had (now if `day` is today, else the last
    /// second of `day`): it counts at least as long as any of those spends.
    /// Nothing is lost: a day older than yesterday is past the window anyway.
    pub fn from_day_counter(day: i64, spent: u64, now: i64) -> SpendWindow {
        let mut w = SpendWindow::default();
        let today = day_index(now);
        // A day after today (a clock that went back) counts from now too.
        let at = if day >= today {
            now
        } else {
            day.saturating_add(1).saturating_mul(SECONDS_PER_DAY) - 1
        };
        if spent > 0 && Self::live(&SpendEntry { at, amount: spent }, now) {
            w.entries[0] = SpendEntry { at, amount: spent };
        }
        w
    }
}

/// A daily allowance as stored on the wallet, with its single-approval
/// spending over the last 24 hours.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct AllowanceState {
    pub mint: Pubkey,
    pub amount: u64,
    pub window: SpendWindow,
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
    /// Lamports that transfers approved by fewer than `approval_threshold`
    /// passkeys may move in any 24 hours (0 = none).
    pub sol_daily_allowance: u64,
    pub sol_window: SpendWindow,
    /// Same for tokens (unique mints; a mint not listed has allowance 0).
    #[max_len(MAX_ALLOWANCE_MINTS)]
    pub allowances: Vec<AllowanceState>,
}

/// Account size of every wallet created from now on (806 bytes).
pub const WALLET_SPACE: usize = 8 + Wallet::INIT_SPACE;
/// Account size of wallets created before the approval policy (8 + id +
/// passkeys + nonce + bump).
pub const LEGACY_WALLET_SPACE: usize = 8 + 32 + 4 + MAX_PASSKEYS * Passkey::INIT_SPACE + 8 + 1;
/// Account size of wallets created with the approval policy before W7j
/// (UTC-day counters: day_index, sol_spent_today, spent_today per mint).
pub const DAY_COUNTER_WALLET_SPACE: usize = LEGACY_WALLET_SPACE + 1 + 8 + 8 + 8 + 4 + MAX_ALLOWANCE_MINTS * (32 + 8 + 8);

/// The fields of a legacy wallet, in their original order.
#[derive(AnchorDeserialize)]
struct LegacyWallet {
    id: [u8; 32],
    passkeys: Vec<Passkey>,
    nonce: u64,
    bump: u8,
}

/// A wallet as written before W7j, in its field order.
#[derive(AnchorDeserialize)]
struct DayCounterWallet {
    id: [u8; 32],
    passkeys: Vec<Passkey>,
    nonce: u64,
    bump: u8,
    approval_threshold: u8,
    day_index: i64,
    sol_daily_allowance: u64,
    sol_spent_today: u64,
    allowances: Vec<DayCounterAllowance>,
}

#[derive(AnchorDeserialize)]
struct DayCounterAllowance {
    mint: Pubkey,
    amount: u64,
    spent_today: u64,
}

impl Wallet {
    pub fn has_passkey(&self, pubkey: &[u8; P256_COMPRESSED_LEN]) -> bool {
        self.passkeys.iter().any(|p| &p.pubkey == pubkey)
    }

    /// Never below 1, also for a legacy wallet read field by field.
    pub fn threshold(&self) -> u8 {
        self.approval_threshold.max(1)
    }

    /// (allowance, single-approval spending window) for SOL (`None`) or a
    /// mint. Unlisted mints: allowance 0.
    pub fn allowance(&self, mint: Option<&Pubkey>) -> (u64, SpendWindow) {
        match mint {
            None => (self.sol_daily_allowance, self.sol_window),
            Some(m) => self
                .allowances
                .iter()
                .find(|a| &a.mint == m)
                .map_or((0, SpendWindow::default()), |a| (a.amount, a.window)),
        }
    }

    /// True if `amount` more at `now` fits in the asset's single-approval
    /// allowance over the last 24 hours.
    pub fn fits_allowance(&self, mint: Option<&Pubkey>, amount: u64, now: i64) -> bool {
        let (allowance, window) = self.allowance(mint);
        window.fits(now, allowance, amount)
    }

    /// Counts a transfer approved by fewer than `threshold` passkeys.
    pub fn spend_allowance(&mut self, mint: Option<&Pubkey>, amount: u64, now: i64) -> Result<()> {
        require!(
            self.fits_allowance(mint, amount, now),
            crate::error::WalletError::NotEnoughApprovals
        );
        match mint {
            None => self.sol_window.record(now, amount),
            Some(m) => self
                .allowances
                .iter_mut()
                .find(|a| &a.mint == m)
                .ok_or(crate::error::WalletError::NotEnoughApprovals)?
                .window
                .record(now, amount),
        }
        Ok(())
    }

    /// Reads a wallet account of any layout (legacy, UTC-day counters,
    /// current) and checks owner, discriminator and PDA. `now` converts the
    /// UTC-day counters of a wallet written before W7j into windows
    /// (`SpendWindow::from_day_counter`). Returns the wallet and whether it
    /// is smaller than `WALLET_SPACE` (and so must be grown before it is
    /// written back).
    pub fn load(info: &AccountInfo, now: i64) -> Result<(Wallet, bool)> {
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
        let bad = |_| error!(anchor_lang::error::ErrorCode::AccountDidNotDeserialize);
        let smaller = data.len() == LEGACY_WALLET_SPACE || data.len() == DAY_COUNTER_WALLET_SPACE;
        let wallet = if data.len() == LEGACY_WALLET_SPACE {
            let old = LegacyWallet::deserialize(&mut &data[8..]).map_err(bad)?;
            Wallet {
                id: old.id,
                passkeys: old.passkeys,
                nonce: old.nonce,
                bump: old.bump,
                approval_threshold: 1,
                sol_daily_allowance: 0,
                sol_window: SpendWindow::default(),
                allowances: Vec::new(),
            }
        } else if data.len() == DAY_COUNTER_WALLET_SPACE {
            let old = DayCounterWallet::deserialize(&mut &data[8..]).map_err(bad)?;
            Wallet {
                id: old.id,
                passkeys: old.passkeys,
                nonce: old.nonce,
                bump: old.bump,
                approval_threshold: old.approval_threshold,
                sol_daily_allowance: old.sol_daily_allowance,
                sol_window: SpendWindow::from_day_counter(old.day_index, old.sol_spent_today, now),
                allowances: old
                    .allowances
                    .into_iter()
                    .map(|a| AllowanceState {
                        mint: a.mint,
                        amount: a.amount,
                        window: SpendWindow::from_day_counter(old.day_index, a.spent_today, now),
                    })
                    .collect(),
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
        Ok((wallet, smaller))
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

#[cfg(test)]
mod spend_window_tests {
    use super::*;

    /// xorshift64: deterministic, so a failing case can be replayed from its seed.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self, m: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % m
        }
    }

    /// The largest total of `spends` in any 86 400 consecutive seconds. A
    /// window holding the most starts at one of the spends.
    fn worst_window(spends: &[(i64, u64)]) -> u64 {
        spends
            .iter()
            .map(|(start, _)| spends.iter().filter(|(t, _)| t >= start && *t < start + SPEND_WINDOW_SECS).map(|(_, a)| a).sum())
            .max()
            .unwrap_or(0)
    }

    #[test]
    fn no_24_hours_ever_hold_more_than_the_cap() {
        // 2 000 runs x 200 spend attempts at random times: gaps from 0 s (same
        // second) to 2 days, amounts from 1 to the cap, caps from 1 to 10^12.
        let mut accepted_total = 0usize;
        for seed in 1..=2_000u64 {
            let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
            let cap = 1 + rng.next(1_000_000_000_000);
            let mut w = SpendWindow::default();
            let mut t: i64 = 1_700_000_000 + rng.next(SPEND_WINDOW_SECS as u64) as i64;
            let mut spends: Vec<(i64, u64)> = Vec::new();
            for _ in 0..200 {
                t += match rng.next(4) {
                    0 => 0,
                    1 => rng.next(600) as i64,
                    2 => rng.next(6 * 3600) as i64,
                    _ => rng.next(2 * SPEND_WINDOW_SECS as u64) as i64,
                };
                let amount = 1 + rng.next(cap);
                if w.fits(t, cap, amount) {
                    w.record(t, amount);
                    spends.push((t, amount));
                }
                // What the window reports never undercounts the exact last 24 hours.
                let exact: u64 = spends.iter().filter(|(at, _)| t - at < SPEND_WINDOW_SECS).map(|(_, a)| a).sum();
                assert!(w.spent(t) >= exact, "seed {seed}: window {} < exact {exact} at {t}", w.spent(t));
            }
            let worst = worst_window(&spends);
            assert!(worst <= cap, "seed {seed}: {worst} in 24 h, cap {cap}");
            accepted_total += spends.len();
        }
        assert!(accepted_total > 100_000, "the property was checked on {accepted_total} accepted spends");
    }

    #[test]
    fn exact_until_a_merge() {
        // Not more conservative than needed: until the window first merges
        // (5 spends within 24 hours), a spend that fits the exact last 24
        // hours is accepted.
        let mut checked = 0;
        for seed in 1..=2_000u64 {
            let mut rng = Rng(seed.wrapping_mul(0xD1B5_4A32_D192_ED03) | 1);
            let cap = 1_000 + rng.next(1_000_000);
            let mut w = SpendWindow::default();
            let mut t: i64 = 1_800_000_000;
            let mut spends: Vec<(i64, u64)> = Vec::new();
            for _ in 0..50 {
                t += 1 + rng.next(10 * 3600) as i64;
                let amount = 1 + rng.next(cap / 2);
                let exact: u64 = spends.iter().filter(|(at, _)| t - at < SPEND_WINDOW_SECS).map(|(_, a)| a).sum();
                let live = w.entries.iter().filter(|e| SpendWindow::live(e, t)).count();
                if exact + amount <= cap {
                    assert!(w.fits(t, cap, amount), "seed {seed}: refused {amount} with {exact} of {cap} spent");
                    checked += 1;
                }
                if !w.fits(t, cap, amount) {
                    continue;
                }
                w.record(t, amount);
                spends.push((t, amount));
                if live == SPEND_WINDOW_ENTRIES {
                    break; // merged: from here on it may count longer than 24 hours
                }
            }
        }
        assert!(checked > 10_000, "{checked} spends checked");
    }

    #[test]
    fn merge_keeps_the_later_time_and_the_total() {
        let mut w = SpendWindow::default();
        for (i, a) in [10u64, 20, 30, 40].iter().enumerate() {
            w.record(1_000 + i as i64 * 100, *a);
        }
        assert_eq!(w.spent(1_300), 100);
        // Full: the oldest (10 at 1 000) folds into 20 at 1 100.
        w.record(1_400, 5);
        assert_eq!(w.spent(1_400), 105);
        assert!(w.entries.iter().any(|e| e.at == 1_100 && e.amount == 30));
        // 10 now counts until 1 100 + 24 h, not 1 000 + 24 h: longer, never shorter.
        assert_eq!(w.spent(1_000 + SPEND_WINDOW_SECS), 105);
        assert_eq!(w.spent(1_100 + SPEND_WINDOW_SECS), 75);
        // Same second: one entry.
        w.record(1_400, 1);
        assert_eq!(w.entries.iter().filter(|e| e.at == 1_400).count(), 1);
        // A clock behind the newest entry still counts it.
        assert_eq!(w.spent(1_350), 106);
    }

    #[test]
    fn counted_exactly_86_400_seconds() {
        let mut w = SpendWindow::default();
        w.record(5_000, 7);
        assert!(!w.fits(5_000 + SPEND_WINDOW_SECS - 1, 7, 1));
        assert!(w.fits(5_000 + SPEND_WINDOW_SECS, 7, 7));
        assert!(w.fits(5_000, 8, 1) && !w.fits(5_000, 8, 2));
        assert!(!w.fits(5_000, u64::MAX, u64::MAX), "no overflow");
    }

    #[test]
    fn day_counters_become_entries_no_shorter_than_their_spends() {
        let now = 20_000 * SECONDS_PER_DAY + 3 * 3600;
        // Today: counted from now (every spend of today happened at or before now).
        let w = SpendWindow::from_day_counter(20_000, 9, now);
        assert_eq!(w.entries[0], SpendEntry { at: now, amount: 9 });
        // Yesterday: from its last second.
        let w = SpendWindow::from_day_counter(19_999, 9, now);
        assert_eq!(w.entries[0], SpendEntry { at: 20_000 * SECONDS_PER_DAY - 1, amount: 9 });
        assert_eq!(w.spent(now), 9);
        // Older or nothing spent: nothing to count. A day ahead (a clock that went back): from now.
        assert_eq!(SpendWindow::from_day_counter(19_998, 9, now).spent(now), 0);
        assert_eq!(SpendWindow::from_day_counter(20_000, 0, now).spent(now), 0);
        assert_eq!(SpendWindow::from_day_counter(20_001, 9, now).entries[0], SpendEntry { at: now, amount: 9 });
        assert_eq!(core::mem::size_of::<SpendEntry>() * SPEND_WINDOW_ENTRIES, 64);
        assert_eq!(SpendWindow::INIT_SPACE, 64);
        assert_eq!(WALLET_SPACE, 806);
        assert_eq!(DAY_COUNTER_WALLET_SPACE, 534);
    }
}
