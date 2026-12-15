//! Niara Wallet: a non-custodial Solana smart wallet (testnet only).
//!
//! - Owners authorize actions with passkeys (WebAuthn, P-256) through the
//!   secp256r1 precompile; there is no seed phrase and no key share.
//! - AI agents pay with their own ed25519 key, within on-chain limits.
//! - A fee relayer may pay fees and rent; it never gets any authority.

use anchor_lang::prelude::*;

pub mod actions;
pub mod alias_rules;
pub mod charge;
pub mod delegation;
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
    /// chain tag cannot change. A config created with room for 4 pairs grows
    /// to room for `MAX_RELYING_PARTIES` here, the admin paying the rent.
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

    /// Owner path for an action an agent proposed (approval link): as
    /// `execute`, with the agent's key (`origin`) in the passkey challenge; the agent
    /// must be active on this wallet, and may only propose a payment or a
    /// change of its own limits. Emits `AgentProposalExecuted`.
    pub fn execute_proposal<'info>(
        ctx: Context<'info, ExecuteProposal<'info>>,
        origin: Pubkey,
        action: WalletAction,
        nonce: u64,
        expires_at: i64,
        client_data: Vec<ClientDataJson>,
    ) -> Result<()> {
        instructions::execute::execute_proposal_handler(ctx, origin, action, nonce, expires_at, client_data)
    }

    /// Agent path: token transfer within the agent's on-chain policy.
    pub fn agent_transfer(
        ctx: Context<AgentTransfer>,
        amount: u64,
        recipient: Pubkey,
    ) -> Result<()> {
        instructions::agent_transfer::agent_transfer_handler(ctx, amount, recipient)
    }

    /// Opens a charge to `wallet` for `amount` of `mint`, authorized by an
    /// active agent of the wallet (signer) or a charges session key (one
    /// secp256r1 signature in the transaction). The owner uses `execute`.
    pub fn create_charge(ctx: Context<CreateCharge>, amount: u64, label_hash: [u8; 32]) -> Result<()> {
        instructions::charges::create_charge_handler(ctx, amount, label_hash)
    }

    /// Closes an open charge: the agent that created it, or a charges
    /// session key. Rent back to the charge's rent payer.
    pub fn revoke_charge(ctx: Context<RevokeCharge>) -> Result<()> {
        instructions::charges::revoke_charge_handler(ctx)
    }

    /// Any signer pays an open charge exactly (amount, mint, recipient) and
    /// closes it, in one instruction.
    pub fn pay_charge(ctx: Context<PayCharge>, amount: u64) -> Result<()> {
        instructions::charges::pay_charge_handler(ctx, amount)
    }

    /// A Niara wallet's agent pays an open charge within its limits.
    pub fn agent_pay_charge(ctx: Context<AgentPayCharge>, amount: u64) -> Result<()> {
        instructions::charges::agent_pay_charge_handler(ctx, amount)
    }

    /// Anyone closes a charges session that has expired or whose opening
    /// device is no longer on the wallet.
    pub fn close_charge_session(ctx: Context<CloseChargeSession>) -> Result<()> {
        instructions::charges::close_charge_session_handler(ctx)
    }

    /// Anyone ends a token delegation once its expiry has passed (or its SPL
    /// delegation is already gone): revokes the delegate if it is still set
    /// and closes the record, rent back to the record's rent payer.
    pub fn expire_delegation(ctx: Context<ExpireDelegation>) -> Result<()> {
        instructions::delegation::expire_delegation_handler(ctx)
    }
}
