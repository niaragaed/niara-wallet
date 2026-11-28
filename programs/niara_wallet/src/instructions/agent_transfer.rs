use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::{error::WalletError, events::AgentTransfer as AgentTransferEvent, state::*};

#[event_cpi]
#[derive(Accounts)]
pub struct AgentTransfer<'info> {
    /// The agent's own ed25519 key. It may also pay the fee.
    pub agent: Signer<'info>,
    /// CHECK: loaded by `Wallet::load` (owner, discriminator, PDA seeds; both
    /// account layouts). Read only.
    pub wallet: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [AGENT_SEED, wallet.key().as_ref(), agent.key().as_ref()],
        bump = policy.bump,
        has_one = wallet,
        has_one = agent,
    )]
    pub policy: Account<'info, AgentPolicy>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = wallet,
        token::token_program = token_program,
    )]
    pub source: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
    )]
    pub destination: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: Solana Pay reference; only its address is used (read-only marker).
    #[account(constraint = !reference.is_writable @ WalletError::InvalidReference)]
    pub reference: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn agent_transfer_handler(ctx: Context<AgentTransfer>, amount: u64, recipient: Pubkey) -> Result<()> {
    require!(amount > 0, WalletError::ZeroAmount);
    let now = Clock::get()?.unix_timestamp;
    let mint_key = ctx.accounts.mint.key();
    let policy = &mut ctx.accounts.policy;

    require!(!policy.revoked, WalletError::AgentRevoked);
    require!(now <= policy.expires_at, WalletError::AgentExpired);
    require!(
        ctx.accounts.destination.owner == recipient,
        WalletError::RecipientMismatch
    );
    require!(
        ctx.accounts.source.key() != ctx.accounts.destination.key(),
        WalletError::SelfTransfer
    );
    require!(
        policy.recipients.is_empty() || policy.recipients.contains(&recipient),
        WalletError::RecipientNotAllowed
    );

    let today = day_index(now);
    if policy.day_index != today {
        policy.day_index = today;
        for m in policy.mints.iter_mut() {
            m.spent_today = 0;
        }
    }
    let allowance = policy
        .mints
        .iter_mut()
        .find(|m| m.mint == mint_key)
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

    let wallet_info = ctx.accounts.wallet.to_account_info();
    let (wallet, _) = Wallet::load(&wallet_info)?;
    let bump = [wallet.bump];
    let seeds: &[&[u8]] = &[WALLET_SEED, &wallet.id, &bump];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.source.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: wallet_info.clone(),
            },
            &[seeds],
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;

    emit_cpi!(AgentTransferEvent {
        wallet: wallet_info.key(),
        agent: ctx.accounts.agent.key(),
        mint: mint_key,
        amount,
        recipient,
        reference: ctx.accounts.reference.key(),
        day_index: today,
        spent_today: spent,
    });
    Ok(())
}
