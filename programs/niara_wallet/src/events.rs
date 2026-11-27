use anchor_lang::prelude::*;

use crate::state::RelyingParty;

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub chain_tag: String,
    pub relying_parties: Vec<RelyingParty>,
}

#[event]
pub struct WalletCreated {
    pub wallet: Pubkey,
    pub passkey: [u8; 33],
}

/// Every successful owner `execute`; `kind` is the WalletAction variant index.
#[event]
pub struct OwnerActionExecuted {
    pub wallet: Pubkey,
    pub nonce: u64,
    pub kind: u8,
}

/// Owner SOL or token transfer. `mint` is None for SOL.
#[event]
pub struct OwnerTransfer {
    pub wallet: Pubkey,
    pub mint: Option<Pubkey>,
    pub amount: u64,
    pub recipient: Pubkey,
    pub reference: Option<Pubkey>,
}

#[event]
pub struct AgentTransfer {
    pub wallet: Pubkey,
    pub agent: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub recipient: Pubkey,
    pub reference: Pubkey,
    pub day_index: i64,
    pub spent_today: u64,
}
