//! SPL delegation for in-ecosystem settlement (spec §4, D3; scope §15.3).
//!
//! A wallet may delegate tokens only to a settlement authority of Exchange,
//! Register or SME, listed here per cluster. The list is compiled into the
//! program: no admin can extend it, and changing it needs a program upgrade
//! (behind the multisig and timelock once D1 is in place). Every delegation
//! has an amount and an expiry, kept in a `Delegation` record; the token
//! program has no expiry, so `expire_delegation` (anyone) revokes the delegate
//! once `expires_at` has passed.

use anchor_lang::prelude::*;

use crate::{error::WalletError, state::*};

/// Devnet ("solana:devnet") settlement authorities.
const DEVNET_DELEGATES: &[Pubkey] = &[
    // Solana Exchange: vault authority (settlement of exchange orders).
    pubkey!("84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U"),
    // Register: none yet. SME: none yet.
];

/// The settlement authorities a wallet may delegate to on the cluster of
/// `chain_tag` (the config's, fixed at init). Any other cluster: none.
pub fn allowed_delegates(chain_tag: &str) -> &'static [Pubkey] {
    match chain_tag {
        "solana:devnet" => DEVNET_DELEGATES,
        _ => &[],
    }
}

pub fn is_allowed_delegate(chain_tag: &str, delegate: &Pubkey) -> bool {
    allowed_delegates(chain_tag).contains(delegate)
}

pub fn delegation_pda(wallet: &Pubkey, mint: &Pubkey, delegate: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[DELEGATION_SEED, wallet.as_ref(), mint.as_ref(), delegate.as_ref()],
        &crate::ID,
    )
}

/// `expires_at` is in the future and at most `MAX_DELEGATION_SECS` away.
pub fn check_expiry(expires_at: i64, now: i64) -> Result<()> {
    require!(
        expires_at > now && expires_at <= now.saturating_add(MAX_DELEGATION_SECS),
        WalletError::InvalidDelegationExpiry
    );
    Ok(())
}

/// Reads a delegation record: owned by this program, a `Delegation`, at its
/// own PDA, writable.
pub fn load_delegation(info: &AccountInfo) -> Result<Delegation> {
    require!(
        info.owner == &crate::ID && !info.data_is_empty() && info.is_writable,
        WalletError::DelegationMismatch
    );
    let d = {
        let data = info.try_borrow_data()?;
        Delegation::try_deserialize(&mut &data[..]).map_err(|_| error!(WalletError::DelegationMismatch))?
    };
    let expected = Pubkey::create_program_address(
        &[
            DELEGATION_SEED,
            d.wallet.as_ref(),
            d.mint.as_ref(),
            d.delegate.as_ref(),
            &[d.bump],
        ],
        &crate::ID,
    )
    .map_err(|_| error!(WalletError::DelegationMismatch))?;
    require_keys_eq!(expected, info.key(), WalletError::DelegationMismatch);
    Ok(d)
}
