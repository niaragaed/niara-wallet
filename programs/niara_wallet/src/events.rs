use anchor_lang::prelude::*;

use crate::state::{DailyAllowance, RelyingParty};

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

/// Every successful owner `execute`; `kind` is the WalletAction variant index,
/// `approvals` the number of distinct passkeys that signed.
#[event]
pub struct OwnerActionExecuted {
    pub wallet: Pubkey,
    pub nonce: u64,
    pub kind: u8,
    pub approvals: u8,
}

/// `execute_proposal`: the owner approved with the passkey an action that an
/// active agent of the wallet proposed (approval link). Emitted right after
/// the same nonce's `OwnerActionExecuted`; `agent` was covered by the passkey
/// challenge and checked active on-chain.
#[event]
pub struct AgentProposalExecuted {
    pub wallet: Pubkey,
    pub nonce: u64,
    pub kind: u8,
    pub agent: Pubkey,
}

/// `set_policy` ran: the wallet's new approval policy.
#[event]
pub struct PolicyUpdated {
    pub wallet: Pubkey,
    pub approval_threshold: u8,
    pub sol_daily_allowance: u64,
    pub allowances: Vec<DailyAllowance>,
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

#[event]
pub struct ChargeCreated {
    pub charge: Pubkey,
    pub wallet: Pubkey,
    pub reference: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub label_hash: [u8; 32],
    /// `state::charge_by::*`.
    pub creator_kind: u8,
    pub creator: Pubkey,
    pub created_at: i64,
}

/// A charge was paid and closed. `payer` is the signing wallet (direct), the
/// paying Niara wallet (owner path or agent path).
#[event]
pub struct ChargePaid {
    pub charge: Pubkey,
    pub wallet: Pubkey,
    pub reference: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub label_hash: [u8; 32],
    pub payer: Pubkey,
    pub source: Pubkey,
    pub destination: Pubkey,
    /// `state::pay_path::*`.
    pub path: u8,
    pub created_at: i64,
    pub paid_at: i64,
}

#[event]
pub struct ChargeRevoked {
    pub charge: Pubkey,
    pub wallet: Pubkey,
    pub reference: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub label_hash: [u8; 32],
    /// `state::charge_by::*`.
    pub by_kind: u8,
    /// Owner: the wallet; agent: the agent key; session: the session account.
    pub by: Pubkey,
    pub revoked_at: i64,
}

#[event]
pub struct ChargeSessionOpened {
    pub wallet: Pubkey,
    pub session: Pubkey,
    pub session_key: [u8; 33],
    pub passkey: [u8; 33],
    pub expires_at: i64,
}

/// The owners granted (or renewed) a token delegation to an allowlisted
/// settlement authority.
#[event]
pub struct DelegationApproved {
    pub wallet: Pubkey,
    pub delegation: Pubkey,
    pub token_account: Pubkey,
    pub mint: Pubkey,
    pub delegate: Pubkey,
    pub amount: u64,
    pub expires_at: i64,
}

/// A delegation record was closed. `reason`: `state::delegation_end::*`.
#[event]
pub struct DelegationRevoked {
    pub wallet: Pubkey,
    pub delegation: Pubkey,
    pub token_account: Pubkey,
    pub mint: Pubkey,
    pub delegate: Pubkey,
    pub reason: u8,
    pub at: i64,
}
