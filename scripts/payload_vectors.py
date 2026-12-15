#!/usr/bin/env python3
"""Third, independent implementation of the niara_wallet execute payload.

Recomputes the vectors pinned in
  programs/niara_wallet/tests/test_config_wallet.rs (payload_vectors_match_client)
  client/test/program.test.ts                       ("payload hash vectors ...")
from the spec alone (standard library only) and fails if any differs.

payload = sha256("niara-wallet:execute:v2"
                 || u32 LE len(chain_tag) || chain_tag
                 || program id || wallet
                 || u32 LE len(action) || borsh(action)
                 || u64 LE nonce || i64 LE expires_at)

execute_proposal (W7j) signs the proposing agent too:
payload = sha256("niara-wallet:execute-origin:v1"
                 || u32 LE len(chain_tag) || chain_tag
                 || program id || wallet || origin agent
                 || u32 LE len(action) || borsh(action)
                 || u64 LE nonce || i64 LE expires_at)

Usage: python3 scripts/payload_vectors.py
"""
import hashlib
import struct
import sys

PROGRAM_ID = "62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA"
DOMAIN = b"niara-wallet:execute:v2"
ORIGIN_DOMAIN = b"niara-wallet:execute-origin:v1"
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58decode(s: str) -> bytes:
    n = 0
    for c in s:
        n = n * 58 + B58.index(c)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    pad = len(s) - len(s.lstrip("1"))
    out = b"\0" * pad + raw
    assert len(out) == 32, "not a 32-byte key"
    return out


def key(n: int) -> bytes:
    return bytes([n]) * 32


def u8(v): return struct.pack("<B", v)
def u32(v): return struct.pack("<I", v)
def u64(v): return struct.pack("<Q", v)
def i64(v): return struct.pack("<q", v)
def opt_key(k): return b"\0" if k is None else b"\1" + k


# WalletAction variant indices (programs/niara_wallet/src/actions.rs).
TRANSFER_TOKEN = 1
ADD_AGENT = 6
SET_POLICY = 11


def transfer_token(mint, recipient, amount, decimals, reference):
    return u8(TRANSFER_TOKEN) + mint + recipient + u64(amount) + u8(decimals) + opt_key(reference)


def add_agent(agent, mints, recipients, expires_at):
    body = u32(len(mints)) + b"".join(m + u64(mx) + u64(cap) for m, mx, cap in mints)
    body += u32(len(recipients)) + b"".join(recipients)
    return u8(ADD_AGENT) + agent + body + i64(expires_at)


def set_policy(threshold, sol_daily_allowance, allowances):
    body = u8(threshold) + u64(sol_daily_allowance)
    body += u32(len(allowances)) + b"".join(m + u64(a) for m, a in allowances)
    return u8(SET_POLICY) + body


def payload_hash(chain_tag: str, wallet: bytes, action: bytes, nonce: int, expires_at: int, origin: bytes | None = None) -> str:
    tag = chain_tag.encode()
    data = (
        (DOMAIN if origin is None else ORIGIN_DOMAIN)
        + u32(len(tag)) + tag
        + b58decode(PROGRAM_ID) + wallet
        + (b"" if origin is None else origin)
        + u32(len(action)) + action
        + u64(nonce) + i64(expires_at)
    )
    return hashlib.sha256(data).hexdigest()


WALLET = key(7)
EXPIRES = 1_795_781_100
TRANSFER = transfer_token(key(1), key(2), 1_234_567, 6, key(3))
AGENT = add_agent(key(4), [(key(1), 100, 250)], [key(2)], 1_796_000_000)
POLICY = set_policy(2, 1_000_000_000, [(key(1), 500_000_000)])

# (label, chain tag, action, nonce, expected[, origin agent])
VECTORS = [
    ("transfer devnet", "solana:devnet", TRANSFER, 5,
     "db992b5396eb60e305d0d82fe6c02eb36a9109621d2cd7bd5b5ca5bad464779d"),
    ("agent devnet", "solana:devnet", AGENT, 0,
     "7a7de30763fab2e843e3e239f0f3ad2264e414456d765ad7b33731cc5f7b7858"),
    ("transfer mainnet", "solana:mainnet", TRANSFER, 5,
     "f5485271f0382ec2f211e47f9428a437ad1bb859c7ba95d875b897aef186afe7"),
    ("set policy devnet", "solana:devnet", POLICY, 3,
     "05d4f7d65df75229a8a9dce414c154f5ca7d795705d2343c18fd8434f1018480"),
    ("proposal devnet", "solana:devnet", TRANSFER, 5,
     "e2be7b25582f103d250572cd7fa205016cbd58cde0e6f3c5b84a40ed9c282543", key(4)),
]


def main() -> int:
    bad = 0
    for label, tag, action, nonce, expected, *origin in VECTORS:
        got = payload_hash(tag, WALLET, action, nonce, EXPIRES, origin[0] if origin else None)
        ok = got == expected
        bad += not ok
        print(f"{'ok ' if ok else 'BAD'} {label:17} {got}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
