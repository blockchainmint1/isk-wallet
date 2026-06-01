## Problem

`mempool.iskandercoin.com`'s electrs caps `/address/:addr/utxo` at 50k total history. The user's SegWit address has 54k+ funded outputs, so the endpoint returns `400 "Too many unspent transaction outputs (>50000)"`. Balance still loads (the aggregated `/address/:addr` endpoint works), but Send / refresh / counterpart-sweep all break because they call `esplora.addressUtxos()`.

Only ~1,141 actual UTXOs exist on this address — the limit is triggered by total history, not unspent count.

## Approach

Add a transparent fallback inside `esplora.addressUtxos()`: when the server returns 400, reconstruct the UTXO set by walking the address's tx history client-side, and cache the result so subsequent loads are fast.

### Step 1 — Detect & branch in `src/lib/txc/esplora.ts`

- Refactor the inline `get()` helper so `addressUtxos` can inspect the response status and body. On HTTP 400 with body matching `/too many.*unspent/i`, fall through to the rebuild path instead of throwing.
- All other errors keep throwing as today.

### Step 2 — Client-side UTXO reconstruction

New helper `rebuildUtxosFromHistory(address)` in a new file `src/lib/txc/utxo-rebuild.ts`:

1. Load checkpoint from localStorage key `txc-utxo-cache-v1:<address>`:
   ```ts
   { tipHeight: number; lastSeenTxid: string | null; utxos: Utxo[] }
   ```
2. Page through confirmed history via `/address/:addr/txs/chain[/:last_seen_txid]` (25 txs/page, newest first), stopping when we hit `lastSeenTxid` or run out of pages.
3. Also fetch `/address/:addr/txs/mempool` for unconfirmed state (always re-fetched fresh; never cached).
4. For each tx (newest → oldest):
   - For every `vout` paying this address → add `{txid, vout, value, status}` to the working set.
   - For every `vin.prevout` spent from this address → remove the matching outpoint.
5. Save updated `{tipHeight, lastSeenTxid: newestConfirmedTxid, utxos: confirmedOnly}` back to localStorage.
6. Return `[...confirmedUtxos, ...mempoolDerivedUtxos]` in the same shape `esplora.addressUtxos()` returns today.

Cold-cache cost for this address: ~2,160 sequential requests (one page at a time — pagination requires the previous page's last txid). Subsequent refreshes only fetch new pages since `lastSeenTxid`, typically 1–2 requests.

### Step 3 — Progress signal (optional but nice)

Surface a coarse "Scanning history… N / ~M txs" toast during the initial rebuild so the user understands why first load takes a minute. Use the existing `sonner` toast. No new UI components.

### Step 4 — Cache invalidation

- Bump cache key suffix if we ever change the shape.
- Reset the cache entry if `tipHeight` from the server has gone backwards (reorg / different node) or if `lastSeenTxid` is no longer present in the latest `/txs/chain` page.

## Files to touch

- `src/lib/txc/esplora.ts` — expose status from `get`, add fallback branch in `addressUtxos`.
- `src/lib/txc/utxo-rebuild.ts` (new) — checkpointed history walker.
- No call-site changes needed in `Wallet.tsx` / `MigrationScreen.tsx` — they all go through `esplora.addressUtxos()`.

## Out of scope

- Raising the server-side electrs limit (separate ops task, not code).
- Migrating all addresses to the rebuild path — only kicks in on 400.
- Caching `/txs/mempool` (it changes constantly; always fresh).
- Background prefetch on app load — fallback runs lazily on first UTXO need.

## Verification

1. Send screen on the affected address loads UTXOs without the 400 error.
2. First load shows scan progress, second load is near-instant (uses cache).
3. Sending from a normal address (<50k history) still uses the fast `/utxo` path — no regression.
4. After a new incoming tx, refresh picks it up via the incremental walk.
