//! Charge instructions outside the owner path (spec §15.6):
//! - `create_charge` / `revoke_charge` by an active agent of the wallet or by
//!   a charges session key (P-256, verified through the secp256r1 precompile);
//! - `pay_charge` by any payer that signs;
//! - `agent_pay_charge` by a Niara wallet's agent, within its limits;
//! - `close_charge_session` by anyone once a session is no longer valid.
//! The owner creates, revokes and pays through `execute` (actions.rs).

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::{
    charge::{
        check_mint, check_payment, check_reference, close_account, close_charge,
        load_charge, open_charge, session_pda,
    },
    error::WalletError,
    events::{ChargeCreated, ChargePaid, ChargeRevoked},
    state::*,
    webauthn::{session_payload_hash, verify_session_signature, SESSION_OP_CREATE, SESSION_OP_REVOKE},
};

/// Who authorizes a create or revoke outside the owner path.
enum ChargeAuthority {
    Agent(AgentPolicy),
    Session(ChargeSession),
}

/// Reads `authority` as an AgentPolicy or a ChargeSession of `wallet`, at
/// its own PDA. An agent must be `signer`, active now; a session must be
/// unexpired and its opening device still on the wallet.
fn load_authority(
    authority: &AccountInfo,
    wallet_key: &Pubkey,
    wallet: &Wallet,
    signer: &Pubkey,
    now: i64,
) -> Result<ChargeAuthority> {
    require!(
        authority.owner == &crate::ID && authority.data.borrow().len() >= 8,
        WalletError::InvalidChargeAuthority
    );
    let disc: [u8; 8] = authority.data.borrow()[..8].try_into().unwrap();
    if disc == AgentPolicy::DISCRIMINATOR {
        let policy = AgentPolicy::try_deserialize(&mut &authority.data.borrow()[..])
            .map_err(|_| error!(WalletError::InvalidChargeAuthority))?;
        let pda = Pubkey::create_program_address(
            &[AGENT_SEED, wallet_key.as_ref(), policy.agent.as_ref(), &[policy.bump]],
            &crate::ID,
        )
        .map_err(|_| error!(WalletError::InvalidChargeAuthority))?;
        require!(
            pda == authority.key() && policy.wallet == *wallet_key,
            WalletError::InvalidChargeAuthority
        );
        require_keys_eq!(policy.agent, *signer, WalletError::InvalidAgent);
        policy.require_active(now)?;
        Ok(ChargeAuthority::Agent(policy))
    } else if disc == ChargeSession::DISCRIMINATOR {
        let session = ChargeSession::try_deserialize(&mut &authority.data.borrow()[..])
            .map_err(|_| error!(WalletError::InvalidChargeAuthority))?;
        require!(
            session_pda(wallet_key, &session.session_key).0 == authority.key()
                && session.wallet == *wallet_key,
            WalletError::InvalidChargeAuthority
        );
        require!(now <= session.expires_at, WalletError::SessionExpired);
        require!(
            wallet.has_passkey(&session.passkey),
            WalletError::SessionDeviceRemoved
        );
        require!(authority.is_writable, WalletError::InvalidChargeAuthority);
        Ok(ChargeAuthority::Session(session))
    } else {
        err!(WalletError::InvalidChargeAuthority)
    }
}

/// The session path: checks the session key's signature over `op` | `body`
/// at the session's current nonce, then consumes the nonce.
fn use_session(
    authority: &AccountInfo,
    mut session: ChargeSession,
    config: &Config,
    instructions: &AccountInfo,
    op: u8,
    body: &[u8],
) -> Result<()> {
    let payload = session_payload_hash(
        config.chain_tag.as_bytes(),
        &crate::ID,
        &session.wallet,
        &session.session_key,
        session.nonce,
        op,
        body,
    );
    verify_session_signature(instructions, &session.session_key, &payload)?;
    session.nonce = session.nonce.checked_add(1).ok_or(WalletError::Overflow)?;
    let mut data = authority.try_borrow_mut_data()?;
    let mut cursor: &mut [u8] = &mut data;
    session.try_serialize(&mut cursor)
}

// ---------------------------------------------------------------- create

