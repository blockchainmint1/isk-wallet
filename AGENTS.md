# Wallet data access

- Retrieve raw parent transactions through `esplora.txHex`, sharing concurrent requests and verifying their IDs before signing; this preserves legacy-input verification across sends and sweeps.- Keep `esplora.txHex` lookups throttled (a few in parallel) with retries on 404/429/5xx; the node behind the explorer rejects bursts with "Work queue depth exceeded", which breaks many-input sends.

# Wallet safety rules

- Pass every imported seed phrase through `canonicalMnemonic` before validating and storing; never change how an already-stored phrase is derived, or existing funds move to different addresses.
- Vault format changes ship reader-first: `decryptJson` must open a new blob version one release before `encryptJson` writes it, so a rollback never strands a vault. `VAULT_WRITE_VERSION` is the only switch for what gets written; confirm the live bundle reads the new version before raising it.
- Compute fees with `feeForVBytes` and fee inputs with `clampFeeRate`; fractional sats crash `BigInt` output values.
- Omni server functions stay closed unless `OMNI_PUBLIC_ENABLED=true`; `omniSyncTick` additionally requires `OMNI_SYNC_SECRET` because it writes shared state.
