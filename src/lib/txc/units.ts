import { TXC_DECIMALS } from "./network";

const SATS_PER_TXC = 10 ** TXC_DECIMALS;

export function satsToTxc(sats: number | bigint): string {
  const n = typeof sats === "bigint" ? Number(sats) : sats;
  return (n / SATS_PER_TXC).toFixed(8).replace(/\.?0+$/, "");
}

export function txcToSats(txc: string): number {
  const trimmed = txc.trim();
  if (!/^\d+(\.\d{1,8})?$/.test(trimmed)) {
    throw new Error("Invalid TXC amount");
  }
  const [whole, frac = ""] = trimmed.split(".");
  const padded = (frac + "00000000").slice(0, 8);
  return Number(whole) * SATS_PER_TXC + Number(padded);
}

export function formatTxc(sats: number): string {
  return `${satsToTxc(sats)} TXC`;
}
