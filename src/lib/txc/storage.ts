import type { EncryptedBlob } from "./crypto";

const KEY = "txc-wallet-vault-v1";

export interface VaultPayload {
  // Either a BIP39 mnemonic OR a list of imported WIFs (or both).
  mnemonic?: string;
  imported?: { wif: string; label?: string }[];
  // Number of derived receive addresses to show by default.
  derivedCount: number;
  createdAt: number;
}

export function loadVault(): EncryptedBlob | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as EncryptedBlob;
  } catch {
    return null;
  }
}

export function saveVault(blob: EncryptedBlob): void {
  localStorage.setItem(KEY, JSON.stringify(blob));
}

export function wipeVault(): void {
  localStorage.removeItem(KEY);
}

export function hasVault(): boolean {
  return loadVault() !== null;
}
