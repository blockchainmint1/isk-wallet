I checked the published custom domain directly. In my browser session it loads, but your real device still seeing only “Loading wallet…” points to the route-level dynamic import/cached chunk path being too fragile after publish.

Plan:

1. Remove the route-level lazy import in `src/routes/index.tsx`
   - Import `Wallet` statically instead of `import("@/components/wallet/Wallet")`.
   - This puts the wallet in the normal app bundle path and removes the exact screen that is hanging.
   - Keep the route `errorComponent` so real render errors still show a retry UI instead of a blank/stuck page.

2. Add an immediate visible cache-recovery path
   - If the app route itself errors, show clear Reload / Hard reload buttons.
   - Keep hard reload cache-busting with a `?v=` parameter.

3. Harden wallet boot state
   - Keep the `localStorage` try/catch already added.
   - Add a short boot timeout inside `Wallet.tsx` so if initialization ever remains at `boot`, it changes to a visible error state instead of an infinite spinner.

4. Verify published-facing behavior in preview before asking you to republish
   - Confirm `/` renders the wallet setup/unlock screen, not “Loading wallet…”.
   - Check browser console/network for obvious CSP or chunk failures.

Technical detail:
- The published site currently requests a separate `Wallet-*.js` chunk. If a stale HTML/app shell points at a chunk that is unavailable or blocked on your device/network, React never reaches the wallet. Static import avoids that chunk boundary for the home route.