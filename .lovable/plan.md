## What's actually going wrong

The wallet loads cleanly when I open the preview, the `.lovable.app` URL, and `w2.texitcoin.org` in a fresh browser — so the build is fine. The "Loading wallet…" string the user is stuck on comes from one of two spots, **neither of which has any error handling**:

1. `src/routes/index.tsx` — does `import("@/components/wallet/Wallet").then(...)`. If the dynamic chunk 404s (very common after a redeploy with stale cached `index.html` pointing to old hashed chunks) the promise rejects silently and the spinner never goes away.
2. `src/components/wallet/Wallet.tsx` — `useEffect` calls `hasVault()` → `localStorage.getItem(...)`. In private mode / strict cookie blocking on iOS this throws, the `setStage` call is skipped, and stage stays `"boot"` (same UI string).

There is no `.catch()`, no error boundary on this route, and no service-worker-style cache invalidation. So any transient failure looks identical to "still loading".

## Fix

### 1. `src/routes/index.tsx` — recoverable loader
- Wrap the dynamic `import()` in try/catch; on failure set an `error` state.
- Render a fallback with: the error message, a **Reload** button that calls `window.location.reload()`, and a **Hard reload** button that navigates to `window.location.pathname + "?v=" + Date.now()` to bust any stale `index.html` / chunk caches.
- Add a "if this takes more than 8s, something's wrong" timer that surfaces the same Reload UI even if the import promise never settles (covers the "stuck forever" symptom directly).

### 2. `src/components/wallet/Wallet.tsx` — guard boot
- Wrap the `hasVault()` call in the initial `useEffect` in try/catch. On throw, set a new `"error"` stage and show "Browser storage is blocked — enable cookies / leave private mode and reload."
- Move the spinner copy from "Loading wallet…" to "Initializing…" so it's distinguishable from the route-level loader in screenshots/support.

### 3. `errorComponent` on the index route
Add `errorComponent` to `createFileRoute("/")` so any thrown error inside the route surfaces a branded retry screen instead of the silent spinner.

### 4. Defensive: unregister any leftover service workers
If a SW was ever registered (it isn't today, but the CSP edits + redeploys are a common time for ghosts to appear), the stale-chunk problem becomes permanent. Add a one-shot cleanup in `src/routes/index.tsx`'s effect:
```
navigator.serviceWorker?.getRegistrations?.().then(rs => rs.forEach(r => r.unregister()));
```
Cheap, idempotent, only runs once on mount.

### Files touched
- `src/routes/index.tsx` — error/timeout fallback, SW cleanup, `errorComponent`.
- `src/components/wallet/Wallet.tsx` — try/catch around `hasVault()`, new `"error"` stage UI, copy tweak.

### Out of scope (ask if you want it)
- Adding a real service worker / offline support.
- Versioned cache headers in `src/server.ts` (current CSP work is fine; cache-control would be a separate pass).
- Telemetry for these failures.

Once you approve I'll implement and verify in the preview at desktop and a mobile viewport.
