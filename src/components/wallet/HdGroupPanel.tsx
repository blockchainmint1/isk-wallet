// Aggregated view across every address that belongs to the same seed.
// Renders a combined balance, merged + deduped tx history, a rotating
// receive address, a pooled-UTXO send tab that spends across every address
// in the group in a single tx, and an Addresses list that drills back into
// the existing per-address panel.

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { Scanner } from "@yudiel/react-qr-scanner";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  ScanLine,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { parseSendCommand, type RecipientRow } from "@/lib/txc/send-command";

import {
  esplora,
  addressBalanceSats,
  partitionMatureUtxos,
  type AddressInfo,
  type Tx,
  type Utxo,
} from "@/lib/txc/esplora";
import { formatTxc, satsToTxc, txcToSats } from "@/lib/txc/units";
import { fetchTxcPrice, formatUsd, satsToUsd } from "@/lib/txc/price";
import {
  TXC_DEFAULT_FEE_RATE,
  TXC_DUST_SATS,
  TXC_MAX_FEE_RATE,
  clampFeeRate,
  isUnusuallyHighFee,
  TXC_EXPLORER_ADDR,
  TXC_EXPLORER_TX,
} from "@/lib/txc/network";
import {
  buildAndSignPooled,
  normalizeTxcAddress,
  addressFromScan,
  validateTxcAddress,
  type AccountKey,
  type AddressType,
} from "@/lib/txc/wallet";
import { devError } from "@/lib/txc/log";


export interface HdGroup {
  seedKey: string;
  label: string;
  addresses: AccountKey[];
}

interface AddrSnapshot {
  account: AccountKey;
  info: AddressInfo | null;
  balanceSats: number;
  unconfirmedSats: number;
  txCount: number;
}

