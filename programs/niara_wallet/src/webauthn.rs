//! Owner-path authorization: a WebAuthn assertion verified by the secp256r1
//! precompile earlier in the same transaction, read back through the
//! instructions sysvar and checked field by field here.

use anchor_lang::{prelude::*, Discriminator};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use solana_sha256_hasher::{hash, hashv};

use crate::{
    error::WalletError,
    state::{Config, Wallet, P256_COMPRESSED_LEN},
};

pub const SECP256R1_PROGRAM_ID: Pubkey = pubkey!("Secp256r1SigVerify1111111111111111111111111");

/// Domain separator of the signed payload (versioned).
pub const EXECUTE_DOMAIN: &[u8] = b"niara-wallet:execute:v2";

// secp256r1 precompile layout (agave `solana-secp256r1-program`).
const OFFSETS_START: usize = 2;
const OFFSETS_SIZE: usize = 14;
const SIGNATURE_SIZE: usize = 64;

const AUTH_DATA_MIN_LEN: usize = 37; // rpIdHash(32) | flags(1) | signCount(4)
const FLAG_UP: u8 = 0x01;
const FLAG_UV: u8 = 0x04;

/// Unpadded base64url of a 32-byte hash.
pub const CHALLENGE_LEN: usize = 43;

/// What the browser returned, passed verbatim to `execute`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct WebAuthnAssertion {
    pub authenticator_data: Vec<u8>,
    pub client_data_json: Vec<u8>,
}

/// sha256(domain | len(chain_tag) u32 LE | chain_tag | program id | wallet |
/// len(action) u32 LE | action | nonce u64 LE | expires_at i64 LE).
pub fn execute_payload_hash(
    chain_tag: &[u8],
    program_id: &Pubkey,
    wallet: &Pubkey,
    action: &[u8],
    nonce: u64,
    expires_at: i64,
) -> [u8; 32] {
    hashv(&[
        EXECUTE_DOMAIN,
        &(chain_tag.len() as u32).to_le_bytes(),
        chain_tag,
        program_id.as_ref(),
        wallet.as_ref(),
        &(action.len() as u32).to_le_bytes(),
        action,
        &nonce.to_le_bytes(),
        &expires_at.to_le_bytes(),
    ])
    .to_bytes()
}

pub fn base64url_32(input: &[u8; 32]) -> [u8; CHALLENGE_LEN] {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; CHALLENGE_LEN];
    let mut o = 0;
    // 30 bytes = 10 full 3-byte groups -> 40 chars.
    for i in (0..30).step_by(3) {
        let n = (input[i] as u32) << 16 | (input[i + 1] as u32) << 8 | input[i + 2] as u32;
        out[o] = ALPHABET[(n >> 18) as usize & 63];
        out[o + 1] = ALPHABET[(n >> 12) as usize & 63];
        out[o + 2] = ALPHABET[(n >> 6) as usize & 63];
        out[o + 3] = ALPHABET[n as usize & 63];
        o += 4;
    }
    // Last 2 bytes -> 3 chars, no padding.
    let n = (input[30] as u32) << 16 | (input[31] as u32) << 8;
    out[o] = ALPHABET[(n >> 18) as usize & 63];
    out[o + 1] = ALPHABET[(n >> 12) as usize & 63];
    out[o + 2] = ALPHABET[(n >> 6) as usize & 63];
    out
}

/// Checks everything the owner path needs, except nonce and expiry (the
/// caller checks those against its own state):
/// - top-level call, exactly one `execute` in the transaction;
/// - exactly one secp256r1 precompile instruction, with one self-contained
///   signature, whose key is one of the wallet's passkeys;
/// - signed message == authenticatorData || sha256(clientDataJSON);
/// - clientDataJSON type, challenge (== base64url(payload_hash)), and no
///   cross-origin;
/// - the origin is one of the config's pairs, and authenticatorData's
///   rpIdHash is that same pair's hash;
/// - UP and UV flags.
pub fn verify_owner_assertion(
    instructions_sysvar: &AccountInfo,
    config: &Config,
    wallet: &Wallet,
    assertion: &WebAuthnAssertion,
    payload_hash: &[u8; 32],
) -> Result<()> {
    require!(
        anchor_lang::solana_program::instruction::get_stack_height() == 1,
        WalletError::CpiNotAllowed
    );

    let (pubkey, message) = load_single_precompile(instructions_sysvar)?;
    require!(wallet.has_passkey(&pubkey), WalletError::UnknownPasskey);

    let auth = &assertion.authenticator_data;
    let client_data_hash = hash(&assertion.client_data_json).to_bytes();
    require!(
        message.len() == auth.len() + 32
            && message[..auth.len()] == auth[..]
            && message[auth.len()..] == client_data_hash,
        WalletError::MessageMismatch
    );

    require!(auth.len() >= AUTH_DATA_MIN_LEN, WalletError::AuthenticatorDataTooShort);

    let client = parse_client_data(&assertion.client_data_json)?;
    require!(client.typ == b"webauthn.get", WalletError::WrongClientDataType);
    require!(
        client.challenge == base64url_32(payload_hash),
        WalletError::ChallengeMismatch
    );
    let rp = config
        .relying_party(client.origin)
        .ok_or(WalletError::OriginNotAllowed)?;
    require!(auth[..32] == rp.rp_id_hash, WalletError::RpIdMismatch);
    let flags = auth[32];
    require!(flags & FLAG_UP != 0, WalletError::UserNotPresent);
    require!(flags & FLAG_UV != 0, WalletError::UserNotVerified);
    require!(!client.cross_origin, WalletError::CrossOrigin);
    Ok(())
}

