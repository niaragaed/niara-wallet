//! Typed owner actions run by `execute` after the passkey check. There is no
//! arbitrary CPI: each variant does one fixed thing with accounts it checks.
//!
//! Action-specific accounts come in `remaining_accounts`, in the order listed
//! on each variant. Extra accounts are rejected.

use anchor_lang::{
    prelude::*,
    solana_program::{program::invoke_signed, system_instruction},
};
use anchor_spl::token_interface::{
    self, ApproveChecked, Mint, Revoke, TokenAccount, TokenInterface, TransferChecked,
};
use solana_sha256_hasher::hash;

use crate::{
    charge::{self, check_mint, close_account, load_charge, open_charge, session_pda, validate_session_key},
    delegation::{self, delegation_pda, is_allowed_delegate, load_delegation},
    error::WalletError,
    events::{
        ChargeCreated, ChargePaid, ChargeRevoked, ChargeSessionOpened, DelegationApproved,
        DelegationRevoked, OwnerTransfer, PolicyUpdated,
    },
    state::*,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub enum WalletAction {
    /// Accounts: [recipient (w), reference?]
    TransferSol {
        recipient: Pubkey,
        lamports: u64,
        reference: Option<Pubkey>,
    },
    /// SPL Token or Token-2022 transfer_checked. `recipient` is the owner of
    /// the destination token account.
    /// Accounts: [source (w), mint, destination (w), token program, reference?]
    TransferToken {
        mint: Pubkey,
        recipient: Pubkey,
        amount: u64,
        decimals: u8,
        reference: Option<Pubkey>,
    },
    /// Refused since phase 2b (spec §4): a delegation needs an allowlisted
    /// delegate and an expiry, see `ApproveDelegation`. Kept so later variant
    /// indexes do not move.
    /// Accounts: [token account (w), mint, delegate, token program]
    Approve {
        token_account: Pubkey,
        delegate: Pubkey,
        amount: u64,
        decimals: u8,
    },
    /// Removes the token account's delegate (one approval). With the
    /// delegation record of that delegate, closes it too (rent back to its
    /// rent payer).
    /// Accounts: [token account (w), token program, (delegation record (w),
    /// rent payer (w))?]
    Revoke { token_account: Pubkey },
    /// Records the device in the wallet's device history (created on first
    /// use, the payer paying its rent and growth).
    /// Accounts: [device history PDA (w)]
    AddPasskey { passkey: Passkey },
    /// Records the removal time in the wallet's device history.
    /// Accounts: [device history PDA (w)]
    RemovePasskey { pubkey: [u8; P256_COMPRESSED_LEN] },
    /// Accounts: [agent policy PDA (w)]
    AddAgent { agent: Pubkey, limits: AgentLimits },
    /// Accounts: [agent policy PDA (w)]
    UpdateAgentLimits { agent: Pubkey, limits: AgentLimits },
    /// Accounts: [agent policy PDA (w)]
    RevokeAgent { agent: Pubkey },
    /// Accounts: [alias PDA (w)]
    RegisterAlias { handle: String },
    /// Accounts: [alias PDA (w), rent payer to refund (w)]
    ReleaseAlias { handle: String },
    /// Replaces the approval policy: the threshold and the daily
    /// single-approval allowances (lamports for SOL; a mint not listed has
    /// allowance 0). Today's spending is kept for assets that stay.
    /// Accounts: none
    SetPolicy {
        threshold: u8,
        sol_daily_allowance: u64,
        allowances: Vec<DailyAllowance>,
    },
    /// Opens a charge to this wallet (spec §15.6). The payer pays the rent.
    /// Accounts: [charge PDA (w), mint, reference]
    CreateCharge {
        reference: Pubkey,
        mint: Pubkey,
        amount: u64,
        label_hash: [u8; 32],
    },
    /// Closes an open charge of this wallet, rent back to its rent payer.
    /// Accounts: [charge PDA (w), rent payer (w), reference]
    RevokeCharge { reference: Pubkey },
    /// Pays `recipient`'s open charge `reference` from this wallet (a token
    /// transfer for the approval rules and the daily allowance) and closes it.
    /// Accounts: [charge PDA (w), rent payer (w), source (w), mint,
    /// destination (w), token program, reference]
    PayCharge {
        recipient: Pubkey,
        reference: Pubkey,
        mint: Pubkey,
        amount: u64,
    },
    /// Registers a browser's P-256 session key that may create and revoke
    /// this wallet's charges until `expires_at` (at most 12 hours), while the
    /// device that signs this stays on the wallet. It can never move funds.
    /// Accounts: [charge session PDA (w)]
    OpenChargeSession {
        session_key: [u8; P256_COMPRESSED_LEN],
        expires_at: i64,
    },
    /// SPL `approve_checked` of `amount` to `delegate`, an allowlisted
    /// settlement authority of this cluster (spec §4, D3), until `expires_at`
    /// (at most 30 days away). Writes the delegation record (the payer pays
    /// its rent) or renews it for the same token account. Needs the threshold.
    /// Accounts: [token account (w), mint, delegate, token program,
    /// delegation record (w)]
    ApproveDelegation {
        token_account: Pubkey,
        delegate: Pubkey,
        amount: u64,
        decimals: u8,
        expires_at: i64,
    },
}

impl WalletAction {
    pub fn kind(&self) -> u8 {
        match self {
            WalletAction::TransferSol { .. } => 0,
            WalletAction::TransferToken { .. } => 1,
            WalletAction::Approve { .. } => 2,
            WalletAction::Revoke { .. } => 3,
            WalletAction::AddPasskey { .. } => 4,
            WalletAction::RemovePasskey { .. } => 5,
            WalletAction::AddAgent { .. } => 6,
            WalletAction::UpdateAgentLimits { .. } => 7,
            WalletAction::RevokeAgent { .. } => 8,
            WalletAction::RegisterAlias { .. } => 9,
            WalletAction::ReleaseAlias { .. } => 10,
            WalletAction::SetPolicy { .. } => 11,
            WalletAction::CreateCharge { .. } => 12,
            WalletAction::RevokeCharge { .. } => 13,
            WalletAction::PayCharge { .. } => 14,
            WalletAction::OpenChargeSession { .. } => 15,
            WalletAction::ApproveDelegation { .. } => 16,
        }
    }

    /// The asset and amount of a transfer (`None` mint = SOL).
    pub fn transfer(&self) -> Option<(Option<&Pubkey>, u64)> {
        match self {
            WalletAction::TransferSol { lamports, .. } => Some((None, *lamports)),
            WalletAction::TransferToken { mint, amount, .. } => Some((Some(mint), *amount)),
            WalletAction::PayCharge { mint, amount, .. } => Some((Some(mint), *amount)),
            _ => None,
        }
    }

    /// Distinct passkeys this action needs on `wallet` (as it is before the
    /// action runs) at chain time `now`. Protected actions need the
    /// threshold: passkey changes, adding or changing an agent, token
    /// delegation and policy changes. A transfer needs the threshold when it
    /// does not fit in its asset's single-approval allowance over the 24
    /// hours up to `now`.
    /// Actions that only reduce risk (revoking an agent or a delegate) and
    /// payment keys need one, and so do charges (opening, revoking, the
    /// charges session: none moves funds; paying one is a transfer). With
    /// threshold 1 everything needs one.
    pub fn required_approvals(&self, wallet: &Wallet, now: i64) -> u8 {
        let threshold = wallet.threshold();
        let protected = match self {
            WalletAction::TransferSol { .. }
            | WalletAction::TransferToken { .. }
            | WalletAction::PayCharge { .. } => {
                let (mint, amount) = self.transfer().unwrap_or((None, 0));
                !wallet.fits_allowance(mint, amount, now)
            }
            WalletAction::Approve { .. }
            | WalletAction::ApproveDelegation { .. }
            | WalletAction::AddPasskey { .. }
            | WalletAction::RemovePasskey { .. }
            | WalletAction::AddAgent { .. }
            | WalletAction::UpdateAgentLimits { .. }
            | WalletAction::SetPolicy { .. } => true,
            WalletAction::Revoke { .. }
            | WalletAction::RevokeAgent { .. }
            | WalletAction::RegisterAlias { .. }
            | WalletAction::ReleaseAlias { .. }
            | WalletAction::CreateCharge { .. }
            | WalletAction::RevokeCharge { .. }
            | WalletAction::OpenChargeSession { .. } => false,
        };
        if protected {
            threshold
        } else {
            1
        }
    }
}

/// Accounts every action may use, taken from the `Execute` context.
pub struct ActionCtx<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    /// The config's chain tag (selects the cluster's delegate allowlist).
    pub chain_tag: &'a str,
    pub wallet_info: &'a AccountInfo<'info>,
    pub wallet: &'a mut Wallet,
    pub system_program: &'a AccountInfo<'info>,
    pub remaining: &'info [AccountInfo<'info>],
    /// The passkeys that approved, in precompile order.
    pub signers: &'a [[u8; P256_COMPRESSED_LEN]],
}

