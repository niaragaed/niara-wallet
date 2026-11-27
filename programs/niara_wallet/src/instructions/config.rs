use anchor_lang::prelude::*;

use crate::{error::WalletError, events::ConfigUpdated, program::NiaraWallet, state::*};

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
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

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

pub fn validate_relying_parties(rps: &[RelyingParty]) -> Result<()> {
    require!(
        !rps.is_empty() && rps.len() <= MAX_RELYING_PARTIES,
        WalletError::InvalidRelyingParties
    );
    for (i, rp) in rps.iter().enumerate() {
        require!(
            !rp.origin.is_empty()
                && rp.origin.len() <= MAX_ORIGIN_LEN
                && !rps[..i].iter().any(|o| o.origin == rp.origin),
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