#[event_cpi]
#[derive(Accounts)]
pub struct CreateCharge<'info> {
    /// Pays the rent and becomes the charge's `rent_payer`.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Agent mode: the agent. Session mode: must be `payer`.
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: loaded by `Wallet::load` (owner, discriminator, PDA seeds). Read only.
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: an AgentPolicy or a ChargeSession of `wallet` (`load_authority`).
    #[account(mut)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: created here at its PDA (`open_charge`).
    #[account(mut)]
    pub charge: UncheckedAccount<'info>,
    /// CHECK: a mint of SPL Token or Token-2022 (`check_mint`).
    pub mint: UncheckedAccount<'info>,
    /// CHECK: Solana Pay reference; only its address is used (read-only marker).
    #[account(constraint = !reference.is_writable @ WalletError::InvalidReference)]
    pub reference: UncheckedAccount<'info>,
    /// CHECK: address-checked instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn create_charge_handler(ctx: Context<CreateCharge>, amount: u64, label_hash: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let wallet_info = ctx.accounts.wallet.to_account_info();
    let (wallet, _) = Wallet::load(&wallet_info, now)?;
    let wallet_key = wallet_info.key();
    let signer = ctx.accounts.signer.key();
    let mint = ctx.accounts.mint.key();
    let reference = ctx.accounts.reference.key();
    check_mint(&ctx.accounts.mint)?;
    let authority = ctx.accounts.authority.to_account_info();

    let (creator_kind, creator) = match load_authority(&authority, &wallet_key, &wallet, &signer, now)? {
        ChargeAuthority::Agent(policy) => (charge_by::AGENT, policy.agent),
        ChargeAuthority::Session(session) => {
            require_keys_eq!(signer, ctx.accounts.payer.key(), WalletError::InvalidChargeAuthority);
            let mut body = Vec::with_capacity(32 + 32 + 8 + 32);
            body.extend_from_slice(reference.as_ref());
            body.extend_from_slice(mint.as_ref());
            body.extend_from_slice(&amount.to_le_bytes());
            body.extend_from_slice(&label_hash);
            use_session(
                &authority,
                session,
                &ctx.accounts.config,
                &ctx.accounts.instructions,
                SESSION_OP_CREATE,
                &body,
            )?;
            (charge_by::SESSION, authority.key())
        }
    };

    let charge_info = ctx.accounts.charge.to_account_info();
    open_charge(
        ctx.accounts.payer.as_ref(),
        &charge_info,
        ctx.accounts.system_program.as_ref(),
        wallet_key,
        reference,
        mint,
        amount,
        label_hash,
        creator_kind,
        creator,
        now,
    )?;
    emit_cpi!(ChargeCreated {
        charge: charge_info.key(),
        wallet: wallet_key,
        reference,
        mint,
        amount,
        label_hash,
        creator_kind,
        creator,
        created_at: now,
    });
    Ok(())
}

// ---------------------------------------------------------------- revoke

#[event_cpi]
#[derive(Accounts)]
pub struct RevokeCharge<'info> {
    /// Agent mode: the agent that created the charge. Session mode: any signer.
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: loaded by `Wallet::load`. Read only.
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: an AgentPolicy or a ChargeSession of `wallet` (`load_authority`).
    #[account(mut)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: an open charge of `wallet` (`load_charge`).
    #[account(mut)]
    pub charge: UncheckedAccount<'info>,
    /// CHECK: must be the charge's `rent_payer` (`close_charge`).
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: the charge's reference, read-only (`check_reference`).
    pub reference: UncheckedAccount<'info>,
    /// CHECK: address-checked instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

pub fn revoke_charge_handler(ctx: Context<RevokeCharge>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let wallet_info = ctx.accounts.wallet.to_account_info();
    let (wallet, _) = Wallet::load(&wallet_info, now)?;
    let wallet_key = wallet_info.key();
    let charge_info = ctx.accounts.charge.to_account_info();
    let c = load_charge(&charge_info)?;
    require_keys_eq!(c.wallet, wallet_key, WalletError::InvalidActionAccount);
    check_reference(&ctx.accounts.reference, &c)?;
    let signer = ctx.accounts.signer.key();
    let authority = ctx.accounts.authority.to_account_info();

    let (by_kind, by) = match load_authority(&authority, &wallet_key, &wallet, &signer, now)? {
        ChargeAuthority::Agent(policy) => {
            require!(
                c.creator_kind == charge_by::AGENT && c.creator == policy.agent,
                WalletError::NotChargeCreator
            );
            (charge_by::AGENT, policy.agent)
        }
        ChargeAuthority::Session(session) => {
            use_session(
                &authority,
                session,
                &ctx.accounts.config,
                &ctx.accounts.instructions,
                SESSION_OP_REVOKE,
                c.reference.as_ref(),
            )?;
            (charge_by::SESSION, authority.key())
        }
    };

    close_charge(&charge_info, &c, &ctx.accounts.rent_payer)?;
    emit_cpi!(ChargeRevoked {
        charge: charge_info.key(),
        wallet: wallet_key,
        reference: c.reference,
        mint: c.mint,
        amount: c.amount,
        label_hash: c.label_hash,
        by_kind,
        by,
        revoked_at: now,
    });
    Ok(())
}

// ---------------------------------------------------------------- pay

