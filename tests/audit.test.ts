import { expect, test } from "bun:test";
import bs58check from "bs58check";
import { Transaction } from "bitcoinjs-lib";
import {
  addressFromScan,
  buildAndSign,
  canonicalMnemonic,
  deriveAccount,
  feeForVBytes,
  getAccountWif,
  importWif,
  signMessage,
  validateMnemonic,
  verifyMessage,
} from "../src/lib/txc/wallet";
import { clampFeeRate, isUnusuallyHighFee, TXC_MAX_FEE_RATE } from "../src/lib/txc/network";
import { decryptJson, encryptJson, isEncryptedBlob, type EncryptedBlob } from "../src/lib/txc/crypto";

const SEED = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

test("a seed phrase typed with capitals, tabs, newlines or double spaces gives the standard wallet", async () => {
  const messy = "  Abandon abandon  ABANDON\tabandon\nabandon abandon abandon abandon abandon abandon abandon   about ";
  expect(canonicalMnemonic(messy)).toBe(SEED);
  expect(await validateMnemonic(messy)).toBe(true);
  const fromMessy = await deriveAccount(canonicalMnemonic(messy), 0, "segwit");
  const fromClean = await deriveAccount(SEED, 0, "segwit");
  expect(fromMessy.address).toBe(fromClean.address);
});

function uncompressedWif(): string {
  const raw = new Uint8Array(33);
  raw[0] = 0xad;
  raw.fill(7, 1);
  return bs58check.encode(raw);
}

test("an old-style uncompressed key exports as the same key and keeps its address", async () => {
  const wif = uncompressedWif();
  const account = await importWif(wif);
  expect(account.compressed).toBe(false);
  const exported = await getAccountWif(account);
  expect(exported).toBe(wif);
  expect((await importWif(exported)).address).toBe(account.address);
});

test("a message signed by an uncompressed key verifies against its own address", async () => {
  const account = await importWif(uncompressedWif());
  expect(await verifyMessage(account.address, "hello", await signMessage(account, "hello"))).toBe(true);
});

test("an uncompressed key is refused for SegWit with a clear reason", async () => {
  await expect(importWif(uncompressedWif(), undefined, "segwit")).rejects.toThrow("uncompressed");
});

test("a derived key still exports compressed and signs verifiably", async () => {
  const account = await deriveAccount(SEED, 0, "legacy");
  expect((await importWif(await getAccountWif(account))).address).toBe(account.address);
  expect(await verifyMessage(account.address, "hi", await signMessage(account, "hi"))).toBe(true);
});

test("fee rates are whole numbers between 1 and the maximum", () => {
  expect(clampFeeRate(2.5)).toBe(3);
  expect(clampFeeRate(0)).toBe(1);
  expect(clampFeeRate(Number.NaN)).toBe(1);
  expect(clampFeeRate(99999)).toBe(TXC_MAX_FEE_RATE);
  expect(Number.isInteger(feeForVBytes(147, 2.5))).toBe(true);
});

test("a fee above 5% of the amount, or above 1 ISK, is flagged; a normal one is not", () => {
  expect(isUnusuallyHighFee(600_000, 10_000_000)).toBe(true);
  expect(isUnusuallyHighFee(150_000_000, 100_000_000_000)).toBe(true);
  expect(isUnusuallyHighFee(62_000, 73_519_199_000_000)).toBe(false);
  expect(isUnusuallyHighFee(500, 1_000)).toBe(false);
});

test("a typed decimal fee rate sends, and the reported fee includes dust change given to miners", async () => {
  const account = await deriveAccount(SEED, 0, "segwit");
  const dest = (await deriveAccount(SEED, 1, "segwit")).address;
  const { hex, feeSats } = await buildAndSign({
    account,
    utxos: [{ txid: "11".repeat(32), vout: 0, value: 100_000 }],
    outputs: [{ address: dest, amountSats: 95_000 }],
    feeRate: 2.5,
  });
  const tx = Transaction.fromHex(hex);
  expect(tx.outs.length).toBe(1);
  expect(feeSats).toBe(5_000);
});

