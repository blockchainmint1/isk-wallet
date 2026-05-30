// Local-only account ordering (addresses in display order).
// Kept outside the encrypted vault so reordering doesn't require the passphrase.
const KEY = "txc-wallet-order-v1";

export function loadOrder(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? (arr as string[]).filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function saveOrder(addresses: string[]): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(addresses));
}

/** Sort accounts by saved order; unknown addresses go to the end in their original order. */
export function applyOrder<T extends { address: string }>(items: T[], order: string[]): T[] {
  if (order.length === 0) return items;
  const rank = new Map(order.map((a, i) => [a, i] as const));
  return [...items].sort((a, b) => {
    const ra = rank.has(a.address) ? rank.get(a.address)! : Number.POSITIVE_INFINITY;
    const rb = rank.has(b.address) ? rank.get(b.address)! : Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
    return 0;
  });
}
