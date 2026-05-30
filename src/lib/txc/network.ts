// Iskander (ISK) network parameters.
// P2PKH 0x2d (K...), P2SH 0x2c, WIF 0xad, bech32 HRP "isk", SLIP-44 969696.
// BIP32 = Bitcoin defaults (xpub/xprv).
// All chain calls hit the Esplora-compatible API at mempool.iskandercoin.com.
export const TXC_NETWORK = {
  messagePrefix: "Iskander Signed Message:\n",
  bech32: "isk",
  bip32: {
    public: 0x0488b21e,
    private: 0x0488ade4,
  },
  pubKeyHash: 0x2d,
  scriptHash: 0x2c,
  wif: 0xad,
} as const;

export const TXC_COIN_TYPE = 969696;
// BIP44 — legacy P2PKH addresses (K…)
export const TXC_DERIVATION_BASE = `m/44'/${TXC_COIN_TYPE}'/0'/0`;
// BIP84 — native SegWit P2WPKH addresses (isk1q…)
export const TXC_BIP84_BASE = `m/84'/${TXC_COIN_TYPE}'/0'/0`;
export const TXC_DECIMALS = 8;
export const TXC_DUST_SATS = 10_000;
export const TXC_DEFAULT_FEE_RATE = 5; // sat/vB

export const TXC_API_BASE = "https://mempool.iskandercoin.com/api";
export const TXC_EXPLORER_TX = (txid: string) =>
  `https://mempool.iskandercoin.com/tx/${txid}`;
export const TXC_EXPLORER_ADDR = (addr: string) =>
  `https://mempool.iskandercoin.com/address/${addr}`;
