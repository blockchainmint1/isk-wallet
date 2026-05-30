
## Goal

When a user lands on the new wallet at the **same origin** as the old wallet, automatically detect the old wallet's browser data, walk them through unlocking it with their old passphrase, re-encrypt it into our vault, force a JSON backup, and offer a sweep to a freshly derived address — all without losing their funds or relying on the old (bad-actor) site.

## The hard constraint (read first)

Browsers partition `localStorage`, `sessionStorage`, `IndexedDB`, cookies, and service-worker caches **strictly by origin** (scheme + host + port). That means:

- `https://wallet.texitcoin.org` ✅ can read everything `https://wallet.texitcoin.org` previously wrote.
- `https://w2.texitcoin.org` ❌ cannot read anything from `wallet.texitcoin.org`, and vice-versa. Subdomains are different origins.

So this whole plan only works if the new app is deployed at the **exact same hostname** the old wallet used. You said you plan to rename `w2` → `wallet` (matching the old URL); the migration must happen **before** DNS for the old hostname is taken down — once the old host stops serving and the browser has no reason to revisit, the data still exists locally, but as soon as DNS swings to our app on that hostname the user's next visit will hit us with the old storage intact. Good. The risk window is: any user who stops visiting between the old site dying and the new site appearing will still be fine — local data persists until they clear it.

Two side-issues to handle on first visit at the swapped hostname:
1. **Old service worker.** If the old site registered a SW, it may intercept fetches and serve stale assets. On first load we'll proactively call `navigator.serviceWorker.getRegistrations()` and unregister anything we didn't install.
2. **Cache Storage.** Same treatment — flush any caches we didn't put there.

## Phased plan

### Phase 1 — Recon (ship now, before the rename)

We don't know the old wallet's localStorage keys or its encryption scheme, so step one is a **passive recon panel** that runs only when our own vault is empty.

What it does on first load:
- Reads every key currently in `localStorage` and `sessionStorage`.
- Lists `IndexedDB` database names via `indexedDB.databases()`.
- Filters out our own keys (`txc-wallet-vault-v1`, `txc-wallet-archive-v1`, `txc-wallet-order-v1`, contacts, labels, etc.).
- If anything is left, shows a yellow banner on the unlock screen: **"We found existing wallet data in this browser from a previous version. Click here to inspect."**
- Behind the banner: a read-only viewer that shows each foreign key, byte length, and a short preview (first/last 40 chars). Includes a **"Copy diagnostic report"** button so you can paste it back to me.

Nothing is decrypted, nothing is touched. This is purely so we can identify the old storage shape on real user browsers.

### Phase 2 — Decoder (ship after recon)

Once you send me the diagnostic report (or, better, a screenshot of the old site's `localStorage` panel + ideally a link to the old JS bundle so I can extract the decrypt routine), I'll write `src/lib/txc/legacy-import.ts` containing:

- `detectLegacy(): LegacyHit | null` — returns the matched key(s) and a guess at format.
- `decryptLegacy(passphrase, blob): { mnemonic?, wifs?, addresses? }` — the reverse-engineered decrypt.
- A small **"Migrate from previous wallet"** card on the first-visit screen, next to the existing Create / Restore / Import tiles.

Flow when the user clicks it:
1. Show the detected accounts (addresses only, no keys).
2. Ask for old passphrase + a new passphrase for our vault.
3. Decrypt with old scheme → extract seed(s) + WIFs.
4. Re-encrypt into our `txc-wallet-vault-v1` using existing `wallet.ts` helpers.
5. Force the standard backup `.json` download (reuses the flow we already added).
6. Drop the user into the wallet with a banner: **"Migrated. Optional: sweep funds to a fresh address →"** which deep-links to the existing sweep dialog.

### Phase 3 — Cleanup (same release as Phase 2)

After a successful migration, surface a one-click **"Remove old wallet data from this browser"** action that wipes only the identified legacy keys (never indiscriminately clears storage). Off by default — user has to confirm — and we keep a `txc-migration-done-v1` flag so the banner stops appearing.

## Fallback if we can't crack the format

If the old encryption scheme uses something proprietary or we can't get the source, Phase 2 degrades gracefully to: **"Old wallet detected. Export your seed from the old site (instructions →) and paste it into Import here."** Still better than the user not realizing their data is portable.

## Caveats to set expectations

- **Same origin only.** If even one user accesses the new site at `w2.texitcoin.org` after migration, their browser data there is a separate island and won't auto-migrate. After the DNS rename, point `w2` at a redirect to `wallet` so we don't fragment.
- **Incognito / cleared browsers.** Users who cleared site data or always browse private have nothing to migrate — they'll need their seed phrase. No technical fix.
- **Different device.** A user who used the old wallet on their phone and visits the new one on their laptop also has nothing to migrate locally — same situation, they restore from seed/backup.
- **Mobile Safari quirks.** Safari evicts site data after ~7 days of non-use. Heavier users are fine; dormant users may already be wiped. Worth communicating to your user base before the cutover.

## What I need from you to ship Phase 2

After Phase 1 is live and you (or a tester with old data) hits the diagnostic panel:
1. The list of foreign key names + sizes from the diagnostic.
2. One sample encrypted blob (it's encrypted, so safe to share — just don't share the passphrase).
3. Ideally, a URL to the old site's bundled JS (or a tarball) so I can grep for the decrypt routine — saves a lot of guesswork.

## Files this would touch

- New: `src/lib/txc/legacy-detect.ts` (Phase 1)
- New: `src/lib/txc/legacy-import.ts` (Phase 2)
- New: `src/components/wallet/LegacyMigrationCard.tsx` (Phase 2)
- Edit: `src/components/wallet/Wallet.tsx` — render the recon banner on the unlock/first-visit view; add the migration card to the first-visit tile row.
- Edit: nothing in `wallet.ts` for Phase 1; Phase 2 reuses existing `addImportedKey` / `addSeed` paths.

Ready to switch to build mode and ship Phase 1 (recon + diagnostic) on your word.
