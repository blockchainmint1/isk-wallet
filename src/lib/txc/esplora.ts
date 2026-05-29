import { TXC_API_BASE } from "./network";

export interface AddressStats {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
}
export interface AddressInfo {
  address: string;
  chain_stats: AddressStats;
  mempool_stats: AddressStats;
}
export interface Utxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}
export interface TxVin {
  txid: string;
  vout: number;
  is_coinbase?: boolean;
  prevout?: { scriptpubkey_address?: string; value: number };
}

export const COINBASE_MATURITY = 100;
export interface TxVout {
  scriptpubkey: string;
  scriptpubkey_address?: string;
  scriptpubkey_type?: string;
  value: number;
}
export interface Tx {
  txid: string;
  version: number;
  locktime: number;
  vin: TxVin[];
  vout: TxVout[];
  fee: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${TXC_API_BASE}${path}`);
  if (!res.ok) throw new Error(`Esplora ${path} ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

export const esplora = {
  tipHeight: () => get<number>("/blocks/tip/height"),
  feeRates: () =>
    get<Record<string, number>>("/v1/fees/recommended").catch(() => ({
      fastestFee: 5,
      halfHourFee: 3,
      hourFee: 2,
      economyFee: 1,
      minimumFee: 1,
    })),
  addressInfo: (a: string) => get<AddressInfo>(`/address/${a}`),
  addressUtxos: (a: string) => get<Utxo[]>(`/address/${a}/utxo`),
  addressTxs: (a: string) => get<Tx[]>(`/address/${a}/txs`),
  txHex: (txid: string) => get<string>(`/tx/${txid}/hex`),
  async broadcast(rawHex: string): Promise<string> {
    const res = await fetch(`${TXC_API_BASE}/tx`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: rawHex,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `Broadcast failed (${res.status})`);
    return text.trim();
  },
};

export function addressBalanceSats(info: AddressInfo): {
  confirmed: number;
  unconfirmed: number;
  total: number;
} {
  const confirmed =
    info.chain_stats.funded_txo_sum - info.chain_stats.spent_txo_sum;
  const unconfirmed =
    info.mempool_stats.funded_txo_sum - info.mempool_stats.spent_txo_sum;
  return { confirmed, unconfirmed, total: confirmed + unconfirmed };
}
