import { TXC_DECIMALS } from "./network";

const SATS_PER_TXC = 10n ** BigInt(TXC_DECIMALS);

export function satsToTxc(sats: number | bigint): string {
  const n = typeof sats === "bigint" ? sats : BigInt(Math.trunc(sats));
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = abs / SATS_PER_TXC;
  const frac = (abs % SATS_PER_TXC).toString().padStart(TXC_DECIMALS, "0");
  const trimmed = frac.replace(/0+$/, "");
  const body = trimmed ? `${whole.toString()}.${trimmed}` : whole.toString();
  return neg ? `-${body}` : body;
}

export function txcToSats(txc: string): number {
  const trimmed = txc.trim();
  if (!/^\d+(\.\d{1,8})?$/.test(trimmed)) {
    throw new Error("Invalid TXC amount");
  }
  const [whole, frac = ""] = trimmed.split(".");
  const padded = (frac + "00000000").slice(0, 8);
  const total = BigInt(whole) * SATS_PER_TXC + BigInt(padded);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Amount exceeds safe integer range");
  }
  return Number(total);
}

export function formatTxc(sats: number | bigint): string {
  return `${satsToTxc(sats)} TXC`;
}

/** Compact display: thousands-separated, max N decimals (default 3), trailing zeros trimmed. */
export function satsToTxcShort(sats: number | bigint, maxDecimals = 3): string {
  const full = satsToTxc(sats);
  const neg = full.startsWith("-");
  const body = neg ? full.slice(1) : full;
  const [whole, frac = ""] = body.split(".");
  const wholeFmt = BigInt(whole).toLocaleString();
  const fracTrimmed = frac.slice(0, maxDecimals).replace(/0+$/, "");
  const out = fracTrimmed ? `${wholeFmt}.${fracTrimmed}` : wholeFmt;
  return neg ? `-${out}` : out;
}
