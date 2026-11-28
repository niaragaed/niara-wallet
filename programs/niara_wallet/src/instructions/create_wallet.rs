use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;

use crate::{actions::validate_passkey, events::WalletCreated, state::*};

pub fn wallet_id(pubkey: &[u8; P256_COMPRESSED_LEN]) -> [u8; 32] {
    hash(pubkey).to_bytes()
}

#[derive(Accounts)]
#[instruction(pubkey: [u8; 33])]
pub struct CreateWallet<'info> {
    /// Any fee payer (e.g. the Niara relayer). Pays rent; gets no authority.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init,
        payer = payer,
        space = WALLET_SPACE,
        seeds = [WALLET_SEED, &wallet_id(&pubkey)],
        bump
    )]
    pub wallet: Account<'info, Wallet>,
    pub system_program: Program<'info, System>,
}

pub fn create_wallet_handler(
    ctx: Context<CreateWallet>,
    pubkey: [u8; 33],
    credential_id_hash: [u8; 32],
) -> Result<()> {
    validate_passkey(&pubkey)?;
    let wallet = &mut ctx.accounts.wallet;
    wallet.id = wallet_id(&pubkey);
    wallet.passkeys = vec![Passkey { pubkey, credential_id_hash }];
    wallet.nonce = 0;
    wallet.bump = ctx.bumps.wallet;
    wallet.approval_threshold = 1;
    wallet.day_index = 0;
    wallet.sol_daily_allowance = 0;
    wallet.sol_spent_today = 0;
    wallet.allowances = Vec::new();
    emit!(WalletCreated { wallet: wallet.key(), passkey: pubkey });
    Ok(())
}
