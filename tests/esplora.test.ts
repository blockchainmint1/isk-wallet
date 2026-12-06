import { afterEach, beforeEach, expect, test } from "bun:test";
import { Transaction } from "bitcoinjs-lib";
import { esplora } from "../src/lib/txc/esplora";
import { filterPendingSpent, recordSpentInputs } from "../src/lib/txc/pending-spends";

const originalFetch = globalThis.fetch;
function makeParent(seed: number) {
  const parent = new Transaction();
  parent.addInput(new Uint8Array(32).fill(seed), 0);
  parent.addOutput(new Uint8Array([0x51]), 1000n);
  return { txid: parent.getId(), hex: parent.toHex() };
}
let seed = 0;
let txid = "";
let hex = "";

beforeEach(() => { ({ txid, hex } = makeParent(++seed)); });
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
test("a busy explorer refusing a lookup on both hosts is retried until it answers", async () => {
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return requests <= 2
      ? new Response("Non-JSON RPC response (500): Work queue depth exceeded", { status: 404 })
      : new Response(hex);
  }) as typeof fetch;
  expect(await esplora.txHex(txid)).toBe(hex);
  expect(requests).toBe(3);
});

test("a send with many inputs looks up at most three parents at a time", async () => {
  const parents = Array.from({ length: 12 }, (_, i) => makeParent(100 + i));
  const byId = new Map(parents.map((p) => [p.txid, p.hex]));
  let active = 0;
  let peak = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return new Response(byId.get(String(input).split("/tx/")[1].split("/")[0])!);
  }) as typeof fetch;
  const results = await Promise.all(parents.map((p) => esplora.txHex(p.txid)));
  expect(results).toEqual(parents.map((p) => p.hex));
  expect(peak).toBe(3);
});

function pendingSpendOf(parentTxid: string) {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const spend = new Transaction();
  spend.addInput(Uint8Array.from(parentTxid.match(/../g)!.map((b) => parseInt(b, 16))).reverse(), 0);
  spend.addOutput(new Uint8Array([0x51]), 900n);
  recordSpentInputs(spend.toHex(), spend.getId());
}

test("a busy explorer does not release coins already spent by a pending send", async () => {
  pendingSpendOf(txid);
  globalThis.fetch = (async () =>
    new Response("Non-JSON RPC response (500): Work queue depth exceeded", { status: 404 })) as typeof fetch;
  expect(await filterPendingSpent([{ txid, vout: 0 }])).toEqual([]);
});

test("coins are released when the explorer confirms the pending send does not exist", async () => {
  pendingSpendOf(txid);
  globalThis.fetch = (async () => new Response("Transaction not found", { status: 404 })) as typeof fetch;
  expect(await filterPendingSpent([{ txid, vout: 0 }])).toEqual([{ txid, vout: 0 }]);
});
