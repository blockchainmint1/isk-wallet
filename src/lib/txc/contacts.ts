// Local-only address book. Lives in localStorage, outside the encrypted vault,
// so editing never requires the passphrase.
import { useEffect, useState } from "react";

const KEY = "txc-wallet-contacts-v1";
const EVENT = "txc:contacts-changed";

export interface Contact {
  address: string;
  label: string;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

function read(): Contact[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return (arr as Contact[]).filter(
      (c) => c && typeof c.address === "string" && typeof c.label === "string",
    );
  } catch {
    return [];
  }
}

function write(list: Contact[]): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(list));
  window.dispatchEvent(new Event(EVENT));
}

export function listContacts(): Contact[] {
  return read().sort((a, b) => a.label.localeCompare(b.label));
}

export function getContact(address: string): Contact | null {
  const addr = address.trim();
  return read().find((c) => c.address === addr) ?? null;
}

export function upsertContact(input: { address: string; label: string; notes?: string }): Contact {
  const list = read();
  const addr = input.address.trim();
  const label = input.label.trim();
  if (!addr) throw new Error("Address is required");
  if (!label) throw new Error("Label is required");
  const now = Date.now();
  const i = list.findIndex((c) => c.address === addr);
  const next: Contact =
    i >= 0
      ? { ...list[i], label, notes: input.notes?.trim() || undefined, updatedAt: now }
      : { address: addr, label, notes: input.notes?.trim() || undefined, createdAt: now, updatedAt: now };
  if (i >= 0) list[i] = next;
  else list.push(next);
  write(list);
  return next;
}

export function removeContact(address: string): void {
  const addr = address.trim();
  write(read().filter((c) => c.address !== addr));
}

/** React hook — reactive snapshot of all contacts. */
export function useContacts(): Contact[] {
  const [items, setItems] = useState<Contact[]>(() => listContacts());
  useEffect(() => {
    const refresh = () => setItems(listContacts());
    window.addEventListener(EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return items;
}
