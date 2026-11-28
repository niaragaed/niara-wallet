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

Usage: python3 scripts/payload_vectors.py
"""
import hashlib
import struct
import sys

PROGRAM_ID = "62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA"
DOMAIN = b"niara-wallet:execute:v2"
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


def set_policy(threshold, sol_high_value, high_values):
    body = u8(threshold)
    body += b"\0" if sol_high_value is None else b"\1" + u64(sol_high_value)
    body += u32(len(high_values)) + b"".join(m + u64(a) for m, a in high_values)
    return u8(SET_POLICY) + body


def payload_hash(chain_tag: str, wallet: bytes, action: bytes, nonce: int, expires_at: int) -> str:
    tag = chain_tag.encode()
    data = (
        DOMAIN
        + u32(len(tag)) + tag
        + b58decode(PROGRAM_ID) + wallet
        + u32(len(action)) + action
        + u64(nonce) + i64(expires_at)
    )
    return hashlib.sha256(data).hexdigest()


WALLET = key(7)
EXPIRES = 1_795_781_100
TRANSFER = transfer_token(key(1), key(2), 1_234_567, 6, key(3))
AGENT = add_agent(key(4), [(key(1), 100, 250)], [key(2)], 1_796_000_000)
POLICY = set_policy(2, 1_000_000_000, [(key(1), 500_000_000)])

# (label, chain tag, action, nonce, expected)
VECTORS = [
    ("transfer devnet", "solana:devnet", TRANSFER, 5,
     "db992b5396eb60e305d0d82fe6c02eb36a9109621d2cd7bd5b5ca5bad464779d"),
    ("agent devnet", "solana:devnet", AGENT, 0,
     "7a7de30763fab2e843e3e239f0f3ad2264e414456d765ad7b33731cc5f7b7858"),
    ("transfer mainnet", "solana:mainnet", TRANSFER, 5,
     "f5485271f0382ec2f211e47f9428a437ad1bb859c7ba95d875b897aef186afe7"),
    ("set policy devnet", "solana:devnet", POLICY, 3,
     "3dd5a076e0d2d6e86eb39602036222b5b1e734c7dbd6d895372765069829f0a7"),
]


def main() -> int:
    bad = 0
    for label, tag, action, nonce, expected in VECTORS:
        got = payload_hash(tag, WALLET, action, nonce, EXPIRES)
        ok = got == expected
        bad += not ok
        print(f"{'ok ' if ok else 'BAD'} {label:17} {got}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
