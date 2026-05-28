import type { EncryptedBlob } from "./crypto";

const KEY = "txc-wallet-vault-v1";

export interface VaultPayload {
  // Primary HD seed.
  mnemonic?: string;
  // Additional HD seeds (each independently derives its own accounts).
  extraSeeds?: { mnemonic: string; label?: string; derivedCount: number }[];
  // Imported single-key WIFs.
  imported?: { wif: string; label?: string }[];
  // Number of derived receive addresses on the PRIMARY mnemonic.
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
