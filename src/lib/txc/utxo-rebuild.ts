// Fallback UTXO reconstruction for addresses whose history exceeds the
// Esplora `/utxo` enumeration cap (electrs --utxos-limit, default 50k).
//
// Strategy: walk the address's confirmed tx history via `/txs/chain` pagination
// (newest → oldest, 25 per page), checkpoint progress in localStorage, and
// merge in fresh `/txs/mempool` results on every call.
import { TXC_API_BASE } from "./network";
import type { Tx, Utxo } from "./esplora";
import { toast } from "sonner";

const CACHE_PREFIX = "txc-utxo-cache-v1:";

interface Checkpoint {
  tipHeight: number;
  lastSeenTxid: string | null;
  // Confirmed outpoints only. Mempool is recomputed every call.
  utxos: Utxo[];
}

function cacheKey(address: string): string {
  return `${CACHE_PREFIX}${address}`;
}

function loadCheckpoint(address: string): Checkpoint | null {
  try {
    const raw = localStorage.getItem(cacheKey(address));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Checkpoint;
    if (!parsed || !Array.isArray(parsed.utxos)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCheckpoint(address: string, cp: Checkpoint): void {
  try {
    localStorage.setItem(cacheKey(address), JSON.stringify(cp));
  } catch {
    // ignore quota errors — cache is best-effort
  }
}

function resetCheckpoint(address: string): void {
  try {
    localStorage.removeItem(cacheKey(address));
  } catch {
    // ignore
  }
}

/** Wipe every cached UTXO snapshot (used after a double-spend rejection). */
export function resetAllUtxoCaches(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // ignore
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${TXC_API_BASE}${path}`);
  if (!res.ok) throw new Error(`Esplora ${path} ${res.status}`);
  return res.json() as Promise<T>;
}

async function fetchText(path: string): Promise<string> {
  const res = await fetch(`${TXC_API_BASE}${path}`);
  if (!res.ok) throw new Error(`Esplora ${path} ${res.status}`);
  return res.text();
}

function outpointKey(txid: string, vout: number): string {
  return `${txid}:${vout}`;
}

/**
 * Apply a batch of txs (any order) to a UTXO map.
 * For each vout paying `address` → add outpoint.
 * For each vin spending from `address` → remove outpoint.
 */
function applyTxsToUtxoMap(
  txs: Tx[],
  address: string,
  map: Map<string, Utxo>,
): void {
  for (const tx of txs) {
    // Spends: remove any outpoint this address previously held.
    for (const vin of tx.vin) {
      if (vin.prevout?.scriptpubkey_address === address) {
        map.delete(outpointKey(vin.txid, vin.vout));
      }
    }
    // Funds: add outpoints paying this address.
    tx.vout.forEach((vout, i) => {
      if (vout.scriptpubkey_address === address) {
        map.set(outpointKey(tx.txid, i), {
          txid: tx.txid,
          vout: i,
          value: vout.value,
          status: tx.status,
        });
      }
    });
  }
}

/**
 * Page through `/address/:addr/txs/chain[/:last_txid]`, stopping when we hit
 * `stopAtTxid` (the previous checkpoint head) or run out of pages.
 *
 * Returns the txs in fetch order (newest first). Also returns the newest
 * confirmed txid seen, suitable for the next checkpoint.
 */
async function fetchConfirmedHistorySince(
  address: string,
  stopAtTxid: string | null,
  onProgress?: (scanned: number) => void,
): Promise<{ txs: Tx[]; newestTxid: string | null }> {
  const collected: Tx[] = [];
  let lastTxid: string | undefined;
  let newestTxid: string | null = null;

  while (true) {
    const path = lastTxid
      ? `/address/${address}/txs/chain/${lastTxid}`
      : `/address/${address}/txs/chain`;
    const page = await fetchJson<Tx[]>(path);
    if (page.length === 0) break;

    if (!newestTxid) newestTxid = page[0].txid;

    // If we find the checkpoint head in this page, stop after slicing.
    if (stopAtTxid) {
      const hitIdx = page.findIndex((t) => t.txid === stopAtTxid);
      if (hitIdx >= 0) {
        collected.push(...page.slice(0, hitIdx));
        onProgress?.(collected.length);
        return { txs: collected, newestTxid };
      }
    }

    collected.push(...page);
    onProgress?.(collected.length);

    if (page.length < 25) break; // last page
    lastTxid = page[page.length - 1].txid;
  }

  return { txs: collected, newestTxid };
}

/**
 * Reconstruct the UTXO set for an address by walking history client-side.
 * Uses a localStorage checkpoint so subsequent calls only fetch incremental
 * pages since the last scan.
 */
export async function rebuildUtxosFromHistory(address: string): Promise<Utxo[]> {
  // Validate checkpoint against current tip — reset on reorg / node change.
  let checkpoint = loadCheckpoint(address);
  let tipHeight: number;
  try {
    tipHeight = parseInt(await fetchText("/blocks/tip/height"), 10);
  } catch {
    tipHeight = checkpoint?.tipHeight ?? 0;
  }
  if (checkpoint && tipHeight < checkpoint.tipHeight) {
    // Tip went backwards — distrust cache.
    resetCheckpoint(address);
    checkpoint = null;
  }

  const isColdScan = !checkpoint;
  let progressToastId: string | number | undefined;
  if (isColdScan) {
    progressToastId = toast.loading(
      "Scanning address history… this can take a minute on first load.",
    );
  }

  let confirmedTxs: Tx[] = [];
  let newestTxid: string | null = checkpoint?.lastSeenTxid ?? null;
  try {
    const result = await fetchConfirmedHistorySince(
      address,
      checkpoint?.lastSeenTxid ?? null,
      isColdScan
        ? (n) => {
            toast.loading(`Scanning address history… ${n} txs`, {
              id: progressToastId,
            });
          }
        : undefined,
    );
    confirmedTxs = result.txs;
    if (result.newestTxid) newestTxid = result.newestTxid;
  } catch (err) {
    if (progressToastId !== undefined) toast.dismiss(progressToastId);
    // If incremental scan fails because the checkpoint head vanished
    // (reorg edge case), wipe and let the next call do a full rescan.
    if (checkpoint) resetCheckpoint(address);
    throw err;
  }

  // Build / update confirmed UTXO map.
  const confirmedMap = new Map<string, Utxo>();
  if (checkpoint) {
    for (const u of checkpoint.utxos) confirmedMap.set(outpointKey(u.txid, u.vout), u);
  }
  applyTxsToUtxoMap(confirmedTxs, address, confirmedMap);

  // Persist updated checkpoint (confirmed only).
  const confirmedUtxos = Array.from(confirmedMap.values());
  saveCheckpoint(address, {
    tipHeight,
    lastSeenTxid: newestTxid,
    utxos: confirmedUtxos,
  });

  // Always re-fetch mempool fresh and layer it on top.
  let mempoolTxs: Tx[] = [];
  try {
    mempoolTxs = await fetchJson<Tx[]>(`/address/${address}/txs/mempool`);
  } catch {
    mempoolTxs = [];
  }
  const finalMap = new Map(confirmedMap);
  applyTxsToUtxoMap(mempoolTxs, address, finalMap);

  if (progressToastId !== undefined) {
    toast.success(`Scanned ${confirmedTxs.length} new txs · ${finalMap.size} UTXOs`, {
      id: progressToastId,
    });
  }

  return Array.from(finalMap.values());
}
