# Wallet data access

- Retrieve raw parent transactions through `esplora.txHex`, sharing concurrent requests and verifying their IDs before signing; this preserves legacy-input verification across sends and sweeps.