impl<'a, 'info> ActionCtx<'a, 'info> {
    fn account(&self, i: usize) -> Result<&'info AccountInfo<'info>> {
        self.remaining
            .get(i)
            .ok_or_else(|| error!(WalletError::InvalidActionAccount))
    }

    fn expect_len(&self, n: usize) -> Result<()> {
        require!(self.remaining.len() >= n, WalletError::InvalidActionAccount);
        require!(self.remaining.len() == n, WalletError::UnexpectedAccounts);
        Ok(())
    }
}

pub fn run(ctx: &mut ActionCtx, action: WalletAction) -> Result<()> {
    match action {
        WalletAction::TransferSol {
            recipient,
            lamports,
            reference,
        } => transfer_sol(ctx, recipient, lamports, reference),
        WalletAction::TransferToken {
            mint,
            recipient,
            amount,
            decimals,
            reference,
        } => transfer_token(ctx, mint, recipient, amount, decimals, reference),
        WalletAction::Approve { .. } => err!(WalletError::ApproveNeedsExpiry),
        WalletAction::Revoke { token_account } => revoke(ctx, token_account),
        WalletAction::AddPasskey { passkey } => add_passkey(ctx, passkey),
        WalletAction::RemovePasskey { pubkey } => remove_passkey(ctx, pubkey),
        WalletAction::AddAgent { agent, limits } => add_agent(ctx, agent, limits),
        WalletAction::UpdateAgentLimits { agent, limits } => update_agent(ctx, agent, limits),
        WalletAction::RevokeAgent { agent } => revoke_agent(ctx, agent),
        WalletAction::RegisterAlias { handle } => register_alias(ctx, handle),
        WalletAction::ReleaseAlias { handle } => release_alias(ctx, handle),
        WalletAction::SetPolicy {
            threshold,
            sol_daily_allowance,
            allowances,
        } => set_policy(ctx, threshold, sol_daily_allowance, allowances),
        WalletAction::CreateCharge {
            reference,
            mint,
            amount,
            label_hash,
        } => create_charge(ctx, reference, mint, amount, label_hash),
        WalletAction::RevokeCharge { reference } => revoke_charge(ctx, reference),
        WalletAction::PayCharge {
            recipient,
            reference,
            mint,
            amount,
        } => pay_charge(ctx, recipient, reference, mint, amount),
        WalletAction::OpenChargeSession {
            session_key,
            expires_at,
        } => open_charge_session(ctx, session_key, expires_at),
        WalletAction::ApproveDelegation {
            token_account,
            delegate,
            amount,
            decimals,
            expires_at,
        } => approve_delegation(ctx, token_account, delegate, amount, decimals, expires_at),
    }
}