/// Scans every instruction of the transaction: exactly one secp256r1
/// precompile and exactly one `execute` of this program. Returns the
/// precompile's (pubkey, message).
fn load_single_precompile(sysvar: &AccountInfo) -> Result<([u8; P256_COMPRESSED_LEN], Vec<u8>)> {
    // Also validates that `sysvar` is the instructions sysvar.
    load_current_index_checked(sysvar)?;
    let count = {
        let data = sysvar.try_borrow_data()?;
        require!(data.len() >= 2, WalletError::PrecompileMalformed);
        u16::from_le_bytes([data[0], data[1]]) as usize
    };

    let mut precompile: Option<Vec<u8>> = None;
    let mut executes = 0usize;
    for i in 0..count {
        let ix = load_instruction_at_checked(i, sysvar)?;
        if ix.program_id == SECP256R1_PROGRAM_ID {
            require!(precompile.is_none(), WalletError::PrecompileCount);
            precompile = Some(ix.data);
        } else if ix.program_id == crate::ID
            && ix.data.get(..8) == Some(crate::instruction::Execute::DISCRIMINATOR)
        {
            executes += 1;
        }
    }
    require!(executes == 1, WalletError::ExecuteCount);
    let data = precompile.ok_or(WalletError::PrecompileCount)?;
    parse_precompile(&data)
}

fn read_u16(data: &[u8], at: usize) -> Result<u16> {
    let b = data
        .get(at..at + 2)
        .ok_or(WalletError::PrecompileMalformed)?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}

pub fn parse_precompile(data: &[u8]) -> Result<([u8; P256_COMPRESSED_LEN], Vec<u8>)> {
    require!(
        data.len() >= OFFSETS_START + OFFSETS_SIZE,
        WalletError::PrecompileMalformed
    );
    require!(data[0] == 1, WalletError::PrecompileSignatureCount);
    let o = OFFSETS_START;
    let sig_offset = read_u16(data, o)? as usize;
    let sig_ix = read_u16(data, o + 2)?;
    let pk_offset = read_u16(data, o + 4)? as usize;
    let pk_ix = read_u16(data, o + 6)?;
    let msg_offset = read_u16(data, o + 8)? as usize;
    let msg_size = read_u16(data, o + 10)? as usize;
    let msg_ix = read_u16(data, o + 12)?;
    require!(
        sig_ix == u16::MAX && pk_ix == u16::MAX && msg_ix == u16::MAX,
        WalletError::PrecompileExternalData
    );
    require!(
        data.len() >= sig_offset + SIGNATURE_SIZE,
        WalletError::PrecompileMalformed
    );
    let pubkey: [u8; P256_COMPRESSED_LEN] = data
        .get(pk_offset..pk_offset + P256_COMPRESSED_LEN)
        .ok_or(WalletError::PrecompileMalformed)?
        .try_into()
        .map_err(|_| WalletError::PrecompileMalformed)?;
    let message = data
        .get(msg_offset..msg_offset + msg_size)
        .ok_or(WalletError::PrecompileMalformed)?
        .to_vec();
    Ok((pubkey, message))
}

pub struct ClientData<'a> {
    pub typ: &'a [u8],
    pub challenge: &'a [u8],
    pub origin: &'a [u8],
    pub cross_origin: bool,
}

/// Minimal parser for the top-level object of clientDataJSON. Extracts
/// `type`, `challenge`, `origin` (strings without escapes, each exactly
/// once) and `crossOrigin` (boolean, optional). A `topOrigin` member means a
/// cross-origin iframe and is rejected. Other members are skipped.
pub fn parse_client_data(json: &[u8]) -> Result<ClientData<'_>> {
    let mut p = Parser { s: json, i: 0 };
    let mut typ = None;
    let mut challenge = None;
    let mut origin = None;
    let mut cross_origin = None;

    p.ws();
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return err!(WalletError::ClientDataMalformed);
    }
    loop {
        p.ws();
        let (key, key_escaped) = p.string()?;
        p.ws();
        p.expect(b':')?;
        p.ws();
        let slot = match (key_escaped, key) {
            (false, b"type") => Some(&mut typ),
            (false, b"challenge") => Some(&mut challenge),
            (false, b"origin") => Some(&mut origin),
            _ => None,
        };
        if let Some(slot) = slot {
            let (value, escaped) = p.string()?;
            require!(!escaped && slot.is_none(), WalletError::ClientDataMalformed);
            *slot = Some(value);
        } else if !key_escaped && key == b"crossOrigin" {
            require!(cross_origin.is_none(), WalletError::ClientDataMalformed);
            cross_origin = Some(p.boolean()?);
        } else if !key_escaped && key == b"topOrigin" {
            return err!(WalletError::CrossOrigin);
        } else {
            p.skip_value(0)?;
        }
        p.ws();
        match p.next() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return err!(WalletError::ClientDataMalformed),
        }
    }
    p.ws();
    require!(p.i == json.len(), WalletError::ClientDataMalformed);

    Ok(ClientData {
        typ: typ.ok_or(WalletError::ClientDataMalformed)?,
        challenge: challenge.ok_or(WalletError::ClientDataMalformed)?,
        origin: origin.ok_or(WalletError::ClientDataMalformed)?,
        cross_origin: cross_origin.unwrap_or(false),
    })
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

