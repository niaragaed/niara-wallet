use anchor_lang::prelude::*;

use crate::{
    actions::{self, ActionCtx, WalletAction},
    error::WalletError,
    events::OwnerActionExecuted,
    state::*,
    webauthn::{execute_payload_hash, verify_owner_assertion, WebAuthnAssertion},
};

#[derive(Accounts)]
pub struct Execute<'info> {
    /// Fee payer / relayer: pays fees and any rent, has no authority.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [WALLET_SEED, &wallet.id], bump = wallet.bump)]
    pub wallet: Account<'info, Wallet>,
    /// CHECK: address-checked instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn execute_handler<'info>(
    ctx: Context<'info, Execute<'info>>,
    action: WalletAction,
    nonce: u64,
    expires_at: i64,
    webauthn: WebAuthnAssertion,
) -> Result<()> {
    let wallet_key = ctx.accounts.wallet.key();
    require!(nonce == ctx.accounts.wallet.nonce, WalletError::BadNonce);
    require!(
        Clock::get()?.unix_timestamp <= expires_at,
        WalletError::Expired
    );

    let mut action_bytes = Vec::new();
    action.serialize(&mut action_bytes)?;
    let payload = execute_payload_hash(
        ctx.accounts.config.chain_tag.as_bytes(),
        &crate::ID,
        &wallet_key,
        &action_bytes,
        nonce,
        expires_at,
    );
    verify_owner_assertion(
        &ctx.accounts.instructions,
        &ctx.accounts.config,
        &ctx.accounts.wallet,
        &webauthn,
        &payload,
    )?;

    // Consume the nonce before running the action.
    let wallet = &mut ctx.accounts.wallet;
    wallet.nonce = wallet.nonce.checked_add(1).ok_or(WalletError::Overflow)?;

    let kind = action.kind();
    let wallet_info = wallet.to_account_info();
    let mut action_ctx = ActionCtx {
        payer: ctx.accounts.payer.as_ref(),
        wallet_info: &wallet_info,
        wallet,
        system_program: ctx.accounts.system_program.as_ref(),
        remaining: ctx.remaining_accounts,
    };
    actions::run(&mut action_ctx, action)?;

    emit!(OwnerActionExecuted { wallet: wallet_key, nonce, kind });
    Ok(())
}