// ---------------------------------------------------------------- helpers

fn check_reference(acc: Option<&AccountInfo>, expected: Option<Pubkey>) -> Result<()> {
    match (acc, expected) {
        (None, None) => Ok(()),
        (Some(acc), Some(r)) => {
            require!(
                acc.key() == r && !acc.is_writable,
                WalletError::InvalidReference
            );
            Ok(())
        }
        _ => err!(WalletError::InvalidReference),
    }
}

fn token_program<'info>(
    info: &'info AccountInfo<'info>,
) -> Result<Interface<'info, TokenInterface>> {
    Interface::<TokenInterface>::try_from(info)
        .map_err(|_| error!(WalletError::InvalidActionAccount))
}

fn mint_account<'info>(
    info: &'info AccountInfo<'info>,
    expected: &Pubkey,
    token_program: &Pubkey,
) -> Result<InterfaceAccount<'info, Mint>> {
    require!(
        info.key() == *expected && info.owner == token_program,
        WalletError::MintMismatch
    );
    InterfaceAccount::<Mint>::try_from(info).map_err(|_| error!(WalletError::MintMismatch))
}

fn token_account<'info>(
    info: &'info AccountInfo<'info>,
    token_program: &Pubkey,
) -> Result<InterfaceAccount<'info, TokenAccount>> {
    require!(
        info.owner == token_program,
        WalletError::InvalidActionAccount
    );
    InterfaceAccount::<TokenAccount>::try_from(info)
        .map_err(|_| error!(WalletError::InvalidActionAccount))
}

/// Creates a program-owned PDA account, also when someone pre-funded the
/// address with lamports (plain create_account would fail then).
pub fn create_pda<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    space: usize,
    seeds: &[&[u8]],
) -> Result<()> {
    require!(
        target.owner == &anchor_lang::solana_program::system_program::ID && target.data_is_empty(),
        WalletError::AccountInUse
    );
    let rent = Rent::get()?.minimum_balance(space);
    let current = target.lamports();
    let signer: &[&[&[u8]]] = &[seeds];
    if current == 0 {
        invoke_signed(
            &system_instruction::create_account(
                payer.key,
                target.key,
                rent,
                space as u64,
                &crate::ID,
            ),
            &[payer.clone(), target.clone(), system_program.clone()],
            signer,
        )?;
    } else {
        if current < rent {
            invoke_signed(
                &system_instruction::transfer(payer.key, target.key, rent - current),
                &[payer.clone(), target.clone(), system_program.clone()],
                &[],
            )?;
        }
        invoke_signed(
            &system_instruction::allocate(target.key, space as u64),
            &[target.clone(), system_program.clone()],
            signer,
        )?;
        invoke_signed(
            &system_instruction::assign(target.key, &crate::ID),
            &[target.clone(), system_program.clone()],
            signer,
        )?;
    }
    Ok(())
}

fn write_account<T: AccountSerialize>(info: &AccountInfo, value: &T) -> Result<()> {
    let mut data = info.try_borrow_mut_data()?;
    let mut cursor: &mut [u8] = &mut data;
    value.try_serialize(&mut cursor)
}

// ---------------------------------------------------------------- transfers

fn transfer_sol(
    ctx: &mut ActionCtx,
    recipient: Pubkey,
    lamports: u64,
    reference: Option<Pubkey>,
) -> Result<()> {
    ctx.expect_len(1 + reference.is_some() as usize)?;
    require!(lamports > 0, WalletError::ZeroAmount);
    let to = ctx.account(0)?;
    require!(
        to.key() == recipient && to.is_writable,
        WalletError::InvalidActionAccount
    );
    require!(recipient != ctx.wallet_info.key(), WalletError::SelfTransfer);
    check_reference(ctx.remaining.get(1), reference)?;

    let min = Rent::get()?.minimum_balance(ctx.wallet_info.data_len());
    let available = ctx.wallet_info.lamports().saturating_sub(min);
    require!(lamports <= available, WalletError::InsufficientFunds);
    ctx.wallet_info.sub_lamports(lamports)?;
    to.add_lamports(lamports)?;

    emit!(OwnerTransfer {
        wallet: ctx.wallet_info.key(),
        mint: None,
        amount: lamports,
        recipient,
        reference,
    });
    Ok(())
}