const MAX_JSON_DEPTH: usize = 8;

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }
    fn next(&mut self) -> Option<u8> {
        let c = self.peek();
        if c.is_some() {
            self.i += 1;
        }
        c
    }
    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }
    fn expect(&mut self, c: u8) -> Result<()> {
        require!(self.next() == Some(c), WalletError::ClientDataMalformed);
        Ok(())
    }
    /// Returns the raw bytes between the quotes and whether they hold escapes.
    fn string(&mut self) -> Result<(&'a [u8], bool)> {
        self.expect(b'"')?;
        let start = self.i;
        let mut escaped = false;
        loop {
            match self.next() {
                Some(b'"') => return Ok((&self.s[start..self.i - 1], escaped)),
                Some(b'\\') => {
                    escaped = true;
                    require!(self.next().is_some(), WalletError::ClientDataMalformed);
                }
                Some(c) if c < 0x20 => return err!(WalletError::ClientDataMalformed),
                Some(_) => {}
                None => return err!(WalletError::ClientDataMalformed),
            }
        }
    }
    fn literal(&mut self, lit: &[u8]) -> bool {
        if self.s.get(self.i..self.i + lit.len()) == Some(lit) {
            self.i += lit.len();
            true
        } else {
            false
        }
    }
    fn boolean(&mut self) -> Result<bool> {
        if self.literal(b"true") {
            Ok(true)
        } else if self.literal(b"false") {
            Ok(false)
        } else {
            err!(WalletError::ClientDataMalformed)
        }
    }
    fn skip_value(&mut self, depth: usize) -> Result<()> {
        require!(depth < MAX_JSON_DEPTH, WalletError::ClientDataMalformed);
        match self.peek() {
            Some(b'"') => self.string().map(|_| ()),
            Some(b't') | Some(b'f') => self.boolean().map(|_| ()),
            Some(b'n') => {
                require!(self.literal(b"null"), WalletError::ClientDataMalformed);
                Ok(())
            }
            Some(b'-' | b'0'..=b'9') => {
                while matches!(
                    self.peek(),
                    Some(b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
                ) {
                    self.i += 1;
                }
                Ok(())
            }
            Some(open @ (b'{' | b'[')) => {
                let close = if open == b'{' { b'}' } else { b']' };
                self.i += 1;
                self.ws();
                if self.peek() == Some(close) {
                    self.i += 1;
                    return Ok(());
                }
                loop {
                    self.ws();
                    if open == b'{' {
                        self.string()?;
                        self.ws();
                        self.expect(b':')?;
                        self.ws();
                    }
                    self.skip_value(depth + 1)?;
                    self.ws();
                    match self.next() {
                        Some(b',') => continue,
                        Some(c) if c == close => return Ok(()),
                        _ => return err!(WalletError::ClientDataMalformed),
                    }
                }
            }
            _ => err!(WalletError::ClientDataMalformed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_matches_reference() {
        // base64url(sha256("")) without padding.
        let h = hash(b"").to_bytes();
        assert_eq!(
            &base64url_32(&h),
            b"47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"
        );
    }

    #[test]
    fn parses_chrome_client_data() {
        let json = br#"{"type":"webauthn.get","challenge":"abc","origin":"https://wallet.niara.app","crossOrigin":false,"other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}"#;
        let c = parse_client_data(json).unwrap();
        assert_eq!(c.typ, b"webauthn.get");
        assert_eq!(c.challenge, b"abc");
        assert_eq!(c.origin, b"https://wallet.niara.app");
        assert!(!c.cross_origin);
    }

    #[test]
    fn rejects_duplicates_escapes_and_trailing_data() {
        assert!(parse_client_data(br#"{"type":"webauthn.get","type":"x","challenge":"a","origin":"o"}"#).is_err());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a","origin":"o\/x"}"#).is_err());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a","origin":"o"} x"#).is_err());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a"}"#).is_err());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a","origin":"o","crossOrigin":true}"#).map(|c| c.cross_origin).unwrap());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a","origin":"o","topOrigin":"t"}"#).is_err());
        assert!(parse_client_data(br#"{"type":"webauthn.get","challenge":"a","origin":"o","x":{"y":[1,2,{"z":null}]}}"#).is_ok());
    }
}
