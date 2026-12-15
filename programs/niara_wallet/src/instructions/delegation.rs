//! `expire_delegation` (spec §4): anyone ends a delegation whose expiry has
//! passed, or whose SPL delegation is already gone. SPL tokens have no expiry,
//! so this crank is what makes `expires_at` real: the wallet PDA signs the
//! token program's `revoke` (only if the recorded delegate is still the token
//! account's delegate) and the record is closed, its rent back to the
//! record's rent payer.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Revoke, TokenAccount, TokenInterface};

use crate::{
    charge::close_account,
    delegation::load_delegation,
    error::WalletError,
    events::DelegationRevoked,
    state::*,
};

#[event_cpi]
#[derive(Accounts)]
pub struct ExpireDelegation<'info> {
    /// CHECK: a `Delegation` record at its own PDA (`load_delegation`).
    #[account(mut)]
    pub delegation: UncheckedAccount<'info>,
    /// CHECK: loaded by `Wallet::load` (owner, discriminator, PDA seeds); must
    /// be the record's wallet. Signs the token program's revoke as the token
    /// account's owner. Read only.
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: must be the record's token account; may have been closed.
    #[account(mut)]
    pub token_account: UncheckedAccount<'info>,
    /// CHECK: must be the record's rent payer; receives the rent.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn expire_delegation_handler(ctx: Context<ExpireDelegation>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let record_info = ctx.accounts.delegation.to_account_info();
    let d = load_delegation(&record_info)?;
    let wallet_info = ctx.accounts.wallet.to_account_info();
    require_keys_eq!(wallet_info.key(), d.wallet, WalletError::DelegationMismatch);
    let (wallet, _) = Wallet::load(&wallet_info, now)?;
    let acct_info = ctx.accounts.token_account.to_account_info();
    require_keys_eq!(acct_info.key(), d.token_account, WalletError::DelegationMismatch);
    require!(
        ctx.accounts.rent_payer.key() == d.rent_payer,
        WalletError::WrongRentPayer
    );

    // Is the recorded delegate still the token account's delegate? Read by the
    // account's real owner, never by the token program passed in (a wrong one
    // must not make a live delegation look gone). A closed token account has
    // no delegate.
    let owner = *acct_info.owner;
    let still_delegated = (owner == anchor_spl::token::ID || owner == anchor_spl::token_2022::ID)
        && TokenAccount::try_deserialize(&mut &acct_info.try_borrow_data()?[..])
            .map(|a| a.delegate == Some(d.delegate).into())
            .unwrap_or(false);
    let program_key = ctx.accounts.token_program.key();
    if still_delegated {
        require_keys_eq!(program_key, owner, WalletError::InvalidActionAccount);
    }
    let expired = now > d.expires_at;
    require!(expired || !still_delegated, WalletError::DelegationStillValid);

    if still_delegated {
        let bump = [wallet.bump];
        let seeds: &[&[u8]] = &[WALLET_SEED, &wallet.id, &bump];
        token_interface::revoke(CpiContext::new_with_signer(
            program_key,
            Revoke {
                source: acct_info.clone(),
                authority: wallet_info.clone(),
            },
            &[seeds],
        ))?;
    }
    close_account(&record_info, &ctx.accounts.rent_payer.to_account_info())?;
    emit_cpi!(DelegationRevoked {
        wallet: d.wallet,
        delegation: record_info.key(),
        token_account: d.token_account,
        mint: d.mint,
        delegate: d.delegate,
        reason: if still_delegated { delegation_end::EXPIRED } else { delegation_end::STALE },
        at: now,
    });
    Ok(())
}
