## Goal

Add full Omni Layer token support to this wallet, matching the old TXC Wallet Pro project (view, send, create / grant / revoke), backed by a Lovable Cloud cache of Omni transactions. Everything works offline-ready: until the Omni RPC secrets are added, the UI shows a clean "Omni RPC not configured" empty state and falls back to read-only on-chain history scanning where possible.

## What gets built

### 1. Lovable Cloud + cache tables

Enable Lovable Cloud (one click), then create:

```text
omni_txs           — one row per Omni tx, indexed by sending/reference addr + block
omni_sync_state    — single-row table tracking lowest/highest scanned block
```

Both are public-read (cache holds on-chain data). Writes only via service role inside server fns.

### 2. Server functions (read-side RPC proxy)

`src/lib/omni.functions.ts` — `createServerFn` wrappers around Omni Core RPC, reading `OMNI_RPC_URL` / `OMNI_RPC_USER` / `OMNI_RPC_PASS` from `process.env` at call time, with per-IP token-bucket rate limiting + a safe-error mapper:

- `omniListProperties`
- `omniGetAllBalances({ address })`
- `omniGetBalance({ address, propertyId })`
- `omniGetProperty({ propertyId })`
- `omniListPendingTransactions({ address })`
- `omniGetTransaction({ txid })` (used right after a send to surface the pending row)
- `omniListTransactions({ address, fromBlock?, maxBlocks?, maxResults? })` — live scan fallback for when the cache is cold

`src/lib/omni-sync.functions.ts` — `omniSyncTick({ direction: forward|backward, maxBlocks? })` and `omniGetSyncState()`. Forward catches up to tip, backward backfills toward genesis, both upsert into `omni_txs` and advance `omni_sync_state`. Includes a safety pass that always upserts each property's creation tx.

All server fns degrade gracefully when secrets are missing: return `{ data: [], error: "Omni RPC not configured" }` instead of throwing.

### 3. Token tx builder (client, no secrets needed)

`src/lib/txc/omni.ts` — pure bitcoinjs OP_RETURN payload builders, ported verbatim:

- `buildOmniSimpleSendScript(propertyId, amount)` — type 0
- `buildOmniCreateFixedScript({...})` — type 50
- `buildOmniCreateManagedScript({...})` — type 54
- `buildOmniGrantScript(propertyId, amount, memo?)` — type 55
- `buildOmniRevokeScript(propertyId, amount, memo?)` — type 56
- `parseOmniScriptHex(hex)` — decoder for all of the above
- `toOmniUnits`, `formatOmniAmount`, `parseOmniAmountDecimal` helpers

The existing `tx.ts` PSBT builder already accepts `outputs: { address?, script?, value }`, so an Omni Simple Send is just: dust output to recipient + OP_RETURN(omni payload) + change to sender. No changes to `tx.ts` needed.

### 4. UI

**Account panel — Tokens section** (new, collapsible block under the balance area):
- Lists Omni balances for the active address (`omniGetAllBalances`)
- Each row: token name, divisible-aware amount, propertyId badge, "Send" button
- Empty state explains Omni and links to docs when no tokens held
- Loading skeleton + retry on error

**Token Send dialog**:
- Recipient (with address-book picker like TXC send), property selector (defaults to the row clicked), amount input (divisibility-aware), fee rate
- Builds the tx: dust output to recipient + OP_RETURN(simple_send) + change; signs with the active account's WIF; broadcasts via existing esplora client
- Inserts the new tx into the omni history view immediately via `omniGetTransaction(txid)`

**TxHistory — tabs** (`TXC | Omni`):
- TXC tab: existing history (unchanged)
- Omni tab: pulls confirmed rows from `omni_txs` (instant via Supabase select on `sending_address.eq.{addr},reference_address.eq.{addr}`), plus live `omniListPendingTransactions` for mempool. Paginates by `block` descending. Shows token name + amount + send/receive direction.

**Token management dialog** (new entry in `SettingsDialog`, "Tokens" tab — admins only via a small toggle since most users won't use it):
- Create Fixed property (ecosystem 1/2, divisible/indivisible, name, url, data, supply)
- Create Managed property (same minus supply)
- Grant / Revoke for managed properties owned by the active address (memo optional)
- Each form signs with the active account's WIF and broadcasts

**Sync status indicator** — small footer in the Omni tab showing `omniGetSyncState()` progress; a background `omniSyncTick("forward")` fires on mount and every ~5s, with `omniSyncTick("backward")` ticking less often to backfill.

### 5. Offline-ready behavior

When `OMNI_RPC_URL` is unset:
- All Omni server fns return `{ data, error: "Omni RPC not configured" }` — no crashes
- Token section shows: "Omni RPC not configured. Add `OMNI_RPC_URL`, `OMNI_RPC_USER`, `OMNI_RPC_PASS` in Lovable Cloud secrets to enable token support." with a button that opens the secrets panel
- Omni history tab shows the same message
- Cache tables exist but stay empty until first successful sync

### 6. Secrets

After Cloud is enabled, I'll prompt you (in chat, not code) to add the three `OMNI_RPC_*` secrets via the secrets tool. Nothing token-side calls a real RPC until those exist.

## Files

**New**
- `src/lib/omni.functions.ts` — RPC proxy server fns
- `src/lib/omni-sync.functions.ts` — cache sync server fns
- `src/lib/txc/omni.ts` — OP_RETURN builders + decoder
- `src/components/wallet/TokensPanel.tsx` — balances list inside account panel
- `src/components/wallet/SendTokenDialog.tsx` — token send flow
- `src/components/wallet/OmniHistoryTab.tsx` — Omni tx history view
- `src/components/wallet/TokenAdminDialog.tsx` — create / grant / revoke forms
- `supabase/migrations/<ts>_omni_cache.sql` — `omni_txs` + `omni_sync_state` + grants + RLS

**Edited**
- `src/components/wallet/Wallet.tsx` — render `<TokensPanel />` in the account panel, add the `Tokens` tab to history, wire up Omni post-send refresh
- `src/components/wallet/SettingsDialog.tsx` — add `Tokens` tab gated behind a toggle
- `src/lib/txc/wallet.ts` — small export so the token send flow can reuse the existing account WIF retrieval

## Out of scope (for this round)

- DEx / MetaDEx orders (Omni types 20/21/22/26) — viewable only if/when they appear in history, not buildable
- Send All (type 4), Change Issuer (type 70), Enable/Disable Freezing (types 71/72/185) — rare, can add later
- ERC-20-style tokens, BRC-20, Runes — Omni only
- Token icons/metadata fetching beyond what `omni_getproperty` returns

## Risks / things you should know

- Omni Simple Send requires the recipient output to come **before** the OP_RETURN in tx order. The builder enforces that order explicitly.
- The cache table starts empty; first paint of the Omni history tab will show "syncing…" until the forward tick reaches addresses you care about. Backfill to genesis can take many ticks depending on chain length — that's expected and the UI shows progress.
- Without `OMNI_RPC_*` secrets, sending tokens still works mechanically (signing + broadcast are client-side), but you won't see balances or history. Recommend adding the secrets before testing a send.

Say go and I'll build it in one pass.