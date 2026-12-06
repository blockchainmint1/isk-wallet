# Wallet data access

- Retrieve raw parent transactions through `esplora.txHex`, sharing concurrent requests and verifying their IDs before signing; this preserves legacy-input verification across sends and sweeps.- Keep `esplora.txHex` lookups throttled (a few in parallel) with retries on 404/429/5xx; the node behind the explorer rejects bursts with "Work queue depth exceeded", which breaks many-input sends.
