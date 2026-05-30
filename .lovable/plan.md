## Goal

Harden the irreversible parts of the migration so a user can't accidentally lose funds by clicking through too fast. The on-chain sweep is the single point of no return — everything else stays safely additive.

## What's already safe (no changes needed)

- New vault is saved under a different localStorage key (`txc-wallet-vault-v1`) than legacy data (`private-key`, `wallet-list`). Creating the new vault never overwrites the old blob.
- Migration flow has no auto-wipe path. Legacy data persists indefinitely unless the user explicitly destroys it.
- The post-migration vault contains **both** the new HD mnemonic AND every imported legacy WIF as a regular account. Nothing is thrown away.

## Changes — `src/components/wallet/MigrationScreen.tsx`

### 1. Round-trip verify the vault before showing the seed (Step 2 → Step 3)

In `createVault`, after `saveVault(blob)` and the backup download:
- Re-load the blob from localStorage.
- Decrypt it with the just-entered passphrase.
- Re-derive the first SegWit address from the decrypted mnemonic.
- Assert it matches the `first.address` we generated in memory.

If anything fails → throw, leave the user on Step 2 with a toast, never advance. This catches a corrupted save, a wrong passphrase, or library breakage before any irreversible action.

### 2. Word-confirmation challenge in Step 3

Replace the "I've saved it" checkbox with a typed-back challenge:
- Pick 3 random word indices (e.g. 2, 7, 11) at the moment the user clicks "I've written it down, verify".
- Show 3 inputs labeled "Word #2", "Word #7", "Word #11".
- "Continue to sweep" enables only when all 3 match (case-insensitive, trimmed).
- A "Show phrase again" link reveals the words and resets the challenge if they got stuck (no penalty — we want them to confirm, not gotcha them).

Keep the download + copy buttons. The challenge is the gate, not the only path to memorize.

### 3. Sweep review screen (Step 4) — never auto-broadcast

Step 4 is split into two sub-stages:

**4a. Review (default on landing):**
- Auto-fetch UTXOs + fee rate on mount (read-only, safe to auto-run).
- Display:
  - Source: N addresses, total `<X> TXC` confirmed
  - Destination: full new SegWit address, copy-able
  - Fee: `<sats> sat` at `<rate> sat/vB`
  - Net amount the destination will receive: `<X - fee> TXC`
- Typed confirmation field: user must type the **last 6 characters of the destination address** to enable the broadcast button. This forces them to look at the destination one more time.
- Buttons: `Broadcast sweep` (disabled until challenge passes) + `Refresh UTXOs/fees`.
- If `nothingToSweep` → skip 4a entirely, show the "no funds, continue to wallet" notice as today.

**4b. Broadcasting / result:**
- Builds + signs + broadcasts on explicit button click only.
- Shows spinner during broadcast.
- On success → tx receipt block (txid, amount, fee, explorer link, "Continue to wallet").
- On failure → error + retry button (loops back to 4a so they can re-confirm + re-broadcast).

### 4. Migration receipt breadcrumb

After a successful broadcast, write `localStorage["txc-migration-receipt"]` with:
```json
{
  "txid": "...",
  "destination": "...",
  "amountSats": 123,
  "feeSats": 250,
  "sourceCount": 4,
  "completedAt": 1717..."
}
```
Read-only — used later by the wallet UI (out of scope here) so a returning user can see "you migrated on X, sweep tx is Y" instead of nothing.

### 5. Drop the discard escape hatch post-sweep

- Step 1 keeps "Discard old data" (this is the only way for a user who has zero interest in the old wallet to skip the flow).
- The slim `LegacyMigrationCard` on the unlock screen (vault-already-exists case) keeps it too.
- Post-migration the legacy localStorage blob is simply left in place forever. It's already encrypted, the keys are also in the new vault, and there's no functional reason to delete it.

## Files

- `src/components/wallet/MigrationScreen.tsx` — all of the above. Single file change.
- Tiny helper: a `pickIndices(n, fromLen)` utility inline in the file. No new modules.

## Out of scope

- Surfacing the migration receipt in the main wallet UI (separate concern).
- Pre-flight network check via `esplora.tipHeight()` — nice to have, low value, will skip unless you want it.
- Word-confirmation quiz at normal first-time wallet creation. This plan only touches the migration flow.