#[event_cpi]
#[derive(Accounts)]
pub struct PayCharge<'info> {
    /// Any wallet that signs: the authority of `source`. It may also pay the fee.
    pub payer: Signer<'info>,
    /// CHECK: an open charge (`load_charge`); closed here.
    #[account(mut)]
    pub charge: UncheckedAccount<'info>,
    /// CHECK: must be the charge's `rent_payer` (`close_charge`).
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = payer,
        token::token_program = token_program,
    )]
    pub source: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::token_program = token_program)]
    pub destination: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: the charge's reference, read-only (`check_reference`).
    pub reference: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn pay_charge_handler(ctx: Context<PayCharge>, amount: u64) -> Result<()> {
    let charge_info = ctx.accounts.charge.to_account_info();
    let c = load_charge(&charge_info)?;
    check_reference(&ctx.accounts.reference, &c)?;
    check_payment(&c, amount, &ctx.accounts.mint.key(), &ctx.accounts.destination)?;
    require!(
        ctx.accounts.source.key() != ctx.accounts.destination.key(),
        WalletError::SelfTransfer
    );
    token_interface::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.source.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.payer.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;
    close_charge(&charge_info, &c, &ctx.accounts.rent_payer)?;
    emit_cpi!(ChargePaid {
        charge: charge_info.key(),
        wallet: c.wallet,
        reference: c.reference,
        mint: c.mint,
        amount,
        label_hash: c.label_hash,
        payer: ctx.accounts.payer.key(),
        source: ctx.accounts.source.key(),
        destination: ctx.accounts.destination.key(),
        path: pay_path::DIRECT,
        created_at: c.created_at,
        paid_at: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

// ---------------------------------------------------------------- agent pay

#[event_cpi]
#[derive(Accounts)]
pub struct AgentPayCharge<'info> {
    /// The agent's own ed25519 key. It may also pay the fee.
    pub agent: Signer<'info>,
    /// CHECK: loaded by `Wallet::load`. The paying wallet. Read only.
    pub wallet: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [AGENT_SEED, wallet.key().as_ref(), agent.key().as_ref()],
        bump = policy.bump,
        has_one = wallet,
        has_one = agent,
    )]
    pub policy: Account<'info, AgentPolicy>,
    /// CHECK: an open charge (`load_charge`); closed here.
    #[account(mut)]
    pub charge: UncheckedAccount<'info>,
    /// CHECK: must be the charge's `rent_payer` (`close_charge`).
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = wallet,
        token::token_program = token_program,
    )]
    pub source: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::token_program = token_program)]
    pub destination: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: the charge's reference, read-only (`check_reference`).
    pub reference: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn agent_pay_charge_handler(ctx: Context<AgentPayCharge>, amount: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let charge_info = ctx.accounts.charge.to_account_info();
    let c = load_charge(&charge_info)?;
    check_reference(&ctx.accounts.reference, &c)?;
    check_payment(&c, amount, &ctx.accounts.mint.key(), &ctx.accounts.destination)?;
    let wallet_info = ctx.accounts.wallet.to_account_info();
    require!(c.wallet != wallet_info.key(), WalletError::SelfTransfer);
    ctx.accounts
        .policy
        .authorize_payment(now, &c.mint, amount, &c.wallet)?;

    let (wallet, _) = Wallet::load(&wallet_info, now)?;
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
    close_charge(&charge_info, &c, &ctx.accounts.rent_payer)?;
    emit_cpi!(ChargePaid {
        charge: charge_info.key(),
        wallet: c.wallet,
        reference: c.reference,
        mint: c.mint,
        amount,
        label_hash: c.label_hash,
        payer: wallet_info.key(),
        source: ctx.accounts.source.key(),
        destination: ctx.accounts.destination.key(),
        path: pay_path::AGENT,
        created_at: c.created_at,
        paid_at: now,
    });
    Ok(())
}

// ---------------------------------------------------------------- session close

#[derive(Accounts)]
pub struct CloseChargeSession<'info> {
    /// CHECK: a ChargeSession at its own PDA (checked in the handler).
    #[account(mut)]
    pub session: UncheckedAccount<'info>,
    /// CHECK: loaded by `Wallet::load`. Read only.
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: must be the session's `rent_payer`.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
}

/// Anyone may close a session that can no longer be used: expired, or its
/// opening device removed from the wallet. The rent goes back to its payer.
pub fn close_charge_session_handler(ctx: Context<CloseChargeSession>) -> Result<()> {
    let info = ctx.accounts.session.to_account_info();
    require!(
        info.owner == &crate::ID && !info.data_is_empty(),
        WalletError::InvalidChargeAuthority
    );
    let session = ChargeSession::try_deserialize(&mut &info.data.borrow()[..])
        .map_err(|_| error!(WalletError::InvalidChargeAuthority))?;
    let wallet_info = ctx.accounts.wallet.to_account_info();
    require!(
        session.wallet == wallet_info.key()
            && session_pda(&session.wallet, &session.session_key).0 == info.key(),
        WalletError::InvalidChargeAuthority
    );
    let now = Clock::get()?.unix_timestamp;
    let (wallet, _) = Wallet::load(&wallet_info, now)?;
    require!(
        now > session.expires_at || !wallet.has_passkey(&session.passkey),
        WalletError::SessionStillValid
    );
    require_keys_eq!(
        ctx.accounts.rent_payer.key(),
        session.rent_payer,
        WalletError::WrongRentPayer
    );
    close_account(&info, &ctx.accounts.rent_payer)
}

