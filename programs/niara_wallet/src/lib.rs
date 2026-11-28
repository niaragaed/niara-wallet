//! Niara Wallet: a non-custodial Solana smart wallet (testnet only).
//!
//! - Owners authorize actions with passkeys (WebAuthn, P-256) through the
//!   secp256r1 precompile; there is no seed phrase and no key share.
//! - AI agents pay with their own ed25519 key, within on-chain limits.
//! - A fee relayer may pay fees and rent; it never gets any authority.

use anchor_lang::prelude::*;

pub mod actions;
pub mod error;
pub mod events;
pub mod instructions;
pub mod state;
pub mod webauthn;

pub use actions::WalletAction;
pub use instructions::*;
pub use state::*;
pub use webauthn::ClientDataJson;

declare_id!("62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA");

#[program]
pub mod niara_wallet {
    use super::*;

    /// Upgrade authority only: the chain tag (fixed afterwards) and the
    /// accepted (rpIdHash, origin) pairs.
    pub fn init_config(
        ctx: Context<InitConfig>,
        chain_tag: String,
        relying_parties: Vec<RelyingParty>,
    ) -> Result<()> {
        instructions::config::init_config_handler(ctx, chain_tag, relying_parties)
    }

    /// Admin only: replace the pairs and/or hand over the admin role. The
    /// chain tag cannot change.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        relying_parties: Vec<RelyingParty>,
        new_admin: Pubkey,
    ) -> Result<()> {
        instructions::config::update_config_handler(ctx, relying_parties, new_admin)
    }

    /// Any fee payer can create a wallet for a passkey public key.
    pub fn create_wallet(
        ctx: Context<CreateWallet>,
        pubkey: [u8; 33],
        credential_id_hash: [u8; 32],
    ) -> Result<()> {
        instructions::create_wallet::create_wallet_handler(ctx, pubkey, credential_id_hash)
    }

    /// Owner path: authorized only by one secp256r1 precompile instruction
    /// in the same transaction carrying 1..=4 passkey signatures, one per
    /// `client_data` entry (see `webauthn::verify_owner_assertions`).
    /// Protected actions need the wallet's approval threshold of distinct
    /// passkeys (see `WalletAction::required_approvals`).
    pub fn execute<'info>(
        ctx: Context<'info, Execute<'info>>,
        action: WalletAction,
        nonce: u64,
        expires_at: i64,
        client_data: Vec<ClientDataJson>,
    ) -> Result<()> {
        instructions::execute::execute_handler(ctx, action, nonce, expires_at, client_data)
    }

    /// Agent path: token transfer within the agent's on-chain policy.
    pub fn agent_transfer(
        ctx: Context<AgentTransfer>,
        amount: u64,
        recipient: Pubkey,
    ) -> Result<()> {
        instructions::agent_transfer::agent_transfer_handler(ctx, amount, recipient)
    }
}
