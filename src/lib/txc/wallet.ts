// Wallet primitives: HD derivation, WIF import, address generation.
// Lazy-loads bitcoinjs-lib + tiny-secp256k1 (wasm) so SSR never touches them.
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { pbkdf2 } from "@noble/hashes/pbkdf2";

import { BIP39_ENGLISH_WORDLIST } from "./bip39-wordlist";
import { TXC_DERIVATION_BASE, TXC_NETWORK } from "./network";

const BIP39_WORDS: readonly string[] = BIP39_ENGLISH_WORDLIST;

// Buffer is loaded lazily (client-only) alongside the crypto libs so SSR never
// touches "buffer" or "node:buffer" (both blow up in the worker bundle).
type BufferCtor = typeof import("buffer").Buffer;
let Buffer: BufferCtor;

let bufferPromise: Promise<BufferCtor> | null = null;
let walletLibsPromise: Promise<{
  bitcoin: typeof import("bitcoinjs-lib");
  ECPair: import("ecpair").ECPairAPI;
  BIP32: import("bip32").BIP32API;
}> | null = null;

async function ensureBuffer() {
  if (!bufferPromise) {
    bufferPromise = (async () => {
      const bufferMod = await import("buffer/");
      const mod = bufferMod as unknown as {
        Buffer?: BufferCtor;
        default?: { Buffer?: BufferCtor } | BufferCtor;
      };
      const defaultExport = mod.default;
      const resolvedBuffer =
        mod.Buffer ??
        (typeof defaultExport === "function"
          ? defaultExport
          : defaultExport?.Buffer);
      if (!resolvedBuffer?.from) {
        throw new Error("Browser Buffer polyfill failed to load");
      }
      Buffer = resolvedBuffer;
      const g = globalThis as { Buffer?: unknown };
      if (!g.Buffer) g.Buffer = Buffer;
      return Buffer;
    })();
  }
  return bufferPromise;
}

async function getLibs() {
  if (!walletLibsPromise) {
    walletLibsPromise = (async () => {
      await ensureBuffer();

      // Now safe to load the signing/address libraries in parallel.
      const [bitcoin, ecpairMod, bip32Mod, ecc] = await Promise.all([
        import("bitcoinjs-lib"),
        import("ecpair"),
        import("bip32"),
        import("@bitcoinerlab/secp256k1"),
      ]);
      const eccLib = (ecc as { default?: unknown }).default ?? ecc;
      bitcoin.initEccLib(eccLib as never);
      const ECPair = ecpairMod.ECPairFactory(eccLib as never);
      const BIP32 = bip32Mod.BIP32Factory(eccLib as never);
      return { bitcoin, ECPair, BIP32 };
    })();
  }
  return walletLibsPromise;
}

function randomEntropy(size: number) {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) {
    throw new Error("Secure browser crypto is unavailable");
  }
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBinary(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(2).padStart(8, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error("Invalid hex length");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}


function entropyToMnemonic(entropy: Uint8Array) {
  const entropyBits = bytesToBinary(entropy);
  const checksumLength = entropy.length / 4;
  const checksumBits = bytesToBinary(sha256(entropy)).slice(0, checksumLength);
  const bits = entropyBits + checksumBits;
  const words = bits.match(/.{1,11}/g)?.map((chunk) => {
    return BIP39_WORDS[Number.parseInt(chunk, 2)];
  });

  if (!words || words.some((word) => !word)) {
    throw new Error("Failed to map entropy to BIP39 words");
  }

  return words.join(" ");
}

export interface AccountKey {
  index: number; // derivation index, or -1 for imported WIFs
  label: string;
  address: string;
  // Returns a signer for PSBT signing. Returns the private key bytes + pub.
  getSigner: () => Promise<Signer>;
}

export interface Signer {
  publicKey: Uint8Array;
  sign: (hash: Uint8Array) => Uint8Array;
}

export async function generateMnemonic(strength: 128 | 256 = 128): Promise<string> {
  return entropyToMnemonic(randomEntropy(strength / 8));
}

export async function validateMnemonic(mnemonic: string): Promise<boolean> {
  const words = mnemonic.trim().toLowerCase().split(/\s+/);
  if (![12, 15, 18, 21, 24].includes(words.length)) return false;
  const bits = words.map((word) => {
    const index = BIP39_WORDS.indexOf(word);
    return index < 0 ? null : index.toString(2).padStart(11, "0");
  });
  if (bits.some((bit) => bit === null)) return false;

  const joined = bits.join("");
  const checksumLength = words.length / 3;
  const entropyLength = joined.length - checksumLength;
  const entropyBits = joined.slice(0, entropyLength);
  const checksumBits = joined.slice(entropyLength);
  const entropy = new Uint8Array(entropyLength / 8);
  for (let i = 0; i < entropy.length; i += 1) {
    entropy[i] = Number.parseInt(entropyBits.slice(i * 8, i * 8 + 8), 2);
  }
  return bytesToBinary(sha256(entropy)).slice(0, checksumLength) === checksumBits;
}

function mnemonicToSeed(mnemonic: string, passphrase = "") {
  const encoder = new TextEncoder();
  const password = encoder.encode(mnemonic.normalize("NFKD"));
  const salt = encoder.encode(`mnemonic${passphrase}`.normalize("NFKD"));
  return pbkdf2(sha512, password, salt, { c: 2048, dkLen: 64 });
}

function p2pkhAddress(
  bitcoin: typeof import("bitcoinjs-lib"),
  pubkey: Uint8Array,
): string {
  const { address } = bitcoin.payments.p2pkh({
    pubkey,
    network: TXC_NETWORK,
  });
  if (!address) throw new Error("Failed to derive address");
  return address;
}


export async function deriveAccount(
  mnemonic: string,
  index: number,
  label?: string,
): Promise<AccountKey> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const child = root.derivePath(`${TXC_DERIVATION_BASE}/${index}`);
  if (!child.privateKey) throw new Error("No private key derived");
  const pubkey = child.publicKey;
  const address = p2pkhAddress(bitcoin, pubkey);
  return {
    index,
    label: label ?? `Account ${index + 1}`,
    address,
    getSigner: async () => ({
      publicKey: pubkey,
      sign: (hash) => child.sign(hash),
    }),
  };
}

