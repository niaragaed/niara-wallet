// "Export contacts" (W7c task C): the decrypted list as a JSON file, built and saved on this device
// only. Nothing here touches the network: the file goes from memory to the browser's download.
import type { ContactEntry } from "./contacts-crypto.ts";

export const EXPORT_FORMAT = "niara-wallet-contacts";

export interface ContactsExport {
  format: typeof EXPORT_FORMAT;
  version: 1;
  /** TESTNET ONLY: the network these payment keys and addresses belong to. */
  network: string;
  wallet: string;
  exportedAt: string;
  contacts: { name: string; kind: ContactEntry["kind"]; target: string; address: string; favourite: boolean; updatedAt: string | null }[];
}

/** The export document (sorted as the list shows it is the caller's choice; the order is kept). */
export function buildContactsExport(list: readonly ContactEntry[], wallet: string, network: string, now: Date): ContactsExport {
  return {
    format: EXPORT_FORMAT,
    version: 1,
    network,
    wallet,
    exportedAt: now.toISOString(),
    contacts: list.map((c) => ({
      name: c.name,
      kind: c.kind,
      target: c.target,
      address: c.address,
      favourite: c.fav,
      updatedAt: c.at > 0 ? new Date(c.at * 1000).toISOString() : null,
    })),
  };
}

export function exportFileName(now: Date): string {
  return `niara-contacts-${now.toISOString().slice(0, 10)}.json`;
}

/** Saves the export as a file through the browser (an object URL, revoked right after). */
export function downloadContactsExport(doc: ContactsExport, now: Date): void {
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFileName(now);
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
