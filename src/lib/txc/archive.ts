// Local-only archive list (addresses hidden from the main account list).
// Kept outside the encrypted vault so toggling doesn't require the passphrase.
const KEY = "txc-wallet-archive-v1";

function read(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(arr) ? (arr as string[]) : []);
  } catch {
    return new Set();
  }
}

function write(set: Set<string>): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify([...set]));
}

export function loadArchived(): Set<string> {
  return read();
}

export function setArchived(address: string, archived: boolean): Set<string> {
  const set = read();
  if (archived) set.add(address);
  else set.delete(address);
  write(set);
  return set;
}
