// Local ledger of outpoints we've already spent in a broadcast transaction.
//
// Why: the wallet only spends *confirmed* UTXOs. Between broadcasting tx A and
// tx A being mined, the indexer may still list A's inputs as unspent (electrs
// lag, the /utxo history-rebuild fallback missing a mempool page, or two sends
// fired back-to-back). Selecting those inputs again produces a second tx that
// double-spends the first → the node rejects it with `txn-mempool-conflict`.
//
// So we remember every outpoint we spend, filter it out of coin selection, and
// release it once the spending tx confirms, disappears from the mempool, or the
// entry ages out.
import { Transaction } from "bitcoinjs-lib";
import { esplora, isExplorerBusy } from "./esplora";
import { devError } from "./log";

const STORAGE_KEY = "txc-pending-spends-v1";
const TTL_MS = 48 * 60 * 60 * 1000; // safety valve: never lock an outpoint forever
const RECHECK_MS = 30_000;

interface PendingEntry {
  /** txid of OUR transaction that spends this outpoint */
  spentBy: string;
  ts: number;
}

type Ledger = Record<string, PendingEntry>; // "txid:vout" -> entry

function load(): Ledger {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Ledger;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function save(ledger: Ledger): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ledger));
  } catch {
    /* best effort */
  }
}

function prune(ledger: Ledger): Ledger {
  const now = Date.now();
  let changed = false;
  for (const [k, v] of Object.entries(ledger)) {
    if (now - v.ts > TTL_MS) {
      delete ledger[k];
      changed = true;
    }
  }
  if (changed) save(ledger);
  return ledger;
}

/** Record every input of a just-broadcast raw transaction as spent. */
export function recordSpentInputs(rawHex: string, txid: string): void {
  try {
    const tx = Transaction.fromHex(rawHex);
    const ledger = prune(load());
    const now = Date.now();
    for (const vin of tx.ins) {
      // tx.ins[].hash is the internal (little-endian) txid — reverse for display form.
      const prevTxid = Array.from(vin.hash)
        .reverse()
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      ledger[`${prevTxid}:${vin.index}`] = { spentBy: txid, ts: now };
    }
    save(ledger);
  } catch (e) {
    devError("pending-spends: could not record inputs", e);
  }
}

/** Release every outpoint locked by a given tx (e.g. it was replaced/dropped). */
export function releaseTx(txid: string): void {
  const ledger = load();
  let changed = false;
  for (const [k, v] of Object.entries(ledger)) {
    if (v.spentBy === txid) {
      delete ledger[k];
      changed = true;
    }
  }
  if (changed) save(ledger);
}

// Session cache of tx status lookups so filtering doesn't hammer the API.
const statusChecked = new Map<string, number>();

/**
 * Ask the indexer about each pending spending tx. Confirmed → the inputs are
 * really gone, drop the entries. 404 (never relayed / dropped from mempool) →
 * release the outpoints so the funds are spendable again.
 */
async function reconcile(ledger: Ledger): Promise<Ledger> {
  const now = Date.now();
  const txids = Array.from(new Set(Object.values(ledger).map((v) => v.spentBy))).filter(
    (t) => now - (statusChecked.get(t) ?? 0) > RECHECK_MS,
  );
  if (txids.length === 0) return ledger;

  await Promise.all(
    txids.map(async (txid) => {
      statusChecked.set(txid, now);
      try {
        const tx = await esplora.tx(txid);
        if (tx.status.confirmed) {
          for (const [k, v] of Object.entries(ledger)) {
            if (v.spentBy === txid) delete ledger[k];
          }
        }
      } catch (err) {
        // A busy or unreachable explorer says nothing about the transaction:
        // keep the coins locked rather than risk spending them twice.
        if (isExplorerBusy(err)) {
          statusChecked.delete(txid);
          return;
        }
        // Unknown to the indexer — it never made it in, or it was dropped.
        for (const [k, v] of Object.entries(ledger)) {
          if (v.spentBy === txid) delete ledger[k];
        }
      }
    }),
  );
  save(ledger);
  return ledger;
}

/** True if this outpoint is already spent by one of our pending transactions. */
export function isPendingSpent(txid: string, vout: number): boolean {
  return Boolean(prune(load())[`${txid}:${vout}`]);
}

/** Drop outpoints we've already spent from a fetched UTXO list. */
export async function filterPendingSpent<T extends { txid: string; vout: number }>(
  utxos: T[],
): Promise<T[]> {
  let ledger = prune(load());
  if (Object.keys(ledger).length === 0) return utxos;
  ledger = await reconcile(ledger);
  if (Object.keys(ledger).length === 0) return utxos;
  return utxos.filter((u) => !ledger[`${u.txid}:${u.vout}`]);
}

export function pendingSpendCount(): number {
  return Object.keys(prune(load())).length;
}