test("scanned codes: ISK links and bare addresses are accepted, other coins refused", () => {
  expect(addressFromScan("ISK1QKHKGSTU0DRSHRZJ9342FTLN3S7KM8P3VD83EZU")).toBe("isk1qkhkgstu0drshrzj9342ftln3s7km8p3vd83ezu");
  expect(addressFromScan("iskander:KBfFqgUqyAZW1jw38L7DcNDCKTvXgEeLWA?amount=1.5")).toBe("KBfFqgUqyAZW1jw38L7DcNDCKTvXgEeLWA");
  expect(addressFromScan("isk:KBfFqgUqyAZW1jw38L7DcNDCKTvXgEeLWA")).toBe("KBfFqgUqyAZW1jw38L7DcNDCKTvXgEeLWA");
  expect(addressFromScan("bitcoin:bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh")).toBeNull();
});

async function encryptV2(data: unknown, pass: string, iter: number): Promise<EncryptedBlob> {
  const te = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey("raw", te.encode(pass), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(JSON.stringify(data))));
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  return { v: 2, kdf: "PBKDF2-SHA256", iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

test("today's vaults still open, and a stronger future vault opens too", async () => {
  const today = await encryptJson({ hello: "isk" }, "correct horse battery", 1);
  expect(today.v).toBe(1);
  expect((await encryptJson({}, "correct horse battery")).v).toBe(2);
  expect(await decryptJson<{ hello: string }>(today, "correct horse battery")).toEqual({ hello: "isk" });
  const stronger = await encryptV2({ hello: "isk" }, "correct horse battery", 600_000);
  expect(await decryptJson<{ hello: string }>(stronger, "correct horse battery")).toEqual({ hello: "isk" });
  await expect(decryptJson(stronger, "wrong password")).rejects.toThrow();
});

test("the stronger save format is written with 600,000 rounds and opens again", async () => {
  const saved = await encryptJson({ hello: "isk" }, "correct horse battery", 2);
  expect(saved).toMatchObject({ v: 2, kdf: "PBKDF2-SHA256", iter: 600_000 });
  expect(isEncryptedBlob(saved)).toBe(true);
  expect(await decryptJson<{ hello: string }>(saved, "correct horse battery")).toEqual({ hello: "isk" });
  await expect(decryptJson(saved, "wrong password")).rejects.toThrow();
});

test("a wallet file claiming absurdly weak or huge stretching is refused", async () => {
  const weak = { ...(await encryptV2({}, "p", 100_000)), iter: 10 };
  expect(isEncryptedBlob(weak)).toBe(false);
  expect(isEncryptedBlob({ ...weak, iter: 999_999_999 })).toBe(false);
  await expect(decryptJson(weak as EncryptedBlob, "p")).rejects.toThrow("Unrecognised");
});

test("an old-style coin whose reported amount differs from the blockchain record is refused", async () => {
  const account = await deriveAccount(SEED, 0, "legacy");
  const dest = (await deriveAccount(SEED, 1, "legacy")).address;
  const { address: addr, Transaction: Tx } = await import("bitcoinjs-lib");
  const { TXC_NETWORK } = await import("../src/lib/txc/network");
  const parent = new Tx();
  parent.addInput(new Uint8Array(32).fill(7), 0);
  parent.addOutput(addr.toOutputScript(account.address, TXC_NETWORK), 5_000_000n);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(parent.toHex())) as unknown as typeof fetch;
  try {
    const spend = (value: number) =>
      buildAndSign({
        account,
        utxos: [{ txid: parent.getId(), vout: 0, value }],
        outputs: [{ address: dest, amountSats: 50_000 }],
        feeRate: 2,
      });
    // Explorer under-reports 0.05 ISK as 0.001: the rest would have gone to miners.
    await expect(spend(100_000)).rejects.toThrow(/does not match the blockchain record/);
    // The true amount still sends, with ordinary change.
    const { hex, feeSats } = await spend(5_000_000);
    const tx = Tx.fromHex(hex);
    expect(tx.outs.length).toBe(2);
    expect(feeSats).toBeLessThan(1_000);
  } finally {
    globalThis.fetch = realFetch;
  }
});