fn transfer_token(
    ctx: &mut ActionCtx,
    mint: Pubkey,
    recipient: Pubkey,
    amount: u64,
    decimals: u8,
    reference: Option<Pubkey>,
) -> Result<()> {
    ctx.expect_len(4 + reference.is_some() as usize)?;
    require!(amount > 0, WalletError::ZeroAmount);
    let (source_info, mint_info, dest_info, program_info) =
        (ctx.account(0)?, ctx.account(1)?, ctx.account(2)?, ctx.account(3)?);
    let program = token_program(program_info)?;
    mint_account(mint_info, &mint, program.key)?;
    let source = token_account(source_info, program.key)?;
    let dest = token_account(dest_info, program.key)?;
    require!(
        source.owner == ctx.wallet_info.key(),
        WalletError::NotWalletTokenAccount
    );
    require!(source.mint == mint && dest.mint == mint, WalletError::MintMismatch);
    require!(dest.owner == recipient, WalletError::RecipientMismatch);
    require!(source_info.key() != dest_info.key(), WalletError::SelfTransfer);
    check_reference(ctx.remaining.get(4), reference)?;

    let bump = [ctx.wallet.bump];
    let seeds: &[&[u8]] = &[WALLET_SEED, &ctx.wallet.id, &bump];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            program.key(),
            TransferChecked {
                from: source_info.clone(),
                mint: mint_info.clone(),
                to: dest_info.clone(),
                authority: ctx.wallet_info.clone(),
            },
            &[seeds],
        ),
        amount,
        decimals,
    )?;

    emit!(OwnerTransfer {
        wallet: ctx.wallet_info.key(),
        mint: Some(mint),
        amount,
        recipient,
        reference,
    });
    Ok(())
}

fn approve_delegation(
    ctx: &mut ActionCtx,
    token_account_key: Pubkey,
    delegate: Pubkey,
    amount: u64,
    decimals: u8,
    expires_at: i64,
) -> Result<()> {
    ctx.expect_len(5)?;
    let (acct_info, mint_info, delegate_info, program_info, record_info) = (
        ctx.account(0)?,
        ctx.account(1)?,
        ctx.account(2)?,
        ctx.account(3)?,
        ctx.account(4)?,
    );
    require!(
        acct_info.key() == token_account_key && delegate_info.key() == delegate,
        WalletError::InvalidActionAccount
    );
    require!(amount > 0, WalletError::ZeroAmount);
    require!(
        is_allowed_delegate(ctx.chain_tag, &delegate),
        WalletError::DelegateNotAllowed
    );
    let now = Clock::get()?.unix_timestamp;
    delegation::check_expiry(expires_at, now)?;
    let program = token_program(program_info)?;
    let acct = token_account(acct_info, program.key)?;
    let wallet_key = ctx.wallet_info.key();
    require!(acct.owner == wallet_key, WalletError::NotWalletTokenAccount);
    mint_account(mint_info, &acct.mint, program.key)?;
    // One delegate per token account: replacing another one silently would
    // leave its record behind, so it must be revoked first.
    require!(
        acct.delegate.is_none() || acct.delegate == Some(delegate).into(),
        WalletError::DelegateAlreadySet
    );

    let (pda, bump) = delegation_pda(&wallet_key, &acct.mint, &delegate);
    require!(
        record_info.key() == pda && record_info.is_writable,
        WalletError::InvalidActionAccount
    );
    let record = if record_info.owner == &crate::ID && !record_info.data_is_empty() {
        // Renewal: same wallet, token account and delegate.
        let mut d = load_delegation(record_info)?;
        require!(d.token_account == token_account_key, WalletError::DelegationMismatch);
        d.amount = amount;
        d.expires_at = expires_at;
        d.approved_at = now;
        d
    } else {
        create_pda(
            ctx.payer,
            record_info,
            ctx.system_program,
            8 + Delegation::INIT_SPACE,
            &[
                DELEGATION_SEED,
                wallet_key.as_ref(),
                acct.mint.as_ref(),
                delegate.as_ref(),
                &[bump],
            ],
        )?;
        Delegation {
            version: DELEGATION_VERSION,
            wallet: wallet_key,
            token_account: token_account_key,
            mint: acct.mint,
            delegate,
            amount,
            expires_at,
            approved_at: now,
            rent_payer: ctx.payer.key(),
            bump,
        }
    };
    write_account(record_info, &record)?;

    let bump = [ctx.wallet.bump];
    let seeds: &[&[u8]] = &[WALLET_SEED, &ctx.wallet.id, &bump];
    token_interface::approve_checked(
        CpiContext::new_with_signer(
            program.key(),
            ApproveChecked {
                to: acct_info.clone(),
                mint: mint_info.clone(),
                delegate: delegate_info.clone(),
                authority: ctx.wallet_info.clone(),
            },
            &[seeds],
        ),
        amount,
        decimals,
    )?;
    emit!(DelegationApproved {
        wallet: wallet_key,
        delegation: pda,
        token_account: token_account_key,
        mint: record.mint,
        delegate,
        amount,
        expires_at,
    });
    Ok(())
}

