//! Charges (spec §15.6): helpers shared by the owner actions in `actions.rs`
//! and the top-level instructions in `instructions/charges.rs`.
//!
//! A charge is a PDA ["charge", wallet, reference]; it exists while the charge
//! is open and is closed (rent back to its `rent_payer`) when it is paid or
//! revoked.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount};
use solana_sha256_hasher::hash;

use crate::{actions::create_pda, error::WalletError, state::*};

pub fn charge_pda(wallet: &Pubkey, reference: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[CHARGE_SEED, wallet.as_ref(), reference.as_ref()],
        &crate::ID,
    )
}

pub fn session_seed(session_key: &[u8; P256_COMPRESSED_LEN]) -> [u8; 32] {
    hash(session_key).to_bytes()
}

pub fn session_pda(wallet: &Pubkey, session_key: &[u8; P256_COMPRESSED_LEN]) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[CHARGE_SESSION_SEED, wallet.as_ref(), &session_seed(session_key)],
        &crate::ID,
    )
}

pub fn validate_session_key(key: &[u8; P256_COMPRESSED_LEN]) -> Result<()> {
    require!(key[0] == 0x02 || key[0] == 0x03, WalletError::InvalidSessionKey);
    Ok(())
}

/// The mint of a charge: an initialized mint of SPL Token or Token-2022.
pub fn check_mint(info: &AccountInfo) -> Result<()> {
    require!(
        info.owner == &anchor_spl::token::ID || info.owner == &anchor_spl::token_2022::ID,
        WalletError::MintMismatch
    );
    let data = info.try_borrow_data()?;
    Mint::try_deserialize(&mut &data[..]).map_err(|_| error!(WalletError::MintMismatch))?;
    Ok(())
}

/// Reads an open charge: owned by this program, a `Charge`, at its own PDA.
/// A closed (or never created) charge is `ChargeNotOpen`.
pub fn load_charge(info: &AccountInfo) -> Result<Charge> {
    require!(
        info.owner == &crate::ID && !info.data_is_empty(),
        WalletError::ChargeNotOpen
    );
    let charge = {
        let data = info.try_borrow_data()?;
        Charge::try_deserialize(&mut &data[..]).map_err(|_| error!(WalletError::ChargeNotOpen))?
    };
    let expected = Pubkey::create_program_address(
        &[
            CHARGE_SEED,
            charge.wallet.as_ref(),
            charge.reference.as_ref(),
            &[charge.bump],
        ],
        &crate::ID,
    )
    .map_err(|_| error!(WalletError::ChargeNotOpen))?;
    require_keys_eq!(expected, info.key(), WalletError::ChargeNotOpen);
    require!(info.is_writable, WalletError::InvalidActionAccount);
    Ok(charge)
}

/// The reference account of a charge instruction: the charge's own, read-only.
pub fn check_reference(info: &AccountInfo, charge: &Charge) -> Result<()> {
    require!(
        info.key() == charge.reference && !info.is_writable,
        WalletError::InvalidReference
    );
    Ok(())
}

/// What every payment of a charge must match exactly: amount, mint and the
/// destination token account (owned by the charging wallet, of that mint).
pub fn check_payment(
    charge: &Charge,
    amount: u64,
    mint: &Pubkey,
    destination: &TokenAccount,
) -> Result<()> {
    require!(
        amount == charge.amount && *mint == charge.mint && destination.mint == charge.mint,
        WalletError::ChargeMismatch
    );
    require!(destination.owner == charge.wallet, WalletError::ChargeMismatch);
    Ok(())
}

/// Creates the charge account (payer pays the rent) and returns what it holds.
#[allow(clippy::too_many_arguments)]
pub fn open_charge<'info>(
    payer: &AccountInfo<'info>,
    info: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    wallet: Pubkey,
    reference: Pubkey,
    mint: Pubkey,
    amount: u64,
    label_hash: [u8; 32],
    creator_kind: u8,
    creator: Pubkey,
    now: i64,
) -> Result<Charge> {
    require!(amount > 0, WalletError::ZeroAmount);
    let (pda, bump) = charge_pda(&wallet, &reference);
    require!(info.key() == pda, WalletError::InvalidActionAccount);
    create_pda(
        payer,
        info,
        system_program,
        8 + Charge::INIT_SPACE,
        &[CHARGE_SEED, wallet.as_ref(), reference.as_ref(), &[bump]],
    )?;
    let charge = Charge {
        version: CHARGE_VERSION,
        wallet,
        mint,
        amount,
        reference,
        label_hash,
        created_at: now,
        creator_kind,
        creator,
        rent_payer: payer.key(),
        bump,
    };
    let mut data = info.try_borrow_mut_data()?;
    let mut cursor: &mut [u8] = &mut data;
    charge.try_serialize(&mut cursor)?;
    Ok(charge)
}

/// Closes an account of this program, all its lamports to `to`.
pub fn close_account(info: &AccountInfo, to: &AccountInfo) -> Result<()> {
    let lamports = info.lamports();
    info.sub_lamports(lamports)?;
    to.add_lamports(lamports)?;
    info.assign(&anchor_lang::solana_program::system_program::ID);
    info.resize(0)?;
    Ok(())
}

/// Closes a charge, its rent back to `rent_payer` (which must be the one recorded).
pub fn close_charge(info: &AccountInfo, charge: &Charge, rent_payer: &AccountInfo) -> Result<()> {
    require!(
        rent_payer.key() == charge.rent_payer && rent_payer.is_writable,
        WalletError::WrongRentPayer
    );
    close_account(info, rent_payer)
}

impl AgentPolicy {
    /// An agent that may act now: not revoked, not expired.
    pub fn require_active(&self, now: i64) -> Result<()> {
        require!(!self.revoked, WalletError::AgentRevoked);
        require!(now <= self.expires_at, WalletError::AgentExpired);
        Ok(())
    }

    /// Every limit of an agent payment of `amount` of `mint` to `recipient`
    /// (the owner of the destination): active, allowlist, per-payment
    /// maximum, daily cap. Counts the amount. Returns (day index, spent today).
    pub fn authorize_payment(
        &mut self,
        now: i64,
        mint: &Pubkey,
        amount: u64,
        recipient: &Pubkey,
    ) -> Result<(i64, u64)> {
        require!(amount > 0, WalletError::ZeroAmount);
        self.require_active(now)?;
        require!(
            self.recipients.is_empty() || self.recipients.contains(recipient),
            WalletError::RecipientNotAllowed
        );
        let today = day_index(now);
        if self.day_index != today {
            self.day_index = today;
            for m in self.mints.iter_mut() {
                m.spent_today = 0;
            }
        }
        let allowance = self
            .mints
            .iter_mut()
            .find(|m| &m.mint == mint)
            .ok_or(WalletError::MintNotAllowed)?;
        require!(
            amount <= allowance.max_per_payment,
            WalletError::OverPerPaymentMax
        );
        let spent = allowance
            .spent_today
            .checked_add(amount)
            .ok_or(WalletError::Overflow)?;
        require!(spent <= allowance.daily_cap, WalletError::OverDailyCap);
        allowance.spent_today = spent;
        Ok((today, spent))
    }
}
