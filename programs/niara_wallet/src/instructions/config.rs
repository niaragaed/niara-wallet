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

pub fn validate_origins(origins: &[String]) -> Result<()> {
    require!(
        !origins.is_empty() && origins.len() <= MAX_ORIGINS,
        WalletError::InvalidOrigins
    );
    for (i, o) in origins.iter().enumerate() {
        require!(
            !o.is_empty() && o.len() <= MAX_ORIGIN_LEN && !origins[..i].contains(o),
            WalletError::InvalidOrigins
        );
    }
    Ok(())
}

pub fn init_config_handler(ctx: Context<InitConfig>, rp_id_hash: [u8; 32], origins: Vec<String>) -> Result<()> {
    validate_origins(&origins)?;
    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.rp_id_hash = rp_id_hash;
    config.origins = origins.clone();
    config.bump = ctx.bumps.config;
    emit!(ConfigUpdated { admin: config.admin, rp_id_hash, origins });
    Ok(())
}

pub fn update_config_handler(
    ctx: Context<UpdateConfig>,
    rp_id_hash: [u8; 32],
    origins: Vec<String>,
    new_admin: Pubkey,
) -> Result<()> {
    validate_origins(&origins)?;
    let config = &mut ctx.accounts.config;
    config.admin = new_admin;
    config.rp_id_hash = rp_id_hash;
    config.origins = origins.clone();
    emit!(ConfigUpdated { admin: new_admin, rp_id_hash, origins });
    Ok(())
}