fn revoke(ctx: &mut ActionCtx, token_account_key: Pubkey) -> Result<()> {
    require!(
        ctx.remaining.len() == 2 || ctx.remaining.len() == 4,
        WalletError::UnexpectedAccounts
    );
    let (acct_info, program_info) = (ctx.account(0)?, ctx.account(1)?);
    require!(
        acct_info.key() == token_account_key,
        WalletError::InvalidActionAccount
    );
    let program = token_program(program_info)?;
    let acct = token_account(acct_info, program.key)?;
    let wallet_key = ctx.wallet_info.key();
    require!(acct.owner == wallet_key, WalletError::NotWalletTokenAccount);

    // The delegation record of the delegate being removed, if given.
    if ctx.remaining.len() == 4 {
        let (record_info, refund) = (ctx.account(2)?, ctx.account(3)?);
        let d = load_delegation(record_info)?;
        require!(
            d.wallet == wallet_key
                && d.token_account == token_account_key
                && acct.delegate == Some(d.delegate).into(),
            WalletError::DelegationMismatch
        );
        require!(
            refund.key() == d.rent_payer && refund.is_writable,
            WalletError::WrongRentPayer
        );
        close_account(record_info, refund)?;
        emit!(DelegationRevoked {
            wallet: wallet_key,
            delegation: record_info.key(),
            token_account: token_account_key,
            mint: d.mint,
            delegate: d.delegate,
            reason: delegation_end::OWNER,
            at: Clock::get()?.unix_timestamp,
        });
    }

    let bump = [ctx.wallet.bump];
    let seeds: &[&[u8]] = &[WALLET_SEED, &ctx.wallet.id, &bump];
    token_interface::revoke(CpiContext::new_with_signer(
        program.key(),
        Revoke {
            source: acct_info.clone(),
            authority: ctx.wallet_info.clone(),
        },
        &[seeds],
    ))
}

// ---------------------------------------------------------------- passkeys

pub fn validate_passkey(pubkey: &[u8; P256_COMPRESSED_LEN]) -> Result<()> {
    require!(
        pubkey[0] == 0x02 || pubkey[0] == 0x03,
        WalletError::InvalidPasskey
    );
    Ok(())
}

fn add_passkey(ctx: &mut ActionCtx, passkey: Passkey) -> Result<()> {
    ctx.expect_len(1)?;
    validate_passkey(&passkey.pubkey)?;
    require!(
        !ctx.wallet.has_passkey(&passkey.pubkey),
        WalletError::DuplicatePasskey
    );
    require!(
        ctx.wallet.passkeys.len() < MAX_PASSKEYS,
        WalletError::TooManyPasskeys
    );
    record_device_change(ctx, DeviceChange::Added(passkey.pubkey))?;
    ctx.wallet.passkeys.push(passkey);
    Ok(())
}

fn remove_passkey(ctx: &mut ActionCtx, pubkey: [u8; P256_COMPRESSED_LEN]) -> Result<()> {
    ctx.expect_len(1)?;
    let i = ctx
        .wallet
        .passkeys
        .iter()
        .position(|p| p.pubkey == pubkey)
        .ok_or(WalletError::PasskeyNotFound)?;
    require!(ctx.wallet.passkeys.len() > 1, WalletError::LastPasskey);
    require!(
        ctx.wallet.passkeys.len() - 1 >= ctx.wallet.threshold() as usize,
        WalletError::BelowThreshold
    );
    record_device_change(ctx, DeviceChange::Removed(pubkey))?;
    ctx.wallet.passkeys.remove(i);
    Ok(())
}

enum DeviceChange {
    Added([u8; P256_COMPRESSED_LEN]),
    Removed([u8; P256_COMPRESSED_LEN]),
}

/// Appends one change to the wallet's device history (account 0), creating it
/// on first use with the devices on the wallet now (before this change). The
/// payer adds the rent of every new entry.
fn record_device_change(ctx: &mut ActionCtx, change: DeviceChange) -> Result<()> {
    let info = ctx.account(0)?;
    let wallet_key = ctx.wallet_info.key();
    let (pda, bump) =
        Pubkey::find_program_address(&[DEVICE_HISTORY_SEED, wallet_key.as_ref()], &crate::ID);
    require!(
        info.key() == pda && info.is_writable,
        WalletError::InvalidActionAccount
    );
    let now = Clock::get()?.unix_timestamp;
    let exists = info.owner == &crate::ID && !info.data_is_empty();
    let mut history = if exists {
        let h = {
            let data = info.try_borrow_data()?;
            DeviceHistory::try_deserialize(&mut &data[..])
                .map_err(|_| error!(WalletError::InvalidDeviceHistory))?
        };
        require!(h.wallet == wallet_key, WalletError::InvalidDeviceHistory);
        h
    } else {
        DeviceHistory {
            version: DEVICE_HISTORY_VERSION,
            wallet: wallet_key,
            bump,
            devices: ctx
                .wallet
                .passkeys
                .iter()
                .map(|p| DeviceRecord { pubkey: p.pubkey, added_at: 0, removed_at: 0 })
                .collect(),
        }
    };
    match change {
        DeviceChange::Added(pubkey) => history.devices.push(DeviceRecord {
            pubkey,
            added_at: now,
            removed_at: 0,
        }),
        DeviceChange::Removed(pubkey) => {
            match history
                .devices
                .iter_mut()
                .find(|d| d.pubkey == pubkey && d.removed_at == 0)
            {
                Some(d) => d.removed_at = now,
                None => history.devices.push(DeviceRecord { pubkey, added_at: 0, removed_at: now }),
            }
        }
    }
    // Bounded: drop the oldest removed devices first.
    while history.devices.len() > MAX_DEVICE_HISTORY {
        match history.devices.iter().position(|d| d.removed_at != 0) {
            Some(i) => {
                history.devices.remove(i);
            }
            None => break,
        }
    }

    let space = DeviceHistory::space(history.devices.len());
    if !exists {
        create_pda(
            ctx.payer,
            info,
            ctx.system_program,
            space,
            &[DEVICE_HISTORY_SEED, wallet_key.as_ref(), &[bump]],
        )?;
    } else if space > info.data_len() {
        let missing = Rent::get()?
            .minimum_balance(space)
            .saturating_sub(info.lamports());
        if missing > 0 {
            invoke_signed(
                &system_instruction::transfer(ctx.payer.key, info.key, missing),
                &[ctx.payer.clone(), info.clone(), ctx.system_program.clone()],
                &[],
            )?;
        }
        info.resize(space)?;
    }
    write_account(info, &history)
}

