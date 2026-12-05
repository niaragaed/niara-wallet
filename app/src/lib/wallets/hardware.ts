// Hardware wallets used directly from /c/<reference>:
//   Trezor: Trezor Connect 10 (popup), solanaGetAddress + solanaSignTransaction (connect.trezor.io/10).
//   Ledger: Ledger's Device Management Kit over WebHID (Chromium desktop only; Ledger: mobile
//           browsers are not supported) with the Solana signer kit.
// Both sign the message of /api/pay's transaction; the page attaches that signature, checks it, and
// sends the exact bytes through /api/rpc (only a charge payment of that shape passes). Loaded on demand.
import { PublicKey, Transaction } from "@solana/web3.js";
import { PayError, classifyWalletError, requestPayment, sendSigned, type PayTarget } from "./pay.ts";

/** Solana's standard account path (BIP44 coin 501), the first account. */
export const SOLANA_PATH = "44'/501'/0'/0'";

export interface HardwareSigner {
  name: string;
  address: string;
  pay: () => Promise<string>;
  disconnect?: () => Promise<void>;
}

/** Attaches a device's signature to /api/pay's transaction; refuses a signature that does not verify. */
export function attachSignature(unsigned: Transaction, signer: PublicKey, signature: Uint8Array): Transaction {
  const tx = Transaction.from(unsigned.serialize({ requireAllSignatures: false, verifySignatures: false }));
  tx.addSignature(signer, Buffer.from(signature));
  if (!tx.verifySignatures(true)) throw new PayError("failed", "the device signature does not match this payment");
  return tx;
}

/** Signs and sends /api/pay's transaction for `account` with `sign` (message bytes -> signature). */
export async function payWithDevice(target: PayTarget, account: PublicKey, sign: (message: Uint8Array, unsigned: Transaction) => Promise<Uint8Array>, send: (raw: Buffer) => Promise<string>, fetcher?: typeof fetch): Promise<string> {
  const unsigned = await requestPayment(target, account, fetcher);
  let signature: Uint8Array;
  try {
    signature = await sign(unsigned.serializeMessage(), unsigned);
  } catch (e) {
    throw classifyWalletError(e);
  }
  return sendSigned(attachSignature(unsigned, account, signature), send);
}

// ---------------------------------------------------------------- Trezor

/** Trezor Connect 10 requires a contact email and the app's URL in its manifest. */
export const TREZOR_MANIFEST_EMAIL = (process.env.NEXT_PUBLIC_TREZOR_MANIFEST_EMAIL ?? "").trim();

type TrezorApi = typeof import("@trezor/connect-web").default;
let trezorReady: Promise<TrezorApi> | null = null;

async function trezor(origin: string): Promise<TrezorApi> {
  if (!TREZOR_MANIFEST_EMAIL) throw new PayError("unsupported", "Trezor is not set up on this server");
  trezorReady ??= import("@trezor/connect-web").then(async ({ default: api }) => {
    await api.init({ manifest: { appName: "Niara Wallet", appUrl: origin, email: TREZOR_MANIFEST_EMAIL }, coreMode: "auto" });
    return api;
  });
  return trezorReady;
}

/** A Trezor Connect response: its payload, or the device's error in plain categories. */
export function trezorResult<T>(r: { success: true; payload: T } | { success: false; error: unknown }): T {
  if (r.success) return r.payload;
  const e = r.error as { error?: unknown; message?: unknown; code?: unknown } | string;
  const text = typeof e === "string" ? e : String(e?.error ?? e?.message ?? "Trezor error");
  throw classifyWalletError(Object.assign(new Error(text), { code: typeof e === "string" ? undefined : e?.code }));
}

export async function connectTrezor(target: PayTarget, send: (raw: Buffer) => Promise<string>, origin: string): Promise<HardwareSigner> {
  const api = await trezor(origin);
  const path = `m/${SOLANA_PATH}`;
  const { address } = trezorResult<{ address: string }>(await api.solanaGetAddress({ path, showOnTrezor: false }));
  const account = new PublicKey(address);
  return {
    name: "Trezor",
    address,
    pay: () =>
      payWithDevice(target, account, async (message) => {
        const signed = trezorResult<{ signature: string }>(
          await api.solanaSignTransaction({ path, serializedTx: Buffer.from(message).toString("hex"), additionalInfo: { isDevnet: true } }),
        );
        return Buffer.from(signed.signature, "hex");
      }, send),
  };
}

// ---------------------------------------------------------------- Ledger

/** Resolves with the device action's output, or rejects with its error. */
function deviceAction<T>(action: { observable: { subscribe: (o: { next: (s: unknown) => void; error: (e: unknown) => void }) => { unsubscribe: () => void } } }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const sub = action.observable.subscribe({
      next: (s) => {
        const state = s as { status: string; output?: T; error?: unknown };
        if (state.status === "completed") {
          sub?.unsubscribe();
          resolve(state.output as T);
        } else if (state.status === "error" || state.status === "stopped") {
          sub?.unsubscribe();
          reject(state.error ?? new Error("the Ledger action stopped"));
        }
      },
      error: reject,
    });
  });
}

export async function connectLedger(target: PayTarget, send: (raw: Buffer) => Promise<string>): Promise<HardwareSigner> {
  if (typeof navigator === "undefined" || !("hid" in navigator)) throw new PayError("unsupported", "WebHID is not available in this browser");
  const [{ DeviceManagementKitBuilder }, { webHidTransportFactory }, { SignerSolanaBuilder }] = await Promise.all([
    import("@ledgerhq/device-management-kit"),
    import("@ledgerhq/device-transport-kit-web-hid"),
    import("@ledgerhq/device-signer-kit-solana"),
  ]);
  const dmk = new DeviceManagementKitBuilder().addTransport(webHidTransportFactory).build();
  try {
    const device = await new Promise<Parameters<typeof dmk.connect>[0]["device"]>((resolve, reject) => {
      const sub = dmk.startDiscovering({}).subscribe({
        next: (d) => {
          sub.unsubscribe();
          resolve(d);
        },
        error: reject,
      });
    });
    const sessionId = await dmk.connect({ device });
    const signer = new SignerSolanaBuilder({ dmk, sessionId }).build();
    const address = await deviceAction<string>(signer.getAddress(SOLANA_PATH));
    const account = new PublicKey(address);
    return {
      name: "Ledger",
      address,
      pay: () => payWithDevice(target, account, (_message, unsigned) => deviceAction<Uint8Array>(signer.signTransaction(SOLANA_PATH, unsigned.serializeMessage())), send),
      disconnect: async () => {
        await dmk.disconnect({ sessionId }).catch(() => undefined);
        dmk.close();
      },
    };
  } catch (e) {
    dmk.close();
    throw classifyWalletError(e);
  }
}