export async function importWif(
  wif: string,
  label?: string,
): Promise<AccountKey> {
  const { bitcoin, ECPair } = await getLibs();
  const pair = ECPair.fromWIF(wif.trim(), TXC_NETWORK);
  const pubkey = pair.publicKey;
  const address = p2pkhAddress(bitcoin, pubkey);
  return {
    index: -1,
    label: label ?? `Imported ${address.slice(0, 6)}…`,
    address,
    getSigner: async () => ({
      publicKey: pubkey,
      sign: (hash) => pair.sign(hash),
    }),
  };
}

export async function validateTxcAddress(addr: string): Promise<boolean> {
  const { bitcoin } = await getLibs();
  try {
    bitcoin.address.toOutputScript(addr.trim(), TXC_NETWORK);
    return true;
  } catch {
    return false;
  }
}

// Build, sign, and broadcast a P2PKH spend.
export async function buildAndSign(args: {
  account: AccountKey;
  utxos: { txid: string; vout: number; value: number }[];
  toAddress: string;
  amountSats: number;
  feeRate: number; // sat/vB
}): Promise<{ hex: string; feeSats: number }> {
  const { bitcoin } = await getLibs();
  const { account, utxos, toAddress, amountSats, feeRate } = args;
  const signer = await account.getSigner();

  // Fetch prev tx hex for each input (legacy P2PKH needs nonWitnessUtxo).
  const prevHexes = await Promise.all(
    utxos.map(async (u) => {
      const res = await fetch(
        `https://mempool.texitcoin.org/api/tx/${u.txid}/hex`,
      );
      if (!res.ok) throw new Error(`Failed to fetch prev tx ${u.txid}`);
      return res.text();
    }),
  );

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  utxos.forEach((u, i) => {
    psbt.addInput({
      hash: u.txid,
      index: u.vout,
      nonWitnessUtxo: hexToBytes(prevHexes[i]),
    });
  });

  // Rough size estimate: 10 + 148*in + 34*out
  const numOutputs = 2; // assume change for fee estimation
  const estVBytes = 10 + 148 * utxos.length + 34 * numOutputs;
  const fee = Math.max(estVBytes * feeRate, 250);

  const totalIn = utxos.reduce((s, u) => s + u.value, 0);
  const change = totalIn - amountSats - fee;
  if (change < 0) throw new Error("Insufficient funds for amount + fee");

  psbt.addOutput({ address: toAddress, value: BigInt(amountSats) });
  if (change >= 10_000) {
    psbt.addOutput({ address: account.address, value: BigInt(change) });
  }
  // If change is dust, it goes to miners as additional fee.

  const ecSigner = {
    publicKey: signer.publicKey,
    sign: (hash: Uint8Array) => signer.sign(new Uint8Array(hash)),
  };
  for (let i = 0; i < utxos.length; i++) {
    psbt.signInput(i, ecSigner as never);
  }

  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), feeSats: fee };
}
