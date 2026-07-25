// ISK fiat price via api.mempool.iskandercoin.com `/api/v1/prices`.
// Same shape as mempool.space prices endpoint.

export interface PriceSnapshot {
  time: number;
  USD: number;
  EUR?: number;
  GBP?: number;
  CAD?: number;
  AUD?: number;
  JPY?: number;
}

let cached: { at: number; data: PriceSnapshot } | null = null;
const TTL_MS = 60_000;

const PRICE_URL = "https://api.mempool.iskandercoin.com/api/v1/prices";

export async function fetchTxcPrice(): Promise<PriceSnapshot | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.data;
  try {
    const res = await fetch(PRICE_URL);
    if (!res.ok) return cached?.data ?? null;
    const data = (await res.json()) as PriceSnapshot;
    if (typeof data?.USD !== "number" || !isFinite(data.USD) || data.USD <= 0) {
      return cached?.data ?? null;
    }
    cached = { at: Date.now(), data };
    return data;
  } catch {
    return cached?.data ?? null;
  }
}

export function formatUsd(usd: number | null | undefined): string {
  if (usd == null || !isFinite(usd)) return "—";
  const abs = Math.abs(usd);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return `$${usd.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function satsToUsd(sats: number, usdPerTxc: number | null | undefined): number | null {
  if (usdPerTxc == null || !isFinite(usdPerTxc)) return null;
  return (sats / 1e8) * usdPerTxc;
}