// ---------------------------------------------------------------- policy

pub fn validate_policy(passkeys: usize, threshold: u8, allowances: &[DailyAllowance]) -> Result<()> {
    require!(
        threshold >= 1 && threshold as usize <= passkeys,
        WalletError::InvalidThreshold
    );
    require!(
        allowances.len() <= MAX_ALLOWANCE_MINTS,
        WalletError::InvalidAllowances
    );
    for (i, a) in allowances.iter().enumerate() {
        require!(
            a.amount > 0
                && a.mint != Pubkey::default()
                && allowances[..i].iter().all(|o| o.mint != a.mint),
            WalletError::InvalidAllowances
        );
    }
    Ok(())
}

fn set_policy(
    ctx: &mut ActionCtx,
    threshold: u8,
    sol_daily_allowance: u64,
    allowances: Vec<DailyAllowance>,
) -> Result<()> {
    ctx.expect_len(0)?;
    validate_policy(ctx.wallet.passkeys.len(), threshold, &allowances)?;
    let w = &mut *ctx.wallet;
    w.approval_threshold = threshold;
    w.sol_daily_allowance = sol_daily_allowance;
    // Keep the last 24 hours' spending of mints that stay (and of SOL), so a
    // policy change never resets a window.
    w.allowances = allowances
        .iter()
        .map(|a| AllowanceState {
            mint: a.mint,
            amount: a.amount,
            window: w.allowance(Some(&a.mint)).1,
        })
        .collect();
    emit!(PolicyUpdated {
        wallet: ctx.wallet_info.key(),
        approval_threshold: threshold,
        sol_daily_allowance,
        allowances,
    });
    Ok(())
}

// ---------------------------------------------------------------- agents

fn validate_limits(limits: &AgentLimits, now: i64) -> Result<()> {
    require!(
        !limits.mints.is_empty() && limits.mints.len() <= MAX_AGENT_MINTS,
        WalletError::InvalidAgentLimits
    );
    require!(
        limits.recipients.len() <= MAX_AGENT_RECIPIENTS,
        WalletError::InvalidAgentLimits
    );
    for (i, m) in limits.mints.iter().enumerate() {
        require!(
            m.max_per_payment > 0 && m.daily_cap > 0 && m.max_per_payment <= m.daily_cap,
            WalletError::InvalidAgentLimits
        );
        require!(
            limits.mints[..i].iter().all(|o| o.mint != m.mint),
            WalletError::InvalidAgentLimits
        );
    }
    for (i, r) in limits.recipients.iter().enumerate() {
        require!(
            !limits.recipients[..i].contains(r),
            WalletError::InvalidAgentLimits
        );
    }
    require!(limits.expires_at > now, WalletError::InvalidAgentExpiry);
    Ok(())
}

fn agent_pda(wallet: &Pubkey, agent: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[AGENT_SEED, wallet.as_ref(), agent.as_ref()], &crate::ID)
}

fn add_agent(ctx: &mut ActionCtx, agent: Pubkey, limits: AgentLimits) -> Result<()> {
    ctx.expect_len(1)?;
    let now = Clock::get()?.unix_timestamp;
    validate_limits(&limits, now)?;
    let wallet_key = ctx.wallet_info.key();
    require!(
        agent != Pubkey::default() && agent != wallet_key,
        WalletError::InvalidAgent
    );
    let info = ctx.account(0)?;
    let (pda, bump) = agent_pda(&wallet_key, &agent);
    require!(info.key() == pda, WalletError::InvalidActionAccount);

    let space = 8 + AgentPolicy::INIT_SPACE;
    create_pda(
        ctx.payer,
        info,
        ctx.system_program,
        space,
        &[AGENT_SEED, wallet_key.as_ref(), agent.as_ref(), &[bump]],
    )?;
    let policy = AgentPolicy {
        wallet: wallet_key,
        agent,
        expires_at: limits.expires_at,
        revoked: false,
        day_index: day_index(now),
        mints: limits
            .mints
            .iter()
            .map(|m| MintAllowance {
                mint: m.mint,
                max_per_payment: m.max_per_payment,
                daily_cap: m.daily_cap,
                spent_today: 0,
            })
            .collect(),
        recipients: limits.recipients,
        bump,
    };
    write_account(info, &policy)
}

