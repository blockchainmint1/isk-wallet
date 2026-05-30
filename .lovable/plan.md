## Goal

When legacy wallet data is detected at this origin, migration becomes the **only** path forward — not a dismissible card. The user is walked through decrypt → new seed → sweep, in that order, before they can reach the normal wallet UI.

## Behavior change

**Today:** `LegacyMigrationCard` renders *above* the regular unlock/create screens. The user can ignore it and create a fresh wallet from scratch, stranding their old funds.

**New:** If legacy data exists AND no vault exists on this device, a dedicated `MigrationScreen` fully replaces the create/unlock UI until migration is complete (or explicitly discarded).

Edge cases:
- **Vault already exists + legacy data present** → user is an existing wallet owner who happens to have old data lying around. Keep today's "add to existing vault" behavior as a small card on the unlock screen (non-blocking) — don't hijack their flow.
- **Migration marked done** → never show again.
- **User explicitly clicks "Discard old data"** → wipe legacy keys, mark done, fall through to normal create screen. This is the only escape hatch.

## Forced linear flow (new vault case)

A single `MigrationScreen` component drives 4 ordered steps. The user cannot skip ahead or sideways.

```text
┌─ Step 1: Alert + decrypt ──────────────────────┐
│  "We found a previous TXC wallet at this URL." │
│  [old password input]                          │
│  [Decrypt] [Discard old data]                  │
└────────────────────────────────────────────────┘
                    ↓
┌─ Step 2: Set new vault passphrase ─────────────┐
│  Shows recovered accounts list.                │
│  [new passphrase] [confirm]                    │
│  → Creates vault (fresh mnemonic + imports)    │
│  → Force-downloads encrypted backup            │
└────────────────────────────────────────────────┘
                    ↓
┌─ Step 3: New recovery phrase ──────────────────┐
│  Shows 12 words + new SegWit destination.      │
│  [Download recovery file] [Copy]               │
│  ☐ I've saved the recovery phrase  (required)  │
│  [Continue to sweep]                           │
└────────────────────────────────────────────────┘
                    ↓
┌─ Step 4: Sweep ────────────────────────────────┐
│  Auto-runs: gather UTXOs across all legacy     │
│  accounts → build → broadcast sweep tx to the  │
│  new SegWit address.                           │
│  Shows: amount swept, fee, txid + explorer.    │
│  No funds? → "nothing to sweep" notice.        │
│  Failure? → retry button; vault is still saved │
│  so user can finish from wallet UI.            │
│  [Continue to wallet] → reload → unlock        │
└────────────────────────────────────────────────┘
```

## Files to change

- **`src/components/wallet/Wallet.tsx`**
  - New stage `"migrate"` in the `Stage` union.
  - Boot logic: if `hasLegacyWalletData() && !isMigrationDone() && !hasVault()` → stage = `"migrate"`. Otherwise existing logic.
  - Remove the always-on `<LegacyMigrationCard />` block above the unlock/create screens.
  - On the **unlock** screen (vault exists case), keep a slim non-blocking version of the card for the "add to existing vault" path.
  - Render `<MigrationScreen />` when stage is `"migrate"`.

- **`src/components/wallet/MigrationScreen.tsx`** (new)
  - Full-page takeover, owns the 4-step state machine.
  - Reuses all the logic already in `LegacyMigrationCard`: `decryptLegacyFromLocalStorage`, generate mnemonic + derive first SegWit address, save vault, force-download encrypted backup, `buildAndSignSweep` + `esplora.broadcast`, `markMigrationDone`.
  - On final "Continue to wallet" → `window.location.reload()` so the app boots into the unlock screen with the freshly-saved vault.

- **`src/components/wallet/LegacyMigrationCard.tsx`**
  - Trim to the vault-exists path only (the "add recovered keys to my current wallet" use case) — used inline on the unlock screen.
  - The new-vault flow moves out of here into `MigrationScreen`.

## Technical notes

- Step 4 sweep destination is the first address derived from the new mnemonic at `m/84'/.../0` (SegWit), as in today's implementation.
- Fee rate: `esplora.feeRates().halfHourFee` with `TXC_DEFAULT_FEE_RATE` fallback.
- Only confirmed UTXOs are swept (matches existing code).
- The encrypted vault backup is downloaded BEFORE showing the seed, so a crash mid-flow still leaves the user with a recoverable artifact.
- Migration is marked done after Step 4 completes (success OR nothing-to-sweep). If sweep errors, vault is saved but `markMigrationDone()` is NOT called yet — user can retry. We can also offer "Skip sweep & continue" as a manual escape after one failure.

## Out of scope

- BIP39 word-confirmation quiz (typical onboarding step). Sticking with download + ack checkbox as today, since this is a migration under time pressure, not first-time onboarding. Happy to add it if you want.
- Sweeping into a user-supplied external address instead of the freshly generated one.
