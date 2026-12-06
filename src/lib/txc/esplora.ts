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

export class EsploraHttpError extends Error {
  constructor(public readonly path: string, public readonly status: number, public readonly body: string) {
    super(`Esplora ${path} ${status}`);
  }
}

// The node behind the explorer refuses work when overloaded and the explorer
// reports that as an error (often a 404), so it is not proof something is missing.
const BUSY_BODY_RE = /work queue depth|rpc response/i;
const BUSY_RETRY_DELAYS_MS = [300, 700, 1500];

/** True when an explorer failure means "busy, ask again", not "does not exist". */
export function isExplorerBusy(err: unknown): boolean {
  if (!(err instanceof EsploraHttpError)) return true; // network failure
  return err.status === 429 || err.status >= 500 || BUSY_BODY_RE.test(err.body);
}

async function get<T>(path: string): Promise<T> {
  let res = await fetch(`${TXC_API_BASE}${path}`);
  let body = "";
  for (let attempt = 0; !res.ok; attempt++) {
    body = await res.text().catch(() => "");
    const busy = res.status === 429 || res.status === 503 || BUSY_BODY_RE.test(body);
    if (!busy || attempt >= BUSY_RETRY_DELAYS_MS.length) break;
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_DELAYS_MS[attempt]));
    res = await fetch(`${TXC_API_BASE}${path}`);
  }
  if (!res.ok) throw new EsploraHttpError(path, res.status, body);
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

const TOO_MANY_UTXOS_RE = /too many.*unspent/i;

// Per-session cache: coinbase-ness of a tx never changes.
const coinbaseCache = new Map<string, boolean>();

// Several selected outputs can share a parent transaction. Share its lookup
// while signing, and retry a missing result through the alternate ISK host.
const pendingHexLookups = new Map<string, Promise<string>>();
// Confirmed parents never change, so a verified result is reused for the session.
const verifiedHex = new Map<string, string>();

// A send with many inputs needs one parent per input. The node behind the
// explorer answers a burst with "Work queue depth exceeded" (surfaced as 404),
// so lookups run a few at a time and a refused one is retried after a pause.
const MAX_PARALLEL_HEX_LOOKUPS = 3;
const HEX_RETRY_DELAYS_MS = [300, 700, 1500];
let activeHexLookups = 0;
const hexLookupQueue: Array<() => void> = [];

async function withHexSlot<T>(run: () => Promise<T>): Promise<T> {
  if (activeHexLookups >= MAX_PARALLEL_HEX_LOOKUPS) {
    await new Promise<void>((resolve) => hexLookupQueue.push(resolve));
  } else {
    activeHexLookups++;
  }
  try {
    return await run();
  } finally {
    const next = hexLookupQueue.shift();
    if (next) next();
    else activeHexLookups--;
  }
}

const isBusyStatus = (status: number) => status === 404 || status === 429 || status >= 500;

/** One pass over both hosts; undefined means "busy or missing, worth another try". */
async function fetchHexOnce(key: string): Promise<string | undefined> {
  for (const base of [TXC_API_BASE, "https://api.mempool.iskandercoin.com/api"]) {
    let response: Response;
    try {
      response = await fetch(`${base}/tx/${key}/hex`);
    } catch {
      continue;
    }
    if (response.ok) return response.text();
    if (!isBusyStatus(response.status)) {
      throw new EsploraHttpError(`/tx/${key}/hex`, response.status, await response.text().catch(() => ""));
    }
  }
  return undefined;
}

