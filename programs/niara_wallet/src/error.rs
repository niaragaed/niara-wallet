use anchor_lang::prelude::*;

/// Error codes are part of the client contract: append, never reorder.
#[error_code]
pub enum WalletError {
    #[msg("Invalid program data account")]
    InvalidProgramData,
    #[msg("Relying parties: 1 to 8 (rpIdHash, origin) pairs, origins 1 to 96 bytes, no pair twice")]
    InvalidRelyingParties,
    #[msg("Passkey must be a 33-byte compressed P-256 key (0x02/0x03 prefix)")]
    InvalidPasskey,
    #[msg("Passkey already on this wallet")]
    DuplicatePasskey,
    #[msg("Wallet already has the maximum number of passkeys")]
    TooManyPasskeys,
    #[msg("Passkey not found on this wallet")]
    PasskeyNotFound,
    #[msg("A wallet must keep at least one passkey")]
    LastPasskey,
    #[msg("The owner path must be a top-level instruction")]
    CpiNotAllowed,
    #[msg("Exactly one secp256r1 precompile instruction is required")]
    PrecompileCount,
    #[msg("Exactly one execute or execute_proposal instruction per transaction")]
    ExecuteCount,
    #[msg("Precompile instruction is malformed")]
    PrecompileMalformed,
    #[msg("Precompile must carry 1 to 4 signatures, one per clientDataJSON")]
    PrecompileSignatureCount,
    #[msg("Precompile data must be self-contained (instruction index u16::MAX)")]
    PrecompileExternalData,
    #[msg("Signing passkey is not registered on this wallet")]
    UnknownPasskey,
    #[msg("Signed message is not authenticatorData || sha256(clientDataJSON)")]
    MessageMismatch,
    #[msg("authenticatorData is too short")]
    AuthenticatorDataTooShort,
    #[msg("No configured relying party pairs this origin with this rpIdHash")]
    RpIdMismatch,
    #[msg("User presence flag (UP) not set")]
    UserNotPresent,
    #[msg("User verification flag (UV) not set")]
    UserNotVerified,
    #[msg("clientDataJSON is malformed")]
    ClientDataMalformed,
    #[msg("clientDataJSON type is not webauthn.get")]
    WrongClientDataType,
    #[msg("clientDataJSON challenge does not match the signed payload")]
    ChallengeMismatch,
    #[msg("Origin is not in the allowed list")]
    OriginNotAllowed,
    #[msg("Cross-origin assertions are not accepted")]
    CrossOrigin,
    #[msg("Nonce does not match the wallet nonce")]
    BadNonce,
    #[msg("Signed request has expired")]
    Expired,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Wrong or missing account for this action")]
    InvalidActionAccount,
    #[msg("Unexpected extra accounts")]
    UnexpectedAccounts,
    #[msg("Wallet cannot pay itself")]
    SelfTransfer,
    #[msg("Transfer would leave the wallet below rent exemption")]
    InsufficientFunds,
    #[msg("Token account is not owned by this wallet")]
    NotWalletTokenAccount,
    #[msg("Token account mint mismatch")]
    MintMismatch,
    #[msg("Destination token account is not owned by the recipient")]
    RecipientMismatch,
    #[msg("Reference account must match the signed reference and be read-only")]
    InvalidReference,
    #[msg("Agent limits: 1 to 4 unique mints, 0 to 8 unique recipients, max per payment <= daily cap, both > 0")]
    InvalidAgentLimits,
    #[msg("Agent expiry must be in the future")]
    InvalidAgentExpiry,
    #[msg("Invalid agent key")]
    InvalidAgent,
    #[msg("Account already in use")]
    AccountInUse,
    #[msg("Agent has been revoked")]
    AgentRevoked,
    #[msg("Agent policy has expired")]
    AgentExpired,
    #[msg("Mint not allowed for this agent")]
    MintNotAllowed,
    #[msg("Recipient not on this agent's allowlist")]
    RecipientNotAllowed,
    #[msg("Amount exceeds the agent's per-payment maximum")]
    OverPerPaymentMax,
    #[msg("Amount exceeds the agent's daily cap")]
    OverDailyCap,
    #[msg("Handle: 3 to 32 characters from [a-z0-9._-]")]
    InvalidHandle,
    #[msg("Alias already taken")]
    AliasTaken,
    #[msg("Alias belongs to another wallet")]
    NotAliasOwner,
    #[msg("Wrong rent refund account")]
    WrongRentPayer,
    #[msg("Chain tag: 1 to 32 printable ASCII bytes, no spaces")]
    InvalidChainTag,
    #[msg("The same passkey signed more than once")]
    DuplicateSigner,
    #[msg("This action needs more passkey approvals")]
    NotEnoughApprovals,
    #[msg("Approval threshold must be between 1 and the number of passkeys")]
    InvalidThreshold,
    #[msg("Removing this passkey would leave fewer passkeys than the approval threshold")]
    BelowThreshold,
    #[msg("Daily allowances: at most 4 unique mints, every amount greater than zero")]
    InvalidAllowances,
    #[msg("This charge is not open (paid, revoked or never created)")]
    ChargeNotOpen,
    #[msg("Payment does not match the charge: amount, mint or recipient")]
    ChargeMismatch,
    #[msg("Only the agent that created this charge can revoke it")]
    NotChargeCreator,
    #[msg("Not an agent policy or charge session of this wallet")]
    InvalidChargeAuthority,
    #[msg("Session key must be a 33-byte compressed P-256 key")]
    InvalidSessionKey,
    #[msg("Session expiry must be in the future and at most 12 hours away")]
    InvalidSessionExpiry,
    #[msg("The charges session has expired")]
    SessionExpired,
    #[msg("The device that opened this session is no longer on the wallet")]
    SessionDeviceRemoved,
    #[msg("The session key's signature is missing or does not match")]
    SessionSignatureMismatch,
    #[msg("The charges session is still valid")]
    SessionStillValid,
    #[msg("Delegations need an allowlisted delegate, an amount and an expiry: use ApproveDelegation")]
    ApproveNeedsExpiry,
    #[msg("This delegate is not an allowlisted settlement authority on this cluster")]
    DelegateNotAllowed,
    #[msg("Delegation expiry must be in the future and at most 30 days away")]
    InvalidDelegationExpiry,
    #[msg("The token account already has another delegate: revoke it first")]
    DelegateAlreadySet,
    #[msg("Delegation record does not match the wallet, token account, mint or delegate")]
    DelegationMismatch,
    #[msg("The delegation has not expired and is still in place")]
    DelegationStillValid,
    #[msg("Device history account does not match this wallet")]
    InvalidDeviceHistory,
    #[msg("Payment keys that end like a domain or a name-service name (.sol, .eth, .com, ...) are not accepted")]
    DomainLikeHandle,
    #[msg("This payment key is reserved: it looks like a bank, a payment brand, Niara or a support account")]
    ReservedHandle,
    #[msg("An agent can only propose a payment or a change of its own limits")]
    ProposalNotAllowed,
}
