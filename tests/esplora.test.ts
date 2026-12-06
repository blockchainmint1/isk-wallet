import { afterEach, expect, test } from "bun:test";
import { Transaction } from "bitcoinjs-lib";
import { esplora } from "../src/lib/txc/esplora";

const originalFetch = globalThis.fetch;
const parent = new Transaction();
parent.addInput(new Uint8Array(32).fill(1), 0);
parent.addOutput(new Uint8Array([0x51]), 1000n);
const txid = parent.getId();
const hex = parent.toHex();

afterEach(() => { globalThis.fetch = originalFetch; });

test("a primary 404 retrieves the same verified transaction from the alternate ISK explorer", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return url.startsWith("https://api.")
      ? new Response(hex)
      : new Response("Transaction not found", { status: 404 });
  }) as typeof fetch;
  expect(await esplora.txHex(txid)).toBe(hex);
  expect(urls).toEqual([
    `https://mempool.iskandercoin.com/api/tx/${txid}/hex`,
    `https://api.mempool.iskandercoin.com/api/tx/${txid}/hex`,
  ]);
});

test("concurrent inputs sharing a parent request its raw transaction once", async () => {
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    await Promise.resolve();
    return new Response(hex);
  }) as typeof fetch;
  expect(await Promise.all([esplora.txHex(txid), esplora.txHex(txid)])).toEqual([hex, hex]);
  expect(requests).toBe(1);
});

test("a missing transaction on both hosts stops preparation without broadcasting", async () => {
  globalThis.fetch = (async () => new Response("Not found", { status: 404 })) as typeof fetch;
  await expect(esplora.txHex(txid)).rejects.toThrow("Nothing was sent");
});

test("a successful response for a different transaction is rejected", async () => {
  globalThis.fetch = (async () => new Response(hex)) as typeof fetch;
  await expect(esplora.txHex("ab".repeat(32))).rejects.toThrow("different transaction");
});

test("failed lookups are not cached permanently", async () => {
  globalThis.fetch = (async () => new Response("Not found", { status: 404 })) as typeof fetch;
  await expect(esplora.txHex(txid)).rejects.toThrow("Nothing was sent");
  globalThis.fetch = (async () => new Response(hex)) as typeof fetch;
  expect(await esplora.txHex(txid)).toBe(hex);
});