export function HdGroupPanel({
  group,
  ownLabelByAddress,
  onSelectAddress,
}: {
  group: HdGroup;
  ownLabelByAddress: Map<string, string>;
  /** Drill into a single address — opens the existing AccountPanel for that one. */
  onSelectAddress: (address: string) => void;
}) {
  const [snapshots, setSnapshots] = useState<AddrSnapshot[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [loading, setLoading] = useState(false);
  const [usdRate, setUsdRate] = useState<number | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const results = await Promise.all(
        group.addresses.map(async (acct) => {
          try {
            const [info, history] = await Promise.all([
              esplora.addressInfo(acct.address),
              esplora.addressTxs(acct.address),
            ]);
            const { confirmed, unconfirmed } = addressBalanceSats(info);
            return {
              snapshot: {
                account: acct,
                info,
                balanceSats: confirmed,
                unconfirmedSats: unconfirmed,
                txCount: info.chain_stats.tx_count + info.mempool_stats.tx_count,
              } as AddrSnapshot,
              history,
            };
          } catch (e) {
            devError(`HdGroupPanel: failed to fetch ${acct.address}`, e);
            return {
              snapshot: {
                account: acct,
                info: null,
                balanceSats: 0,
                unconfirmedSats: 0,
                txCount: 0,
              } as AddrSnapshot,
              history: [] as Tx[],
            };
          }
        }),
      );
      setSnapshots(results.map((r) => r.snapshot));
      const seen = new Set<string>();
      const merged: Tx[] = [];
      for (const r of results) {
        for (const tx of r.history) {
          if (seen.has(tx.txid)) continue;
          seen.add(tx.txid);
          merged.push(tx);
        }
      }
      merged.sort((a, b) => (b.status.block_time ?? 1e15) - (a.status.block_time ?? 1e15));
      setTxs(merged);
    } catch (e) {
      devError(e);
      toast.error("Failed to load HD wallet data");
    } finally {
      setLoading(false);
    }
  }, [group.addresses]);

  useEffect(() => {
    refresh();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = typeof document !== "undefined" && document.hidden ? 120_000 : 30_000;
      timer = setTimeout(async () => {
        await refresh();
        schedule();
      }, delay);
    };
    schedule();
    const onVis = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        clearTimeout(timer);
        refresh();
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    fetchTxcPrice().then((p) => { if (!cancelled) setUsdRate(p?.USD ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const totals = useMemo(() => {
    const confirmed = snapshots.reduce((n, s) => n + s.balanceSats, 0);
    const unconfirmed = snapshots.reduce((n, s) => n + s.unconfirmedSats, 0);
    return { confirmed, unconfirmed, total: confirmed + unconfirmed };
  }, [snapshots]);

  const receiveAddress = useMemo(() => {
    const byType = new Map<AddressType, AddrSnapshot[]>();
    for (const s of snapshots) {
      if (s.account.index < 0) continue;
      const list = byType.get(s.account.type) ?? [];
      list.push(s);
      byType.set(s.account.type, list);
    }
    const preferType: AddressType = byType.get("segwit")?.length ? "segwit" : "legacy";
    const candidates = (byType.get(preferType) ?? []).sort((a, b) => a.account.index - b.account.index);
    const unused = candidates.find((s) => s.txCount === 0);
    return (unused ?? candidates[candidates.length - 1])?.account;
  }, [snapshots]);

  useEffect(() => {
    if (!receiveAddress) { setQrUrl(null); return; }
    QRCode.toDataURL(receiveAddress.address, { width: 260, margin: 1 })
      .then(setQrUrl)
      .catch(() => setQrUrl(null));
  }, [receiveAddress?.address]);

  const sortedSnapshots = useMemo(
    () => [...snapshots].sort((a, b) => (b.balanceSats + b.unconfirmedSats) - (a.balanceSats + a.unconfirmedSats)),
    [snapshots],
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardDescription>{group.label} · {group.addresses.length} address{group.addresses.length === 1 ? "" : "es"}</CardDescription>
              <CardTitle className="text-3xl font-semibold tabular-nums">
                {formatTxc(totals.confirmed)}
              </CardTitle>
              {totals.unconfirmed !== 0 && (
                <div className="mt-1 text-xs text-amber-500">
                  {totals.unconfirmed > 0 ? "+" : ""}{formatTxc(totals.unconfirmed)} pending
                </div>
              )}
              {usdRate != null && (
                <div className="mt-1 text-xs text-muted-foreground">
                  ≈ {formatUsd(satsToUsd(totals.confirmed, usdRate) ?? 0)}
                </div>
              )}
            </div>
            <Button size="sm" variant="ghost" onClick={refresh} disabled={loading} title="Refresh">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
          </div>
        </CardHeader>
      </Card>

      <Tabs defaultValue="receive">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="receive"><ArrowDownLeft className="mr-1 h-3.5 w-3.5" /> Receive</TabsTrigger>
          <TabsTrigger value="send"><Send className="mr-1 h-3.5 w-3.5" /> Send</TabsTrigger>
          <TabsTrigger value="addresses">Addresses</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="receive" className="mt-3">
          <Card>
            <CardContent className="flex flex-col items-center gap-3 pt-6">
              {qrUrl
                ? <img src={qrUrl} alt="receive address QR" className="h-44 w-44 rounded-md bg-white p-2" />
                : <div className="flex h-44 w-44 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>}
              <div className="text-center">
                <div className="break-all font-mono text-xs">{receiveAddress?.address ?? "—"}</div>
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {receiveAddress?.type === "segwit" ? "Native SegWit (isk1q…)" : "Legacy (K…)"} ·
                  index {receiveAddress?.index} ·
                  {receiveAddress && snapshots.find((s) => s.account.address === receiveAddress.address)?.txCount === 0
                    ? " never used"
                    : " already used (derive another to rotate)"}
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    if (!receiveAddress) return;
                    await navigator.clipboard.writeText(receiveAddress.address);
                    toast.success("Address copied");
                  }}
                  disabled={!receiveAddress}
                >
                  <Copy className="mr-1 h-3.5 w-3.5" /> Copy
                </Button>
                {receiveAddress && (
                  <Button size="sm" variant="ghost" asChild>
                    <a href={TXC_EXPLORER_ADDR(receiveAddress.address)} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1 h-3.5 w-3.5" /> Explorer
                    </a>
                  </Button>
                )}
              </div>
              <p className="max-w-sm text-center text-[11px] text-muted-foreground">
                Picks your earliest unused address. Rotates automatically once it's been used.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="send" className="mt-3">
          <HdSendPanel
            group={group}
            pooledBalance={totals.confirmed}
            receiveAddress={receiveAddress?.address ?? group.addresses[0]?.address ?? ""}
            onSent={refresh}
            ownLabelByAddress={ownLabelByAddress}
          />
        </TabsContent>

        <TabsContent value="addresses" className="mt-3">
          <Card>
            <CardContent className="space-y-1 pt-4">
              {sortedSnapshots.map((s) => (
                <button
                  key={s.account.address}
                  type="button"
                  onClick={() => onSelectAddress(s.account.address)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left transition hover:border-foreground/40 hover:bg-muted/30"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium truncate">{s.account.label}</span>
                      <Badge
                        variant="outline"
                        className={s.account.type === "segwit"
                          ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                          : "border-amber-500/40 text-amber-700 dark:text-amber-400"}
                      >
                        {s.account.type === "segwit" ? "SegWit" : "Legacy"}
                      </Badge>
                      {s.txCount === 0 && <Badge variant="secondary" className="text-[10px]">unused</Badge>}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{s.account.address}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-sm tabular-nums">{formatTxc(s.balanceSats)}</div>
                    {s.unconfirmedSats !== 0 && (
                      <div className="text-[11px] text-amber-500 tabular-nums">
                        {s.unconfirmedSats > 0 ? "+" : ""}{formatTxc(s.unconfirmedSats)} pending
                      </div>
                    )}
                  </div>
                </button>
              ))}
              {sortedSnapshots.length === 0 && (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">No addresses</p>
              )}
              <p className="px-2 pt-2 text-[11px] text-muted-foreground">
                Click an address to open it individually (sign messages, view per-address details).
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="mt-3">
          <Card>
            <CardContent className="space-y-1 pt-4">
              {txs.length === 0 && !loading && (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">No transactions yet</p>
              )}
              {txs.map((tx) => {
                const ownAddrs = new Set(group.addresses.map((a) => a.address));
                let delta = 0;
                for (const v of tx.vout) {
                  if (v.scriptpubkey_address && ownAddrs.has(v.scriptpubkey_address)) delta += v.value;
                }
                for (const i of tx.vin) {
                  if (i.prevout?.scriptpubkey_address && ownAddrs.has(i.prevout.scriptpubkey_address)) delta -= i.prevout.value;
                }
                const incoming = delta >= 0;
                const counterparty =
                  incoming
                    ? tx.vin.find((i) => i.prevout?.scriptpubkey_address && !ownAddrs.has(i.prevout.scriptpubkey_address))?.prevout?.scriptpubkey_address
                    : tx.vout.find((v) => v.scriptpubkey_address && !ownAddrs.has(v.scriptpubkey_address))?.scriptpubkey_address;
                const cpLabel = counterparty ? (ownLabelByAddress.get(counterparty) ?? counterparty) : "—";
                return (
                  <a
                    key={tx.txid}
                    href={TXC_EXPLORER_TX(tx.txid)}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-xs transition hover:border-foreground/40 hover:bg-muted/30"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {incoming
                        ? <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        : <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                      <div className="min-w-0">
                        <div className="truncate font-mono text-[11px]">{cpLabel}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {tx.status.confirmed
                            ? new Date((tx.status.block_time ?? 0) * 1000).toLocaleString()
                            : "Mempool"}
                        </div>
                      </div>
                    </div>
                    <div className={`font-mono tabular-nums ${incoming ? "text-emerald-500" : "text-amber-500"}`}>
                      {incoming ? "+" : ""}{formatTxc(delta)}
                    </div>
                  </a>
                );
              })}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ─────────────────────────── Pooled-UTXO send ─────────────────────────── */

interface MatureUtxoBag {
  byAddress: Map<string, Utxo[]>;
  totalMature: number;
  immatureCount: number;
  immatureSats: number;
  minMatureBlocks: number;
}

async function loadMaturePool(group: HdGroup): Promise<MatureUtxoBag> {
  const tip = await esplora.tipHeight();
  const perAddr = await Promise.all(
    group.addresses.map(async (acct) => {
      try {
        const utxos = await esplora.addressUtxosResolved(acct.address);
        const confirmed = utxos.filter((u) => u.status.confirmed);
        const { mature, immature } = await partitionMatureUtxos(confirmed, tip);
        return { address: acct.address, mature, immature };
      } catch (e) {
        devError(`HdSend: utxo fetch ${acct.address}`, e);
        return { address: acct.address, mature: [] as Utxo[], immature: [] as { utxo: Utxo; blocksLeft: number }[] };
      }
    }),
  );
  const byAddress = new Map<string, Utxo[]>();
  let totalMature = 0;
  let immatureCount = 0;
  let immatureSats = 0;
  let minMatureBlocks = Infinity;
  for (const p of perAddr) {
    if (p.mature.length > 0) byAddress.set(p.address, p.mature);
    totalMature += p.mature.reduce((s, u) => s + u.value, 0);
    immatureCount += p.immature.length;
    immatureSats += p.immature.reduce((s, x) => s + x.utxo.value, 0);
    for (const x of p.immature) if (x.blocksLeft < minMatureBlocks) minMatureBlocks = x.blocksLeft;
  }
  return { byAddress, totalMature, immatureCount, immatureSats, minMatureBlocks };
}

function HdSendPanel({
  group,
  pooledBalance,
  receiveAddress,
  onSent,
  ownLabelByAddress,
}: {
  group: HdGroup;
  pooledBalance: number;
  receiveAddress: string;
  onSent: () => void;
  ownLabelByAddress: Map<string, string>;
}) {
  const [mode, setMode] = useState<"wizard" | "command">("wizard");
  const [recipients, setRecipients] = useState<RecipientRow[]>([{ address: "", amount: "" }]);
  const [command, setCommand] = useState("");
  const [feeRate, setFeeRate] = useState(TXC_DEFAULT_FEE_RATE);
  const [busy, setBusy] = useState(false);
  const [scanningIdx, setScanningIdx] = useState<number | null>(null);
  const [pool, setPool] = useState<MatureUtxoBag | null>(null);

  useEffect(() => {
    esplora.feeRates().then((r) => {
      setFeeRate(clampFeeRate(Math.max(r.halfHourFee ?? TXC_DEFAULT_FEE_RATE, 2)));
    }).catch(() => {});
  }, []);

  const reloadPool = useCallback(async () => {
    try { setPool(await loadMaturePool(group)); } catch (e) { devError(e); }
  }, [group]);

  useEffect(() => { reloadPool(); }, [reloadPool]);

  const updateRecipient = (i: number, patch: Partial<RecipientRow>) => {
    setRecipients((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };
  const addRecipient = () => setRecipients((rs) => [...rs, { address: "", amount: "" }]);
  const removeRecipient = (i: number) => setRecipients((rs) => rs.filter((_, idx) => idx !== i));

  const setMaxFor = (i: number) => {
    if (!pool) return;
    // Per-input vbytes based on actual account type (matches buildAndSignPooled).
    const accountByAddr = new Map(group.addresses.map((a) => [a.address, a]));
    let inputVB = 0;
    for (const [addrKey, list] of pool.byAddress) {
      const acct = accountByAddr.get(addrKey);
      const per = acct?.type === "segwit" ? 68 : 148;
      inputVB += per * list.length;
    }
    const otherSats = recipients.reduce((s, r, idx) => {
      if (idx === i || !r.amount.trim()) return s;
      try { return s + txcToSats(r.amount); } catch { return s; }
    }, 0);
    const estVB = 11 + inputVB + 34 * (recipients.length + 1);
    // Add a small safety buffer so the on-chain fee can't exceed our estimate.
    const estFee = Math.max(Math.ceil(estVB * feeRate) + 50, 250);
    const max = Math.max(0, pool.totalMature - otherSats - estFee);
    updateRecipient(i, { amount: satsToTxc(max) });
  };

  const send = async () => {
    setBusy(true);
    try {
      let outputs: { address: string; amountSats: number }[];
      if (mode === "command") {
        outputs = parseSendCommand(command).map((o) => ({
          ...o,
          address: normalizeTxcAddress(o.address),
        }));
      } else {
        outputs = [];
        for (const r of recipients) {
          if (!r.address.trim() || !r.amount.trim()) throw new Error("Fill all recipient rows");
          const addr = normalizeTxcAddress(r.address);
          outputs.push({ address: addr, amountSats: txcToSats(r.amount) });
        }
      }
      if (outputs.length === 0) throw new Error("No recipients");

      for (const o of outputs) {
        const ok = await validateTxcAddress(o.address);
        if (!ok) throw new Error(`Invalid address: ${o.address}`);
        if (o.amountSats < TXC_DUST_SATS) {
          throw new Error(`Amount below dust for ${o.address} (${satsToTxc(TXC_DUST_SATS)} ISK)`);
        }
      }
      const totalOut = outputs.reduce((s, o) => s + o.amountSats, 0);

      const bag = await loadMaturePool(group);
      setPool(bag);
      if (bag.totalMature === 0) {
        if (bag.immatureSats > 0) {
          throw new Error(`No spendable UTXOs — ${satsToTxc(bag.immatureSats)} ISK locked in immature coinbase outputs (next matures in ~${bag.minMatureBlocks} block${bag.minMatureBlocks === 1 ? "" : "s"}).`);
        }
        throw new Error("No confirmed UTXOs across this HD wallet.");
      }

      const accountByAddr = new Map(group.addresses.map((a) => [a.address, a]));
      type Tagged = { account: AccountKey; utxo: Utxo };
      const all: Tagged[] = [];
      for (const [addrKey, list] of bag.byAddress) {
        const acct = accountByAddr.get(addrKey);
        if (!acct) continue;
        for (const u of list) all.push({ account: acct, utxo: u });
      }
      all.sort((a, b) => b.utxo.value - a.utxo.value);

      const selected: Tagged[] = [];
      let total = 0;
      let satisfied = false;
      const outCount = outputs.length + 1;
      for (const t of all) {
        selected.push(t);
        total += t.utxo.value;
        const inputVB = selected.reduce((s, x) => s + (x.account.type === "segwit" ? 68 : 148), 0);
        const estFee = Math.ceil((11 + inputVB + 34 * outCount) * feeRate);
        if (total >= totalOut + estFee) { satisfied = true; break; }
      }
      if (!satisfied) {
        const inputVB = selected.reduce((s, x) => s + (x.account.type === "segwit" ? 68 : 148), 0);
        const estFee = Math.ceil((11 + inputVB + 34 * outCount) * feeRate);
        const shortBy = totalOut + estFee - total;
        throw new Error(`Insufficient pooled funds after fees — short by ~${satsToTxc(shortBy)} ISK. Pool: ${satsToTxc(bag.totalMature)} ISK across ${all.length} UTXO(s).`);
      }

      const inputsByAcct = new Map<string, { account: AccountKey; utxos: { txid: string; vout: number; value: number }[] }>();
      for (const t of selected) {
        const key = t.account.address;
        const entry = inputsByAcct.get(key) ?? { account: t.account, utxos: [] };
        entry.utxos.push({ txid: t.utxo.txid, vout: t.utxo.vout, value: t.utxo.value });
        inputsByAcct.set(key, entry);
      }
      const inputs = Array.from(inputsByAcct.values());

      const { hex, feeSats } = await buildAndSignPooled({
        inputs,
        outputs,
        changeAddress: receiveAddress,
        feeRate,
      });

      const addrCount = inputs.length;
      const utxoCount = selected.length;
      const recipientLines = outputs
        .map((o) => {
          const lbl = ownLabelByAddress.get(o.address);
          return `  ${satsToTxc(o.amountSats)} ISK → ${o.address}${lbl ? ` (${lbl})` : ""}`;
        })
        .join("\n");
      if (!confirm(
        `Send ${satsToTxc(totalOut)} ISK to ${outputs.length} recipient${outputs.length > 1 ? "s" : ""}:\n` +
        `${recipientLines}\n\n` +
        `Spending ${utxoCount} UTXO${utxoCount > 1 ? "s" : ""} from ${addrCount} address${addrCount > 1 ? "es" : ""}.\n` +
        `Network fee: ${satsToTxc(feeSats)} ISK (${feeRate} sat/vB)\n` +
        `Change → ${receiveAddress}\n\nProceed?`,
      )) {
        return;
      }
      if (
        isUnusuallyHighFee(feeSats, totalOut) &&
        !confirm(`Unusually high fee: ${satsToTxc(feeSats)} ISK to send ${satsToTxc(totalOut)} ISK.\n\nSend anyway?`)
      ) {
        return;
      }
      const txid = await esplora.broadcast(hex);
      toast.success("Broadcasted", {
        description: txid,
        action: { label: "View", onClick: () => window.open(TXC_EXPLORER_TX(txid), "_blank") },
      });
      setRecipients([{ address: "", amount: "" }]);
      setCommand("");
      onSent();
      reloadPool();
    } catch (e) {
      devError(e);
      toast.error(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Spendable pool</span>
          <span className="font-medium">
            {pool ? `${satsToTxc(pool.totalMature)} ISK` : `${satsToTxc(pooledBalance)} ISK`}
            {pool && pool.byAddress.size > 0 && (
              <span className="ml-1 text-muted-foreground">
                · {Array.from(pool.byAddress.values()).reduce((s, l) => s + l.length, 0)} UTXO across {pool.byAddress.size} addr
              </span>
            )}
          </span>
        </div>

        {pool && pool.immatureCount > 0 && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
            {satsToTxc(pool.immatureSats)} ISK locked in {pool.immatureCount} immature coinbase output{pool.immatureCount > 1 ? "s" : ""} (next matures in ~{pool.minMatureBlocks} block{pool.minMatureBlocks === 1 ? "" : "s"}).
          </div>
        )}

        <div className="flex rounded-md bg-muted p-1 text-xs">
          <button
            type="button"
            className={`flex-1 rounded px-3 py-1 ${mode === "wizard" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setMode("wizard")}
          >
            Wizard
          </button>
          <button
            type="button"
            className={`flex-1 rounded px-3 py-1 ${mode === "command" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setMode("command")}
          >
            Command
          </button>
        </div>

        {mode === "wizard" && (
          <div className="space-y-4">
            {recipients.map((r, i) => {
              const matchedLabel = r.address.trim() ? ownLabelByAddress.get(r.address.trim()) : undefined;
              return (
                <div key={i} className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Recipient {recipients.length > 1 ? i + 1 : ""}</Label>
                    <div className="flex items-center gap-2">
                      {matchedLabel && <Badge variant="secondary" className="text-[10px]">{matchedLabel}</Badge>}
                      {recipients.length > 1 && (
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => removeRecipient(i)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={r.address}
                      onChange={(e) => updateRecipient(i, { address: e.target.value })}
                      placeholder="K… or isk1q…"
                      className="font-mono text-xs sm:text-sm"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setScanningIdx(scanningIdx === i ? null : i)}
                    >
                      <ScanLine className="h-4 w-4" />
                    </Button>
                  </div>
                  {scanningIdx === i && (
                    <div className="overflow-hidden rounded-md border border-border">
                      <Scanner
                        onScan={(results) => {
                          const text = results[0]?.rawValue;
                          if (!text) return;
                          const scanned = addressFromScan(text);
                          if (scanned) updateRecipient(i, { address: scanned });
                          else toast.error("That QR code is not an ISK address");
                          setScanningIdx(null);
                        }}
                        onError={() => setScanningIdx(null)}
                        constraints={{ facingMode: "environment" }}
                      />
                    </div>
                  )}
                  <div className="flex gap-2">
                    <Input
                      value={r.amount}
                      onChange={(e) => updateRecipient(i, { amount: e.target.value })}
                      placeholder="0.0"
                      inputMode="decimal"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setMaxFor(i)}
                      disabled={!pool || pool.totalMature === 0}
                    >
                      Max
                    </Button>
                  </div>
                </div>
              );
            })}
            <Button type="button" variant="outline" size="sm" onClick={addRecipient} className="w-full">
              <Plus className="mr-1 h-4 w-4" /> Add recipient
            </Button>
          </div>
        )}

        {mode === "command" && (
          <div className="space-y-2">
            <Label htmlFor="hd-cmd" className="text-xs">Paste command</Label>
            <Textarea
              id="hd-cmd"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={`Examples:\n  send K... 1.5\n  K... 1.5 K... 0.25\n  { "K...": 1.5, "isk1q...": 0.25 }`}
              rows={6}
              className="font-mono text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Pairs, multi-line, or JSON. Optional leading <code>send</code> / <code>sendmany</code>.
            </p>
          </div>
        )}

        <div>
          <Label htmlFor="hd-fee" className="text-xs">Fee rate (sat/vB)</Label>
          <Input
            id="hd-fee"
            type="number"
            min={1}
            max={TXC_MAX_FEE_RATE}
            step={1}
            value={feeRate}
            onChange={(e) => setFeeRate(clampFeeRate(Number(e.target.value)))}
          />
        </div>

        <Button className="w-full" onClick={send} disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Send className="mr-2 h-4 w-4" /> Send from HD wallet
        </Button>
        <p className="text-center text-[11px] text-muted-foreground">
          Picks UTXOs largest-first across every address in this wallet. Change goes to your current receive address.
        </p>
      </CardContent>
    </Card>
  );
}
