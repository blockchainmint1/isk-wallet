## Goal

Bring the TXC Web Wallet improvements into this ISK wallet. Both projects are siblings (same TanStack/bitcoinjs stack, same Omni layer, identical dependencies) — only chain branding and a few magic numbers differ, so most code ports cleanly. The TXC `Wallet.tsx` is ~440 lines bigger; the new code lives mostly in well-isolated new files plus three targeted Wallet.tsx insertions.

I'll do this in three phases so you can test each before the next.

## Phase 1 — Multi-recipient send (smallest, lowest risk)

Today the Send sheet sends to exactly one address. The TXC version turns that into a list of recipient rows ("Add recipient" / "Remove") plus a "Command" mode that parses a text block. Single-recipient sending is unchanged for users who don't add a row.

- Add `src/lib/txc/send-command.ts` (parser for the textbox mode).
- Edit `src/components/wallet/Wallet.tsx` Send sheet only:
  - state `recipients: { address, amount }[]` instead of single fields,
  - tab between **Wizard** / **Command**,
  - per-row Max button that subtracts other rows + estimated fee,
  - build outputs array; existing `buildAndSign` already accepts multiple outputs.
- No vault / storage changes. No new deps.

## Phase 2 — HD Wallet view + auto-rotating receive

New "HD Wallet" card per seed at the top of the account list. Shows combined balance across every address that seed has ever touched (BIP44 gap-limit walk, 20-empty stop), merged tx history (dedup by txid), rotating Receive address (`/0/i` next-unused), Send that pools UTXOs from the whole seed and sends change to next-unused `/1/i`. Existing per-index account rows stay.

- New `src/lib/txc/hd.ts` — discovery + aggregation.
- Extend `src/lib/txc/wallet.ts` — add `deriveHdAddressAt(seed, type, branch, index)` and `buildAndSignFromHd(...)` (pooled UTXOs, multi-key signing, change to internal branch).
- Extend `src/lib/txc/storage.ts` — `SeedEntry.hd: { legacy: {external, internal, issuedExternal}, segwit: {…} }` cache.
- New `src/components/wallet/HdGroupPanel.tsx` — the card + its own Receive/Send sheets.
- `src/components/wallet/Wallet.tsx` — render one `HdGroupPanel` per seed above the existing rows.

Tradeoffs called out by the TXC plan, carried over unchanged:
- 20-address gap limit, no UI knob.
- Rotating address has a "Pin current" toggle per HD wallet for users who hate rotation.
- Imported single WIFs can't join an HD wallet — they stay as standalone rows.
- For coinbase / mining payouts, rotation doesn't retroactively change the address your miner is paying.

## Phase 3 — Tokens UI (Omni)

ISK already has the Omni payload code (`src/lib/txc/omni.ts`) and the Omni RPC client (`src/lib/omni.functions.ts`), so this is mostly UI. **Worth confirming before I build it**: do you actively use Omni tokens on ISK? If not, I'd skip Phase 3 and leave it for later.

If yes:
- New `src/lib/txc/tokens.ts` (visibility + property metadata cache) and `src/lib/txc/token-send.ts` (token send builder using `buildAndSignWithOutputs`).
- New `src/components/wallet/tokens/` (4 files: TokenList, TokenPicker, TokenDetailSheet, TokenAllowlistPanel).
- Send sheet gets a token picker; sending a token forces single-recipient mode.
- `BUILTIN_ALLOWLIST` starts empty (TXC's was also empty); you tell me ISK property IDs to seed it with, or leave empty and let users add their own.

## Branding / chain-rename pass (applies to every file copied)

The TXC project hard-codes "TEXITcoin", "texitcoin", "txc", and `mempool.texitcoin.org` in UI strings, the QR / payment-URI parser, and the recovery text file. While porting each file I'll rewrite those for ISK:

- "TEXITcoin Wallet" → "Iskander Wallet"
- "TEXITcoin" / "texitcoin" → "Iskander" / "iskandercoin"
- BIP21 schemes accepted: `iskandercoin`, `isk` (replacing `texitcoin`, `txc`)
- "View address on mempool.texitcoin.org" tooltip → "…mempool.iskandercoin.com"
- Wrong-chain QR rejection list keeps Bitcoin/Litecoin/etc. but excludes ISK

Network constants (`TXC_NETWORK`, coin type 969696, API base) stay as you already have them — those are correct for ISK and the ported code reads them from `network.ts`.

## Things I will NOT change

- Vault encryption format / `EncryptedBlob` / passphrase wording (just renamed last turn).
- Network constants in `network.ts`.
- Server-side files, auth, Supabase wiring.
- Existing per-index account rows or the "Total Received / Sent" reconciliation we fixed earlier.

## Technical notes

- No new npm dependencies — TXC and ISK have identical `package.json`.
- HD discovery makes one `addressInfo` call per scanned index (≤20 per branch beyond highest used). Cached in localStorage so refresh is cheap.
- HD send signs each input with its own derived key, so a single tx may carry signatures from many `m/.../i` keys.
- Tokens UI calls existing `omni.functions.ts` server functions — no edge-function changes.

## Open questions before I start

1. **Phase 3 (tokens)** — port now, or skip? If port, any property IDs to put in the built-in allowlist?
2. Anything in the TXC version you've seen and *don't* want?

If you just say "go", I'll do Phase 1 and 2 and pause before Phase 3 for your call on tokens.
