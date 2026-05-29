# Add Chain Parameters to texitcoin.org/build

The `/build` page documents the REST API but omits every chain constant a wallet/library implementer needs. This plan adds a new section that closes that gap — the same gap that caused the `0xC1` vs `0xC2` mistake here twice.

## Where to do the work

Switch to the **texitcoin.org** project. I cannot edit it from this project. Once you open it and say go, I'll do everything below in a single pass.

## What I'll add to `/build`

A new section, slotted between **"Three layers, one network."** (Developer API intro) and the existing **Network REST** tab — or as a new tab alongside the existing three. Recommended placement: new top-level section titled **"Chain parameters"** above the REST tabs, so library authors see it first.

### Section contents

1. **Consensus basics** table — algorithm (Scrypt), block target (180 s), coin unit, halving interval, retarget algorithm.
2. **Address & key format** table — the critical one:
   - `PUBKEY_ADDRESS` `0x42` → `T…`
   - `SCRIPT_ADDRESS` `0x32` → `M…`
   - `SECRET_KEY` (WIF) **`0xC1`** → `V…`
   - BIP32 xpub/xprv version bytes
   - Bech32 HRP (if SegWit enabled)
   - Explicit callout: **WIF byte is NOT `pubKeyHash + 0x80`. Use `0xC1`.**
3. **Verification vector** — known-good address `Tb55Ha4F6rAdxGPgTftraq2VuLDRFQhnFi` so implementers can self-test.
4. **BIP support matrix** — BIP32 / 39 / 44 (SLIP-0044 coin type) / 141 / 173.
5. **Network ports & magic** — P2P port, RPC port, network magic bytes, genesis hash, default seeds.
6. **`bitcoinjs-lib` network object** — copy-pasteable TypeScript snippet using the constants above.
7. **Worked transaction example** — 6 steps from WIF decode → broadcast, referencing the existing REST endpoints (plus suggested additions: `/api/address/:addr/utxo`, `/api/fee-estimates`, `/api/blocks/tip/{height,hash}`).
8. **Common integration mistakes** — short list including the WIF foot-gun, LTC preset reuse, compression-flag confusion.

### Items marked "(verify)"

I don't have first-hand confirmation of these — I'll render them as visible `TODO` badges in the page so you can fill them from `chainparams.cpp` without shipping wrong info:

- Halving interval & retarget algorithm
- BIP32 version bytes (likely Bitcoin defaults but unverified)
- SLIP-0044 coin type
- SegWit / Bech32 status and HRP
- P2P/RPC ports, network magic, genesis hash, seed nodes
- Exact `messagePrefix` string

Fastest unblock: one screenshot of `CMainParams` from Texitcoin Core and I can fill all of them.

## Style & structure

- Match the existing `/build` visual language: same card/tab components, same heading rhythm ("Section eyebrow" + `##` title), same `curl`-style code blocks for snippets.
- Use the existing table component if there is one; otherwise a simple semantic `<table>` styled to match.
- TODO badges: a small muted pill (`bg-muted text-muted-foreground`) reading `verify`.
- No new dependencies.
- Add anchor links (`#chain-params`, `#address-format`, etc.) and a "Chain parameters" entry to the top-of-page anchor row next to "Explore the API" / "Network resources".

## SEO

- Update the route's `head()`: title → `Build on TEXITcoin — Chain parameters & developer API`, meta description mentioning WIF/address prefixes so it ranks for "texitcoin WIF byte" / "txc address prefix" searches.

## Out of scope

- No changes to the live network widget, the resources grid, or the Omni Layer / IPFS tabs.
- No backend changes; this is a static content addition.

---

Open the texitcoin.org project and tell me to go. If you can paste the `CMainParams` block (or a screenshot of it) when you do, I'll ship it without any `verify` TODOs.
