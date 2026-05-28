# TEXITcoin Web Wallet — Build Plan

## How fast?
Roughly one focused build session. The chain has a live Esplora-style API at `https://mempool.texitcoin.org/api`, so I don't actually need to wire up your private RPC for v1 — Esplora covers balance, history, UTXOs, and broadcast. Your RPC URL becomes an optional fallback rather than a hard dependency, which removes most of the backend work.

## Scope (v1)
- Non-custodial — keys never leave the browser.
- Create wallet (BIP39 12/24-word seed) + import seed + import WIF.
- Multi-account UI (multiple addresses under one seed, plus standalone WIF imports).
- Send / receive with QR (address QR + scan a "pay to" QR).
- Live balance, confirmed/unconfirmed split, tx history.
- Encrypted-at-rest wallet in `localStorage` (AES-GCM, key derived from passphrase via PBKDF2/Argon2).

## TEXITcoin network config
Derived from research against `mempool.texitcoin.org`, `texitcoin.org`, SLIP-44, and the cryptopop.sg dev guide:
- P2PKH version: `0x42` (addresses start with `T`) — confirmed against live chain
- WIF prefix: `0xC2` (compressed keys start with `V`) — derived (P2PKH + 0x80)
- P2SH version: `0x32` (assumed Litecoin-fork pattern, addresses start `M`) — needs one on-chain confirmation
- BIP44 coin type: `696969` (registered in SLIP-44 as TXC)
- Derivation path: `m/44'/696969'/0'/0/i`
- Message-sign prefix: `"Texitcoin Signed Message:\n"`
- BIP32 xpub/xprv: Bitcoin defaults until proven otherwise
- Bech32 HRP: not used on-chain — v1 ships legacy P2PKH only; no segwit address generation
- Dust: 10,000 sats. Default fee: 5 sat/vB (Esplora reports 1, we pad for reliability).

I'll surface these as constants in one file (`src/lib/txc/network.ts`) so the two unconfirmed bytes (P2SH, WIF) can be corrected in one place once verified.

## Architecture

```text
src/
  lib/txc/
    network.ts          # TXC network object for bitcoinjs-lib
    wallet.ts           # BIP39/BIP32 derivation, WIF import, address gen
    crypto.ts           # AES-GCM encrypt/decrypt vault with passphrase
    storage.ts          # localStorage vault read/write
    esplora.ts          # client for mempool.texitcoin.org/api
    tx.ts               # build + sign + broadcast (coin selection)
    units.ts            # sats <-> TXC formatting
  components/wallet/
    UnlockScreen.tsx    # create / import / unlock
    AccountsList.tsx    # switch between derived accounts + imported WIFs
    BalancePanel.tsx
    ReceivePanel.tsx    # address + QR
    SendPanel.tsx       # to-address, amount, fee, review, broadcast
    HistoryList.tsx
    QrScanner.tsx
  routes/
    index.tsx           # wallet shell (single SPA route)
```

All chain calls go directly from the browser to `https://mempool.texitcoin.org/api` — same-origin CORS isn't an issue for that public endpoint. Nothing requires a server, so no Lovable Cloud needed for v1.

## Libraries
- `bitcoinjs-lib` — keys, addresses, PSBT signing with our custom network
- `bip39` + `@scure/bip32` (or `bip32` w/ `tiny-secp256k1`) — seed + HD
- `qrcode` + `@yudiel/react-qr-scanner` — QR generation + camera scan
- `zod` — input validation (addresses, amounts)
- existing shadcn/ui + Tailwind for UI

## Flows

**Create wallet:** generate 12-word mnemonic → user confirms backup → set passphrase → encrypt seed → store in `localStorage` → derive `m/44'/696969'/0'/0/0` → show address.

**Import:** seed phrase OR WIF (`V…`) → same encryption + storage path.

**Send:** validate address (decode base58, check version byte) → fetch UTXOs from Esplora → coin-select (largest-first w/ change) → build PSBT → sign with derived/imported key → `POST /api/tx` with raw hex → show txid + link to `explorer.texitcoin.org`.

**Refresh:** poll `/address/{a}` and `/address/{a}/txs` every ~15s while the tab is focused.

## Security notes
- Seed/WIF only ever live in memory or as AES-GCM ciphertext in `localStorage`.
- Passphrase never persisted; user re-enters to unlock.
- Validate every address before send (version byte must be `0x42` or `0x32`).
- No telemetry, no remote logging of any wallet data.
- A clear "this is beta software — back up your seed" banner.

## v1 explicitly excludes
- Native segwit / bech32 sending (no on-chain usage observed)
- Hardware wallet support
- Multisig
- Omni Layer / TXC-issued tokens
- Server-side custody or push notifications
- Your private RPC endpoint — kept in reserve; not wired in v1

## What I need from you to start
Nothing blocking. The two unconfirmed network bytes (P2SH `0x32`, WIF `0xC2`) are derived from convention and can be verified against any existing TXC address/key you have on hand after v1 lands. If you can paste one valid WIF and one P2SH address (`M…` or `3…`), I'll lock those in before shipping.

Ready to build on approval.