async function transactionHex(txid: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(txid)) throw new Error("Invalid transaction ID");
  const key = txid.toLowerCase();
  const known = verifiedHex.get(key);
  if (known) return known;
  const existing = pendingHexLookups.get(key);
  if (existing) return existing;

  const lookup = withHexSlot(async () => {
    let hex: string | undefined;
    for (let attempt = 0; ; attempt++) {
      hex = await fetchHexOnce(key);
      if (hex !== undefined || attempt >= HEX_RETRY_DELAYS_MS.length) break;
      await new Promise((resolve) => setTimeout(resolve, HEX_RETRY_DELAYS_MS[attempt]));
    }
    if (hex === undefined) {
      throw new Error(
        "The explorer cannot retrieve a transaction needed to prepare this send. Nothing was sent. Please try again shortly; if it continues, the explorer needs attention.",
      );
    }
    const clean = hex.trim();
    if (!/^(?:[a-f0-9]{2})+$/i.test(clean)) {
      throw new Error("The explorer returned invalid transaction data. Nothing was sent. Please try again shortly.");
    }
    const { Transaction } = await import("bitcoinjs-lib");
    if (Transaction.fromHex(clean).getId() !== key) {
      throw new Error("The explorer returned a different transaction. Nothing was sent.");
    }
    verifiedHex.set(key, clean);
    return clean;
  });
  pendingHexLookups.set(key, lookup);
  try {
    return await lookup;
  } finally {
    pendingHexLookups.delete(key);
  }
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
  /** Raw indexer view — may still include outpoints our own pending txs spend. */
  addressUtxosRaw: async (a: string): Promise<Utxo[]> => {
    try {
      return await get<Utxo[]>(`/address/${a}/utxo`);
    } catch (err) {
      if (
        err instanceof EsploraHttpError &&
        err.status === 400 &&
        TOO_MANY_UTXOS_RE.test(err.body)
      ) {
        const { rebuildUtxosFromHistory } = await import("./utxo-rebuild");
        return rebuildUtxosFromHistory(a);
      }
      throw err;
    }
  },
  /**
   * Spendable view: the indexer's UTXO set minus outpoints we already spent in
   * a broadcast-but-unconfirmed transaction. Reusing those inputs is exactly
   * what triggers `txn-mempool-conflict`.
   */
  async addressUtxos(a: string): Promise<Utxo[]> {
    const utxos = await this.addressUtxosRaw(a);
    const { filterPendingSpent } = await import("./pending-spends");
    return filterPendingSpent(utxos);
  },
  // Alias used by HD panel; resolves into the same UTXO list (with fallback handled above).
  addressUtxosResolved(a: string): Promise<Utxo[]> { return this.addressUtxos(a); },
  addressTxs: (a: string) => get<Tx[]>(`/address/${a}/txs`),
  tx: (txid: string) => get<Tx>(`/tx/${txid}`),
  txHex: transactionHex,
  async isCoinbase(txid: string): Promise<boolean> {
    const hit = coinbaseCache.get(txid);
    if (hit !== undefined) return hit;
    try {
      const tx = await get<Tx>(`/tx/${txid}`);
      const cb = !!(tx.vin[0]?.is_coinbase) ||
        (tx.vin.length === 1 && /^0{64}$/.test(tx.vin[0]?.txid ?? ""));
      coinbaseCache.set(txid, cb);
      return cb;
    } catch {
      // Unknown, not "no": a shallow coin we could not check is treated as
      // still-locked mining income rather than risking an invalid spend.
      return true;
    }
  },
  async broadcast(rawHex: string): Promise<string> {
    const res = await fetch(`${TXC_API_BASE}/tx`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: rawHex,
    });
    const text = await res.text();
    if (!res.ok) {
      if (/mempool-conflict|already spent|missing-inputs|bad-txns-inputs/i.test(text)) {
        // Our view of which coins are unspent was stale. Wipe the cached
        // history-rebuild snapshots so the next attempt re-reads the chain.
        const { resetAllUtxoCaches } = await import("./utxo-rebuild");
        resetAllUtxoCaches();
        throw new Error(
          "Some of the coins in this transaction were already spent by another pending transaction. Your balance has been refreshed — wait for the pending transaction to confirm, then try again.",
        );
      }
      throw new Error(text || `Broadcast failed (${res.status})`);
    }
    const txid = text.trim();
    try {
      const { recordSpentInputs } = await import("./pending-spends");
      recordSpentInputs(rawHex, txid);
    } catch {
      /* non-fatal */
    }
    return txid;
  },
};

/**
 * Partition confirmed UTXOs into (mature, immature) given the current tip.
 * Immature = coinbase output with depth < COINBASE_MATURITY (100).
 * Non-confirmed UTXOs are skipped entirely (returned in neither bucket).
 */
export async function partitionMatureUtxos(
  utxos: Utxo[],
  tipHeight: number,
): Promise<{ mature: Utxo[]; immature: { utxo: Utxo; blocksLeft: number }[] }> {
  const mature: Utxo[] = [];
  const immature: { utxo: Utxo; blocksLeft: number }[] = [];
  for (const u of utxos) {
    if (!u.status.confirmed || u.status.block_height === undefined) continue;
    const depth = tipHeight - u.status.block_height + 1;
    if (depth >= COINBASE_MATURITY) {
      mature.push(u);
      continue;
    }
    // Only fetch parent tx for shallow UTXOs (cheap optimization).
    const cb = await esplora.isCoinbase(u.txid);
    if (cb) {
      immature.push({ utxo: u, blocksLeft: COINBASE_MATURITY - depth });
    } else {
      mature.push(u);
    }
  }
  return { mature, immature };
}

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