fn policy_account<'info>(
    ctx: &ActionCtx<'_, 'info>,
    agent: &Pubkey,
) -> Result<(&'info AccountInfo<'info>, AgentPolicy)> {
    ctx.expect_len(1)?;
    let info = ctx.account(0)?;
    let wallet_key = ctx.wallet_info.key();
    require!(
        info.key() == agent_pda(&wallet_key, agent).0 && info.is_writable,
        WalletError::InvalidActionAccount
    );
    let policy = Account::<AgentPolicy>::try_from(info)
        .map_err(|_| error!(WalletError::InvalidActionAccount))?
        .into_inner();
    require!(
        policy.wallet == wallet_key && policy.agent == *agent,
        WalletError::InvalidActionAccount
    );
    require!(!policy.revoked, WalletError::AgentRevoked);
    Ok((info, policy))
}

fn update_agent(ctx: &mut ActionCtx, agent: Pubkey, limits: AgentLimits) -> Result<()> {
    let (info, mut policy) = policy_account(ctx, &agent)?;
    let now = Clock::get()?.unix_timestamp;
    validate_limits(&limits, now)?;
    let today = day_index(now);
    let same_day = policy.day_index == today;
    // Keep today's spending for mints that stay, so a limit update can never
    // reset the daily counter.
    policy.mints = limits
        .mints
        .iter()
        .map(|m| MintAllowance {
            mint: m.mint,
            max_per_payment: m.max_per_payment,
            daily_cap: m.daily_cap,
            spent_today: if same_day {
                policy
                    .mints
                    .iter()
                    .find(|o| o.mint == m.mint)
                    .map_or(0, |o| o.spent_today)
            } else {
                0
            },
        })
        .collect();
    policy.day_index = today;
    policy.recipients = limits.recipients;
    policy.expires_at = limits.expires_at;
    write_account(info, &policy)
}

fn revoke_agent(ctx: &mut ActionCtx, agent: Pubkey) -> Result<()> {
    let (info, mut policy) = policy_account(ctx, &agent)?;
    policy.revoked = true;
    write_account(info, &policy)
}

// ---------------------------------------------------------------- aliases

/// Lowercases ASCII and checks 3..=32 chars of [a-z0-9._-].
pub fn normalize_handle(handle: &str) -> Result<String> {
    let h = handle.to_ascii_lowercase();
    require!(
        (MIN_HANDLE_LEN..=MAX_HANDLE_LEN).contains(&h.len())
            && h
                .bytes()
                .all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-')),
        WalletError::InvalidHandle
    );
    Ok(h)
}

pub fn alias_seed(handle: &str) -> [u8; 32] {
    hash(handle.as_bytes()).to_bytes()
}

fn register_alias(ctx: &mut ActionCtx, handle: String) -> Result<()> {
    ctx.expect_len(1)?;
    let handle = normalize_handle(&handle)?;
    // New handles only: an alias registered before these rules keeps working (spec §6).
    crate::alias_rules::check_handle_rules(&handle)?;
    let seed = alias_seed(&handle);
    let (pda, bump) = Pubkey::find_program_address(&[ALIAS_SEED, &seed], &crate::ID);
    let info = ctx.account(0)?;
    require!(info.key() == pda, WalletError::InvalidActionAccount);
    require!(
        info.owner != &crate::ID && info.data_is_empty(),
        WalletError::AliasTaken
    );
    create_pda(
        ctx.payer,
        info,
        ctx.system_program,
        8 + Alias::INIT_SPACE,
        &[ALIAS_SEED, &seed, &[bump]],
    )?;
    write_account(
        info,
        &Alias {
            wallet: ctx.wallet_info.key(),
            handle,
            rent_payer: ctx.payer.key(),
            bump,
        },
    )
}

fn release_alias(ctx: &mut ActionCtx, handle: String) -> Result<()> {
    ctx.expect_len(2)?;
    let handle = normalize_handle(&handle)?;
    let (pda, _) = Pubkey::find_program_address(&[ALIAS_SEED, &alias_seed(&handle)], &crate::ID);
    let (info, refund) = (ctx.account(0)?, ctx.account(1)?);
    require!(
        info.key() == pda && info.is_writable,
        WalletError::InvalidActionAccount
    );
    let alias = Account::<Alias>::try_from(info)
        .map_err(|_| error!(WalletError::InvalidActionAccount))?
        .into_inner();
    require!(
        alias.wallet == ctx.wallet_info.key(),
        WalletError::NotAliasOwner
    );
    require!(
        refund.key() == alias.rent_payer && refund.is_writable,
        WalletError::WrongRentPayer
    );
    close_account(info, refund)
}

// ---------------------------------------------------------------- charges

