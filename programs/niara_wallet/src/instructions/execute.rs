use anchor_lang::{prelude::*, system_program};

use crate::{
    actions::{self, ActionCtx, WalletAction},
    error::WalletError,
    events::{AgentProposalExecuted, OwnerActionExecuted},
    state::*,
    webauthn::{execute_origin_payload_hash, execute_payload_hash, verify_owner_assertions, ClientDataJson},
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

/// `execute_proposal`: the same accounts as `execute`, plus the policy of the
/// agent that proposed the action (an approval link). The agent's key
/// (`origin`, the first argument) is part of the passkey challenge
/// (`execute_origin_payload_hash`).
#[derive(Accounts)]
#[instruction(origin: Pubkey)]
pub struct ExecuteProposal<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: as in `Execute`.
    #[account(mut)]
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: address-checked instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// The proposing agent's policy on this wallet: read only.
    #[account(
        seeds = [AGENT_SEED, wallet.key().as_ref(), origin.as_ref()],
        bump = agent_policy.bump,
        constraint = agent_policy.wallet == wallet.key() @ WalletError::InvalidAgent,
        constraint = agent_policy.agent == origin @ WalletError::InvalidAgent,
    )]
    pub agent_policy: Account<'info, AgentPolicy>,
}

pub fn execute_handler<'info>(
    ctx: Context<'info, Execute<'info>>,
    action: WalletAction,
    nonce: u64,
    expires_at: i64,
    client_data: Vec<ClientDataJson>,
) -> Result<()> {
    let a = ctx.accounts;
    run(
        OwnerAccounts {
            payer: a.payer.as_ref(),
            config: &a.config,
            wallet_info: a.wallet.as_ref(),
            instructions: a.instructions.as_ref(),
            system_program: a.system_program.as_ref(),
            remaining: ctx.remaining_accounts,
        },
        action,
        nonce,
        expires_at,
        client_data,
        None,
    )
}

pub fn execute_proposal_handler<'info>(
    ctx: Context<'info, ExecuteProposal<'info>>,
    origin: Pubkey,
    action: WalletAction,
    nonce: u64,
    expires_at: i64,
    client_data: Vec<ClientDataJson>,
) -> Result<()> {
    let a = ctx.accounts;
    let policy = &a.agent_policy;
    let now = Clock::get()?.unix_timestamp;
    policy.require_active(now)?;
    // What an agent may propose (as the app's approval links): a payment, or
    // a change of its own limits.
    let allowed = match &action {
        WalletAction::TransferSol { .. } | WalletAction::TransferToken { .. } => true,
        WalletAction::UpdateAgentLimits { agent, .. } => *agent == origin,
        _ => false,
    };
    require!(allowed, WalletError::ProposalNotAllowed);
    run(
        OwnerAccounts {
            payer: a.payer.as_ref(),
            config: &a.config,
            wallet_info: a.wallet.as_ref(),
            instructions: a.instructions.as_ref(),
            system_program: a.system_program.as_ref(),
            remaining: ctx.remaining_accounts,
        },
        action,
        nonce,
        expires_at,
        client_data,
        Some(origin),
    )
}

struct OwnerAccounts<'a, 'info> {
    payer: &'a AccountInfo<'info>,
    config: &'a Config,
    wallet_info: &'a AccountInfo<'info>,
    instructions: &'a AccountInfo<'info>,
    system_program: &'a AccountInfo<'info>,
    remaining: &'info [AccountInfo<'info>],
}

/// The owner path of `execute` and `execute_proposal`; `origin` is the
/// proposing agent, covered by the passkey challenge.
fn run<'a, 'info>(
    a: OwnerAccounts<'a, 'info>,
    action: WalletAction,
    nonce: u64,
    expires_at: i64,
    client_data: Vec<ClientDataJson>,
    origin: Option<Pubkey>,
) -> Result<()> {
    let wallet_info = a.wallet_info;
    let wallet_key = wallet_info.key();
    let now = Clock::get()?.unix_timestamp;
    let (mut wallet, smaller) = Wallet::load(wallet_info, now)?;
    require!(nonce == wallet.nonce, WalletError::BadNonce);
    require!(now <= expires_at, WalletError::Expired);

    let mut action_bytes = Vec::new();
    action.serialize(&mut action_bytes)?;
    let tag = a.config.chain_tag.as_bytes();
    let payload = match &origin {
        None => execute_payload_hash(tag, &crate::ID, &wallet_key, &action_bytes, nonce, expires_at),
        Some(agent) => {
            execute_origin_payload_hash(tag, &crate::ID, &wallet_key, agent, &action_bytes, nonce, expires_at)
        }
    };
    let signers = verify_owner_assertions(a.instructions, a.config, &wallet, &client_data, &payload)?;
    let approvals = signers.len() as u8;
    require!(
        approvals >= action.required_approvals(&wallet, now),
        WalletError::NotEnoughApprovals
    );
    // A transfer approved by fewer than `threshold` passkeys counts against
    // its asset's allowance over the last 24 hours; one approved by the
    // threshold does not.
    if approvals < wallet.threshold() {
        if let Some((mint, amount)) = action.transfer() {
            let mint = mint.copied();
            wallet.spend_allowance(mint.as_ref(), amount, now)?;
        }
    }

    // A wallet written in an older layout (before the approval policy, or
    // with UTC-day counters before W7j) is grown to the current size first
    // (the payer adds the rent), so actions see its final size.
    if smaller {
        grow_wallet(a.payer, wallet_info, a.system_program)?;
    }

    // Consume the nonce before running the action.
    wallet.nonce = wallet.nonce.checked_add(1).ok_or(WalletError::Overflow)?;

    let kind = action.kind();
    let mut action_ctx = ActionCtx {
        payer: a.payer,
        chain_tag: &a.config.chain_tag,
        wallet_info,
        wallet: &mut wallet,
        system_program: a.system_program,
        remaining: a.remaining,
        signers: &signers,
    };
    actions::run(&mut action_ctx, action)?;

    let mut data = wallet_info.try_borrow_mut_data()?;
    let mut cursor: &mut [u8] = &mut data;
    wallet.try_serialize(&mut cursor)?;

    emit!(OwnerActionExecuted { wallet: wallet_key, nonce, kind, approvals });
    if let Some(agent) = origin {
        emit!(AgentProposalExecuted { wallet: wallet_key, nonce, kind, agent });
    }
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
