"use client";

// A multi-device setup started at wallet creation and not finished yet: the
// number of devices the user chose. Kept in this browser only; the on-chain
// policy is the truth (the wallet stays 1-device until set_policy runs).
import { useSyncExternalStore } from "react";
import type { PublicKey } from "@solana/web3.js";

const KEY = "niara-wallet:setup:v1";
const EVENT = "niara-setup-change";

interface Stored {
  wallet: string;
  devices: number;
}

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function saveSetup(wallet: PublicKey, devices: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ wallet: wallet.toBase58(), devices } satisfies Stored));
  } catch {
    // storage unavailable: the user can still finish in Settings
  }
  window.dispatchEvent(new Event(EVENT));
}

export function clearSetup(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Devices chosen for `wallet` if its setup is still pending, else null. */
export function usePendingSetup(wallet: PublicKey | null): number | null {
  const raw = useSyncExternalStore(subscribe, read, () => "");
  if (!raw || !wallet) return null;
  try {
    const s = JSON.parse(raw) as Stored;
    return s.wallet === wallet.toBase58() && Number.isInteger(s.devices) && s.devices >= 2 && s.devices <= 4 ? s.devices : null;
  } catch {
    return null;
  }
}