fn create_charge(
    ctx: &mut ActionCtx,
    reference: Pubkey,
    mint: Pubkey,
    amount: u64,
    label_hash: [u8; 32],
) -> Result<()> {
    ctx.expect_len(3)?;
    let (info, mint_info, reference_info) = (ctx.account(0)?, ctx.account(1)?, ctx.account(2)?);
    require!(mint_info.key() == mint, WalletError::MintMismatch);
    check_mint(mint_info)?;
    require!(
        reference_info.key() == reference && !reference_info.is_writable,
        WalletError::InvalidReference
    );
    let wallet = ctx.wallet_info.key();
    let now = Clock::get()?.unix_timestamp;
    let c = open_charge(
        ctx.payer,
        info,
        ctx.system_program,
        wallet,
        reference,
        mint,
        amount,
        label_hash,
        charge_by::OWNER,
        wallet,
        now,
    )?;
    emit!(ChargeCreated {
        charge: info.key(),
        wallet,
        reference,
        mint,
        amount,
        label_hash,
        creator_kind: c.creator_kind,
        creator: c.creator,
        created_at: now,
    });
    Ok(())
}

fn revoke_charge(ctx: &mut ActionCtx, reference: Pubkey) -> Result<()> {
    ctx.expect_len(3)?;
    let (info, rent_payer, reference_info) = (ctx.account(0)?, ctx.account(1)?, ctx.account(2)?);
    let wallet = ctx.wallet_info.key();
    require!(
        info.key() == charge::charge_pda(&wallet, &reference).0,
        WalletError::InvalidActionAccount
    );
    let c = load_charge(info)?;
    charge::check_reference(reference_info, &c)?;
    charge::close_charge(info, &c, rent_payer)?;
    emit!(ChargeRevoked {
        charge: info.key(),
        wallet,
        reference,
        mint: c.mint,
        amount: c.amount,
        label_hash: c.label_hash,
        by_kind: charge_by::OWNER,
        by: wallet,
        revoked_at: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

fn pay_charge(
    ctx: &mut ActionCtx,
    recipient: Pubkey,
    reference: Pubkey,
    mint: Pubkey,
    amount: u64,
) -> Result<()> {
    ctx.expect_len(7)?;
    let (info, rent_payer, source_info, mint_info, dest_info, program_info, reference_info) = (
        ctx.account(0)?,
        ctx.account(1)?,
        ctx.account(2)?,
        ctx.account(3)?,
        ctx.account(4)?,
        ctx.account(5)?,
        ctx.account(6)?,
    );
    let payer_wallet = ctx.wallet_info.key();
    require!(recipient != payer_wallet, WalletError::SelfTransfer);
    require!(
        info.key() == charge::charge_pda(&recipient, &reference).0,
        WalletError::InvalidActionAccount
    );
    let c = load_charge(info)?;
    charge::check_reference(reference_info, &c)?;
    let program = token_program(program_info)?;
    let mint_acc = mint_account(mint_info, &mint, program.key)?;
    let source = token_account(source_info, program.key)?;
    let dest = token_account(dest_info, program.key)?;
    require!(source.owner == payer_wallet, WalletError::NotWalletTokenAccount);
    require!(source.mint == mint, WalletError::MintMismatch);
    charge::check_payment(&c, amount, &mint, &dest)?;

    let bump = [ctx.wallet.bump];
    let seeds: &[&[u8]] = &[WALLET_SEED, &ctx.wallet.id, &bump];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            program.key(),
            TransferChecked {
                from: source_info.clone(),
                mint: mint_info.clone(),
                to: dest_info.clone(),
                authority: ctx.wallet_info.clone(),
            },
            &[seeds],
        ),
        amount,
        mint_acc.decimals,
    )?;
    charge::close_charge(info, &c, rent_payer)?;
    emit!(ChargePaid {
        charge: info.key(),
        wallet: c.wallet,
        reference,
        mint,
        amount,
        label_hash: c.label_hash,
        payer: payer_wallet,
        source: source_info.key(),
        destination: dest_info.key(),
        path: pay_path::OWNER,
        created_at: c.created_at,
        paid_at: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

fn open_charge_session(
    ctx: &mut ActionCtx,
    session_key: [u8; P256_COMPRESSED_LEN],
    expires_at: i64,
) -> Result<()> {
    ctx.expect_len(1)?;
    validate_session_key(&session_key)?;
    let now = Clock::get()?.unix_timestamp;
    require!(
        expires_at > now && expires_at <= now + MAX_CHARGE_SESSION_SECS,
        WalletError::InvalidSessionExpiry
    );
    let passkey = *ctx.signers.first().ok_or(WalletError::NotEnoughApprovals)?;
    let wallet = ctx.wallet_info.key();
    let info = ctx.account(0)?;
    let (pda, bump) = session_pda(&wallet, &session_key);
    require!(info.key() == pda, WalletError::InvalidActionAccount);
    let seed = charge::session_seed(&session_key);
    create_pda(
        ctx.payer,
        info,
        ctx.system_program,
        8 + ChargeSession::INIT_SPACE,
        &[CHARGE_SESSION_SEED, wallet.as_ref(), &seed, &[bump]],
    )?;
    write_account(
        info,
        &ChargeSession {
            wallet,
            session_key,
            passkey,
            expires_at,
            nonce: 0,
            rent_payer: ctx.payer.key(),
            bump,
        },
    )?;
    emit!(ChargeSessionOpened {
        wallet,
        session: pda,
        session_key,
        passkey,
        expires_at,
    });
    Ok(())
}
