use anchor_lang::prelude::*;

use crate::{error::WalletError, events::ConfigUpdated, program::NiaraWallet, state::*};

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = CONFIG_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    /// Only the program's upgrade authority may create the config.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ WalletError::InvalidProgramData
    )]
    pub program: Program<'info, NiaraWallet>,
    #[account(
        constraint = program_data.upgrade_authority_address == Some(admin.key())
            @ WalletError::InvalidProgramData
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

/// A config created when it held at most 4 pairs (`LEGACY_CONFIG_SPACE`)
/// grows here to `CONFIG_SPACE`, the admin paying the extra rent; its
/// fields, pairs included, are read as they are and kept unless replaced.
#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin,
        realloc = CONFIG_SPACE,
        realloc::payer = admin,
        realloc::zero = false
    )]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

pub fn validate_relying_parties(rps: &[RelyingParty]) -> Result<()> {
    require!(
        !rps.is_empty() && rps.len() <= MAX_RELYING_PARTIES,
        WalletError::InvalidRelyingParties
    );
    // Unique on the (rpIdHash, origin) PAIR: one origin may serve several
    // rpIds (an old and a new one during a migration), one rpId several
    // origins (web and native apps).
    for (i, rp) in rps.iter().enumerate() {
        require!(
            !rp.origin.is_empty()
                && rp.origin.len() <= MAX_ORIGIN_LEN
                && !rps[..i].iter().any(|o| o == rp),
            WalletError::InvalidRelyingParties
        );
    }
    Ok(())
}

pub fn validate_chain_tag(tag: &str) -> Result<()> {
    require!(
        !tag.is_empty()
            && tag.len() <= MAX_CHAIN_TAG_LEN
            && tag.bytes().all(|b| b.is_ascii_graphic()),
        WalletError::InvalidChainTag
    );
    Ok(())
}

pub fn init_config_handler(
    ctx: Context<InitConfig>,
    chain_tag: String,
    relying_parties: Vec<RelyingParty>,
) -> Result<()> {
    validate_chain_tag(&chain_tag)?;
    validate_relying_parties(&relying_parties)?;
    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.chain_tag = chain_tag.clone();
    config.relying_parties = relying_parties.clone();
    config.bump = ctx.bumps.config;
    emit!(ConfigUpdated { admin: config.admin, chain_tag, relying_parties });
    Ok(())
}

pub fn update_config_handler(
    ctx: Context<UpdateConfig>,
    relying_parties: Vec<RelyingParty>,
    new_admin: Pubkey,
) -> Result<()> {
    validate_relying_parties(&relying_parties)?;
    let config = &mut ctx.accounts.config;
    config.admin = new_admin;
    config.relying_parties = relying_parties.clone();
    emit!(ConfigUpdated { admin: new_admin, chain_tag: config.chain_tag.clone(), relying_parties });
    Ok(())
}
