// Minimal Borsh writer: exactly the encodings the niara_wallet program uses.
import type { PublicKey } from "@solana/web3.js";

export class Writer {
  private chunks: Uint8Array[] = [];
  private size = 0;

  bytes(b: Uint8Array): this {
    this.chunks.push(Uint8Array.from(b));
    this.size += b.length;
    return this;
  }
  fixed(b: Uint8Array, len: number): this {
    if (b.length !== len) throw new Error(`expected ${len} bytes, got ${b.length}`);
    return this.bytes(b);
  }
  u8(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new Error("u8 out of range");
    return this.bytes(Uint8Array.of(v));
  }
  u32(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Error("u32 out of range");
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return this.bytes(b);
  }
  u64(v: bigint | number): this {
    const n = BigInt(v);
    if (n < 0n || n > 0xffffffffffffffffn) throw new Error("u64 out of range");
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, n, true);
    return this.bytes(b);
  }
  i64(v: bigint | number): this {
    const n = BigInt(v);
    if (n < -(1n << 63n) || n >= 1n << 63n) throw new Error("i64 out of range");
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, n, true);
    return this.bytes(b);
  }
  pubkey(k: PublicKey): this {
    return this.fixed(k.toBytes(), 32);
  }
  optionPubkey(k: PublicKey | null | undefined): this {
    return k ? this.u8(1).pubkey(k) : this.u8(0);
  }
  vecBytes(b: Uint8Array): this {
    return this.u32(b.length).bytes(b);
  }
  string(s: string): this {
    return this.vecBytes(new TextEncoder().encode(s));
  }
  vec<T>(items: readonly T[], each: (w: this, item: T) => void): this {
    this.u32(items.length);
    for (const it of items) each(this, it);
    return this;
  }
  finish(): Uint8Array {
    const out = new Uint8Array(this.size);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}
