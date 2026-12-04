use anchor_lang::{prelude::*, system_program};

use crate::{
    actions::{self, ActionCtx, WalletAction},
    error::WalletError,
    events::OwnerActionExecuted,
    state::*,
    webauthn::{execute_payload_hash, verify_owner_assertions, ClientDataJson},
};

#[derive(Accounts)]
pub struct Execute<'info> {
    /// Fee payer / relayer: pays fees and any rent, has no authority.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: loaded by `Wallet::load` (owner, discriminator, PDA seeds; both
    /// account layouts) and written back at the end of the handler.
    #[account(mut)]
    pub wallet: UncheckedAccount<'info>,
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
    client_data: Vec<ClientDataJson>,
) -> Result<()> {
    let wallet_info: &AccountInfo<'info> = ctx.accounts.wallet.as_ref();
    let wallet_key = wallet_info.key();
    let (mut wallet, legacy) = Wallet::load(wallet_info)?;
    require!(nonce == wallet.nonce, WalletError::BadNonce);
    let now = Clock::get()?.unix_timestamp;
    require!(now <= expires_at, WalletError::Expired);
    wallet.roll_day(day_index(now));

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
    let signers = verify_owner_assertions(
        &ctx.accounts.instructions,
        &ctx.accounts.config,
        &wallet,
        &client_data,
        &payload,
    )?;
    let approvals = signers.len() as u8;
    require!(
        approvals >= action.required_approvals(&wallet),
        WalletError::NotEnoughApprovals
    );
    // A transfer approved by fewer than `threshold` passkeys counts against
    // today's allowance of its asset; one approved by the threshold does not.
    if approvals < wallet.threshold() {
        if let Some((mint, amount)) = action.transfer() {
            let mint = mint.copied();
            wallet.spend_allowance(mint.as_ref(), amount)?;
        }
    }

    // A wallet created before the approval policy is grown to the current
    // size first (the payer adds the rent), so actions see its final size.
    if legacy {
        grow_wallet(
            ctx.accounts.payer.as_ref(),
            wallet_info,
            ctx.accounts.system_program.as_ref(),
        )?;
    }

    // Consume the nonce before running the action.
    wallet.nonce = wallet.nonce.checked_add(1).ok_or(WalletError::Overflow)?;

    let kind = action.kind();
    let mut action_ctx = ActionCtx {
        payer: ctx.accounts.payer.as_ref(),
        chain_tag: &ctx.accounts.config.chain_tag,
        wallet_info,
        wallet: &mut wallet,
        system_program: ctx.accounts.system_program.as_ref(),
        remaining: ctx.remaining_accounts,
        signers: &signers,
    };
    actions::run(&mut action_ctx, action)?;

    let mut data = wallet_info.try_borrow_mut_data()?;
    let mut cursor: &mut [u8] = &mut data;
    wallet.try_serialize(&mut cursor)?;

    emit!(OwnerActionExecuted { wallet: wallet_key, nonce, kind, approvals });
    Ok(())
}

fn grow_wallet<'info>(
    payer: &AccountInfo<'info>,
    wallet: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
) -> Result<()> {
    // The payer adds exactly the extra rent, so the wallet's spendable SOL
    // is the same before and after.
    let rent = Rent::get()?;
    let missing = rent
        .minimum_balance(WALLET_SPACE)
        .saturating_sub(rent.minimum_balance(wallet.data_len()));
    if missing > 0 {
        system_program::transfer(
            CpiContext::new(
                system.key(),
                system_program::Transfer { from: payer.clone(), to: wallet.clone() },
            ),
            missing,
        )?;
    }
    wallet.resize(WALLET_SPACE)?;
    Ok(())
}
