import { useEffect, useState, useCallback } from "react";
import QRCode from "qrcode";
import { Scanner } from "@yudiel/react-qr-scanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { Copy, Eye, EyeOff, Loader2, LogOut, Plus, QrCode, RefreshCw, Send, ScanLine, ExternalLink, Trash2, FileSignature, Terminal, KeyRound, ChevronDown } from "lucide-react";
import {
  encryptJson,
  decryptJson,
} from "@/lib/txc/crypto";
import {
  hasVault,
  loadVault,
  saveVault,
  wipeVault,
  type VaultPayload,
} from "@/lib/txc/storage";
import {
  generateMnemonic,
  validateMnemonic,
  deriveAccount,
  importWif,
  validateTxcAddress,
  buildAndSign,
  signMessage,
  verifyMessage,
  type AccountKey,
} from "@/lib/txc/wallet";
import { esplora, addressBalanceSats, type Tx, type Utxo } from "@/lib/txc/esplora";
import { satsToTxc, txcToSats, formatTxc } from "@/lib/txc/units";
import {
  TXC_DEFAULT_FEE_RATE,
  TXC_DUST_SATS,
  TXC_EXPLORER_ADDR,
  TXC_EXPLORER_TX,
} from "@/lib/txc/network";
import { copySensitive } from "@/lib/txc/clipboard";
import { recordFailure, recordSuccess, remainingLockMs } from "@/lib/txc/throttle";


type Stage = "boot" | "unlock" | "create" | "import" | "wallet";

// In-memory derived wallet state — never contains mnemonic or passphrase.
interface WalletSession {
  accounts: AccountKey[];
  hasMnemonic: boolean;
  derivedCount: number;
}

async function deriveAllAccounts(vault: VaultPayload): Promise<AccountKey[]> {
  const list: AccountKey[] = [];
  if (vault.mnemonic) {
    for (let i = 0; i < Math.max(1, vault.derivedCount); i++) {
      list.push(await deriveAccount(vault.mnemonic, i));
    }
  }
  for (const s of vault.extraSeeds ?? []) {
    for (let i = 0; i < Math.max(1, s.derivedCount); i++) {
      const acct = await deriveAccount(s.mnemonic, i);
      list.push({ ...acct, label: s.label ? `${s.label} #${i + 1}` : acct.label });
    }
  }
  for (const imp of vault.imported ?? []) {
    try {
      list.push(await importWif(imp.wif, imp.label));
    } catch (e) {
      console.error(`Failed to import ${imp.label}:`, e);
    }
  }
  return list;
}


export function Wallet() {
  const [stage, setStage] = useState<Stage>("boot");
  const [session, setSession] = useState<WalletSession | null>(null);

  useEffect(() => {
    setStage(hasVault() ? "unlock" : "create");
  }, []);

  const onUnlocked = async (v: VaultPayload) => {
    const accounts = await deriveAllAccounts(v);
    // Wipe v.mnemonic from our reference ASAP — it's not retained anywhere.
    setSession({
      accounts,
      hasMnemonic: Boolean(v.mnemonic),
      derivedCount: v.derivedCount ?? 1,
    });
    setStage("wallet");
  };

  const lock = () => {
    setSession(null);
    setStage("unlock");
  };

  // Re-prompt for passphrase, derive next account, persist, return updated session.
  const addDerivedAccount = async (passphrase: string): Promise<void> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    if (!v.mnemonic) throw new Error("No seed in this wallet");
    const nextIdx = (v.derivedCount ?? 1);
    const newAcct = await deriveAccount(v.mnemonic, nextIdx);
    const updated: VaultPayload = { ...v, derivedCount: nextIdx + 1 };
    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((s) =>
      s ? { ...s, accounts: [...s.accounts, newAcct], derivedCount: nextIdx + 1 } : s,
    );
  };

  // Import another seed phrase OR WIF private key into the existing vault.
  const importMore = async (passphrase: string, value: string, label?: string): Promise<void> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    const text = value.trim();
    if (!text) throw new Error("Empty value");

    const updated: VaultPayload = { ...v };
    const newAccounts: AccountKey[] = [];

    if (text.split(/\s+/).length >= 12) {
      const ok = await validateMnemonic(text);
      if (!ok) throw new Error("Invalid BIP39 mnemonic");
      const existing = updated.extraSeeds ?? [];
      const entry = { mnemonic: text, label: label?.trim() || `Seed ${existing.length + 2}`, derivedCount: 1 };
      updated.extraSeeds = [...existing, entry];
      const acct = await deriveAccount(text, 0);
      newAccounts.push({ ...acct, label: `${entry.label} #1` });
    } else {
      const acct = await importWif(text, label?.trim() || undefined);
      updated.imported = [...(updated.imported ?? []), { wif: text, label: acct.label }];
      newAccounts.push(acct);
    }

    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((s) =>
      s ? { ...s, accounts: [...s.accounts, ...newAccounts], hasMnemonic: s.hasMnemonic || Boolean(updated.mnemonic) } : s,
    );
  };



  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toaster richColors position="top-center" />
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary font-bold text-primary-foreground">
              T
            </div>
            <div>
              <h1 className="text-base font-semibold leading-tight">TEXITcoin Wallet</h1>
              <p className="text-xs text-muted-foreground leading-tight">
                Non-custodial · Browser-only
              </p>
            </div>
          </div>
          {stage === "wallet" && (
            <Button variant="ghost" size="sm" onClick={lock}>
              <LogOut className="mr-2 h-4 w-4" /> Lock
            </Button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        {stage === "boot" && (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading wallet…
          </div>
        )}
        {stage === "unlock" && (
          <UnlockScreen
            onUnlocked={onUnlocked}
            onCreate={() => setStage("create")}
          />
        )}
        {(stage === "create" || stage === "import") && (
          <CreateOrImportScreen
            mode={stage}
            switchMode={(m) => setStage(m)}
            onCreated={onUnlocked}
          />
        )}
        {stage === "wallet" && session && (
          <WalletScreen
            session={session}
            onAddDerived={addDerivedAccount}
            onImportMore={importMore}
          />

        )}
      </main>

      <footer className="mx-auto max-w-5xl px-4 py-6 text-xs text-muted-foreground">
        Beta software — always back up your seed phrase. Keys never leave this browser.
      </footer>
    </div>
  );
}


/* ───────────────────────── Unlock ───────────────────────── */

function UnlockScreen({
  onUnlocked,
  onCreate,
}: {
  onUnlocked: (v: VaultPayload) => void;
  onCreate: () => void;
}) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [lockMs, setLockMs] = useState(() => remainingLockMs());

  useEffect(() => {
    if (lockMs <= 0) return;
    const i = setInterval(() => setLockMs(remainingLockMs()), 250);
    return () => clearInterval(i);
  }, [lockMs]);

  const unlock = async () => {
    if (remainingLockMs() > 0) {
      toast.error(`Too many attempts — wait ${Math.ceil(remainingLockMs() / 1000)}s`);
      return;
    }
    const blob = loadVault();
    if (!blob) {
      toast.error("No wallet found");
      return;
    }
    setBusy(true);
    try {
      const payload = await decryptJson<VaultPayload>(blob, pass);
      recordSuccess();
      onUnlocked(payload);
      // Scrub local references.
      setPass("");
      (payload as { mnemonic?: string }).mnemonic = undefined;
    } catch {
      const { lockedUntil } = recordFailure();
      setLockMs(Math.max(0, lockedUntil - Date.now()));
      toast.error("Wrong passphrase");
    } finally {
      setBusy(false);
    }
  };


  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <CardTitle>Unlock wallet</CardTitle>
        <CardDescription>Enter the passphrase you used to encrypt this wallet.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label htmlFor="pass">Passphrase</Label>
          <Input
            id="pass"
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && unlock()}
            autoFocus
          />
        </div>
        <Button className="w-full" disabled={busy || !pass || lockMs > 0} onClick={unlock}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {lockMs > 0 ? `Locked — ${Math.ceil(lockMs / 1000)}s` : "Unlock"}
        </Button>
        <div className="flex items-center justify-between pt-2 text-sm">
          <button className="text-muted-foreground hover:text-foreground" onClick={onCreate}>
            Create or import a different wallet
          </button>
          <button
            className="text-destructive hover:underline"
            onClick={() => {
              if (confirm("This will erase the encrypted wallet from this browser. Continue?")) {
                wipeVault();
                onCreate();
              }
            }}
          >
            Wipe
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Create / Import ───────────────────────── */

function CreateOrImportScreen({
  mode,
  switchMode,
  onCreated,
}: {
  mode: "create" | "import";
  switchMode: (m: "create" | "import") => void;
  onCreated: (v: VaultPayload) => void;
}) {
  const [mnemonic, setMnemonic] = useState("");
  const [importValue, setImportValue] = useState("");
  const [pass1, setPass1] = useState("");
  const [pass2, setPass2] = useState("");
  const [showSeed, setShowSeed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (mode === "create" && !mnemonic) {
      generateMnemonic(128).then(setMnemonic).catch(() => {
        toast.error("Could not generate mnemonic");
      });
    }
  }, [mode, mnemonic]);

  const save = async () => {
    if (pass1.length < 12) return toast.error("Passphrase must be at least 12 characters");
    if (pass1 !== pass2) return toast.error("Passphrases don't match");

    setBusy(true);
    try {
      const payload: VaultPayload = {
        derivedCount: 1,
        createdAt: Date.now(),
      };

      if (mode === "create") {
        if (!acknowledged) {
          toast.error("Confirm you've backed up the seed first");
          setBusy(false);
          return;
        }
        payload.mnemonic = mnemonic.trim();
      } else {
        const v = importValue.trim();
        if (!v) return toast.error("Paste a seed phrase or WIF");
        if (v.split(/\s+/).length >= 12) {
          const ok = await validateMnemonic(v);
          if (!ok) {
            toast.error("Invalid BIP39 mnemonic");
            setBusy(false);
            return;
          }
          payload.mnemonic = v;
        } else {
          try {
            const acct = await importWif(v);
            payload.imported = [{ wif: v, label: acct.label }];
          } catch {
            toast.error("Invalid WIF private key");
            setBusy(false);
            return;
          }
        }
      }

      const blob = await encryptJson(payload, pass1);
      saveVault(blob);
      onCreated(payload);
      // Scrub sensitive locals from this component.
      setMnemonic("");
      setImportValue("");
      setPass1("");
      setPass2("");
    } catch (e) {
      console.error(e);
      toast.error("Failed to create wallet");
    } finally {
      setBusy(false);
    }
  };


  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader>
        <CardTitle>Set up your wallet</CardTitle>
        <CardDescription>
          {mode === "create"
            ? "A new 12-word seed has been generated. Write it down — anyone with the seed can spend your TXC."
            : "Restore from a 12/24-word BIP39 seed phrase, or import a single WIF private key."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Tabs value={mode} onValueChange={(v) => switchMode(v as "create" | "import")}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="create">New seed</TabsTrigger>
            <TabsTrigger value="import">Import</TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="space-y-4 pt-4">
            <div>
              <Label>Recovery phrase</Label>
              <div className="relative">
                <div className="rounded-md border border-border bg-muted/40 p-4 font-mono text-sm tracking-wide">
                  {showSeed ? mnemonic || "…" : "•••• •••• •••• •••• •••• •••• •••• •••• •••• •••• •••• ••••"}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute right-1 top-1"
                  onClick={() => setShowSeed((s) => !s)}
                >
                  {showSeed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    await copySensitive(mnemonic, 30_000);
                    toast.success("Seed copied — clipboard clears in 30s");
                  }}
                  disabled={!mnemonic}
                >
                  <Copy className="mr-1 h-3 w-3" /> Copy
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => generateMnemonic(128).then(setMnemonic)}
                  disabled={!mnemonic}
                >
                  <RefreshCw className="mr-1 h-3 w-3" /> Regenerate
                </Button>
              </div>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-1"
              />
              <span>I've written down my recovery phrase in a safe place.</span>
            </label>
          </TabsContent>

          <TabsContent value="import" className="space-y-4 pt-4">
            <div>
              <Label htmlFor="import">Seed phrase or WIF private key</Label>
              <Textarea
                id="import"
                rows={4}
                placeholder="word1 word2 word3 … (12/24 words)  —  or  —  V…  (WIF)"
                value={importValue}
                onChange={(e) => setImportValue(e.target.value)}
                className="font-mono text-sm"
              />
            </div>
          </TabsContent>
        </Tabs>

        <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
          <div>
            <Label htmlFor="p1">Passphrase (min 12 chars)</Label>
            <Input id="p1" type="password" value={pass1} onChange={(e) => setPass1(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="p2">Confirm passphrase</Label>
            <Input id="p2" type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
          </div>
        </div>

        <Button className="w-full" onClick={save} disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {mode === "create" ? "Create wallet" : "Import wallet"}
        </Button>
      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Main wallet ───────────────────────── */

function WalletScreen({
  session,
  onAddDerived,
  onImportMore,
}: {
  session: WalletSession;
  onAddDerived: (passphrase: string) => Promise<void>;
  onImportMore: (passphrase: string, value: string, label?: string) => Promise<void>;
}) {
  const { accounts, hasMnemonic } = session;
  const [activeIdx, setActiveIdx] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addPass, setAddPass] = useState("");
  const [addBusy, setAddBusy] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [impPass, setImpPass] = useState("");
  const [impValue, setImpValue] = useState("");
  const [impLabel, setImpLabel] = useState("");
  const [impBusy, setImpBusy] = useState(false);

  const [mobileListOpen, setMobileListOpen] = useState(false);

  useEffect(() => {
    setActiveIdx((idx) => Math.min(idx, Math.max(0, accounts.length - 1)));
  }, [accounts.length]);

  const handleAdd = async () => {
    setAddBusy(true);
    try {
      await onAddDerived(addPass);
      toast.success("Account added");
      setAddOpen(false);
      setAddPass("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to add account");
    } finally {
      setAddBusy(false);
    }
  };

  const handleImport = async () => {
    setImpBusy(true);
    try {
      await onImportMore(impPass, impValue, impLabel || undefined);
      toast.success("Imported");
      setImportOpen(false);
      setImpPass(""); setImpValue(""); setImpLabel("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImpBusy(false);
    }
  };

  if (accounts.length === 0) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Deriving keys…
      </div>
    );
  }

  const active = accounts[activeIdx];

  const accountList = (
    <div className="space-y-1">
      {accounts.map((a, i) => (
        <button
          key={a.address + i}
          onClick={() => { setActiveIdx(i); setMobileListOpen(false); }}
          className={`w-full rounded-md border px-3 py-2 text-left transition ${
            i === activeIdx
              ? "border-primary bg-primary/5"
              : "border-border hover:border-foreground/30"
          }`}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium truncate">{a.label}</span>
            {a.index === -1 && <Badge variant="secondary" className="ml-2 shrink-0">WIF</Badge>}
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
            {a.address}
          </div>
        </button>
      ))}
    </div>
  );

  const sidebarControls = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Accounts ({accounts.length})</h2>
        <div className="flex items-center gap-1">
          {hasMnemonic && (
            <Button size="sm" variant="ghost" title="Derive next account from seed" onClick={() => { setAddOpen((o) => !o); setImportOpen(false); }}>
              <Plus className="h-4 w-4" />
            </Button>
          )}
          <Button size="sm" variant="ghost" title="Import another seed or WIF" onClick={() => { setImportOpen((o) => !o); setAddOpen(false); }}>
            <KeyRound className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {addOpen && (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <Label htmlFor="addpass" className="text-xs">Re-enter passphrase to derive next account</Label>
          <Input
            id="addpass"
            type="password"
            value={addPass}
            onChange={(e) => setAddPass(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addPass && handleAdd()}
            autoFocus
          />
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" disabled={addBusy || !addPass} onClick={handleAdd}>
              {addBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Derive
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setAddOpen(false); setAddPass(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      {importOpen && (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <Label className="text-xs">Import another seed phrase or WIF</Label>
          <Textarea
            rows={3}
            placeholder="12/24 words OR a single WIF key"
            value={impValue}
            onChange={(e) => setImpValue(e.target.value)}
            className="font-mono text-xs"
          />
          <Input
            placeholder="Label (optional)"
            value={impLabel}
            onChange={(e) => setImpLabel(e.target.value)}
          />
          <Input
            type="password"
            placeholder="Vault passphrase"
            value={impPass}
            onChange={(e) => setImpPass(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" disabled={impBusy || !impPass || !impValue} onClick={handleImport}>
              {impBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Import
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setImportOpen(false); setImpPass(""); setImpValue(""); setImpLabel(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      {accountList}
    </div>
  );

  return (
    <div className="grid gap-6 md:grid-cols-[260px_1fr]">
      {/* Mobile: collapsible account switcher */}
      <div className="md:hidden">
        <button
          className="flex w-full items-center justify-between rounded-md border border-border bg-card px-3 py-3"
          onClick={() => setMobileListOpen((o) => !o)}
        >
          <div className="min-w-0 text-left">
            <div className="text-xs text-muted-foreground">Active account</div>
            <div className="truncate text-sm font-medium">{active.label}</div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">{active.address}</div>
          </div>
          <ChevronDown className={`h-4 w-4 shrink-0 transition ${mobileListOpen ? "rotate-180" : ""}`} />
        </button>
        {mobileListOpen && (
          <div className="mt-2 rounded-md border border-border bg-card p-3">
            {sidebarControls}
          </div>
        )}
      </div>
      {/* Desktop sidebar */}
      <aside className="hidden md:block">{sidebarControls}</aside>

      <section className="min-w-0">
        <AccountPanel key={active.address} account={active} />
      </section>
    </div>
  );
}



/* ───────────────────────── Account panel ───────────────────────── */

function AccountPanel({ account }: { account: AccountKey }) {
  const [balance, setBalance] = useState<{ confirmed: number; unconfirmed: number; total: number } | null>(null);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [info, history] = await Promise.all([
        esplora.addressInfo(account.address),
        esplora.addressTxs(account.address),
      ]);
      setBalance(addressBalanceSats(info));
      setTxs(history);
    } catch (e) {
      console.error(e);
      toast.error("Failed to load chain data");
    } finally {
      setLoading(false);
    }
  }, [account.address]);

  useEffect(() => {
    refresh();
    const i = setInterval(refresh, 15_000);
    return () => clearInterval(i);
  }, [refresh]);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardDescription>Balance</CardDescription>
            <Button size="sm" variant="ghost" onClick={refresh} disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
          <CardTitle className="text-4xl font-semibold tracking-tight">
            {balance ? satsToTxc(balance.total) : "—"}{" "}
            <span className="text-base font-normal text-muted-foreground">TXC</span>
          </CardTitle>
          {balance && balance.unconfirmed !== 0 && (
            <p className="text-xs text-muted-foreground">
              {satsToTxc(balance.confirmed)} confirmed · {satsToTxc(balance.unconfirmed)} pending
            </p>
          )}
        </CardHeader>
      </Card>

      <Tabs defaultValue="receive">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="receive"><QrCode className="mr-1 h-4 w-4" /> Receive</TabsTrigger>
          <TabsTrigger value="send"><Send className="mr-1 h-4 w-4" /> Send</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="receive" className="pt-4">
          <ReceivePanel address={account.address} />
        </TabsContent>
        <TabsContent value="send" className="pt-4">
          <SendPanel
            account={account}
            balance={balance?.confirmed ?? 0}
            onSent={refresh}
          />
        </TabsContent>
        <TabsContent value="history" className="pt-4">
          <HistoryList address={account.address} txs={txs} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ReceivePanel({ address }: { address: string }) {
  const [qr, setQr] = useState("");
  useEffect(() => {
    QRCode.toDataURL(address, { width: 256, margin: 1 }).then(setQr);
  }, [address]);

  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-4 pt-6">
        {qr ? (
          <img src={qr} alt="address QR" className="rounded-md border border-border" width={256} height={256} />
        ) : (
          <div className="h-[256px] w-[256px] animate-pulse rounded-md bg-muted" />
        )}
        <div className="w-full break-all rounded-md bg-muted/40 p-3 text-center font-mono text-sm">
          {address}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await copySensitive(address, 60_000);
              toast.success("Address copied");
            }}
          >
            <Copy className="mr-1 h-4 w-4" /> Copy
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href={TXC_EXPLORER_ADDR(address)} target="_blank" rel="noreferrer">
              <ExternalLink className="mr-1 h-4 w-4" /> Mempool
            </a>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SendPanel({
  account,
  balance,
  onSent,
}: {
  account: AccountKey;
  balance: number;
  onSent: () => void;
}) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [feeRate, setFeeRate] = useState(TXC_DEFAULT_FEE_RATE);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [confirmedUtxos, setConfirmedUtxos] = useState<Utxo[]>([]);

  useEffect(() => {
    esplora.feeRates().then((r) => {
      const f = Math.max(r.halfHourFee ?? TXC_DEFAULT_FEE_RATE, 2);
      setFeeRate(f);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    esplora
      .addressUtxos(account.address)
      .then((utxos) => {
        if (cancelled) return;
        setConfirmedUtxos(utxos.filter((u) => u.status.confirmed));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account.address]);

  const send = async () => {
    setBusy(true);
    try {
      const okAddr = await validateTxcAddress(to);
      if (!okAddr) {
        toast.error("Invalid TEXITcoin address");
        return;
      }
      let amountSats: number;
      try {
        amountSats = txcToSats(amount);
      } catch {
        toast.error("Invalid amount");
        return;
      }
      if (amountSats < TXC_DUST_SATS) {
        toast.error(`Amount below dust threshold (${satsToTxc(TXC_DUST_SATS)} TXC)`);
        return;
      }
      if (amountSats > balance) {
        toast.error("Amount exceeds confirmed balance");
        return;
      }
      const utxos = await esplora.addressUtxos(account.address);
      const confirmed = utxos.filter((u) => u.status.confirmed);
      if (confirmed.length === 0) {
        toast.error("No confirmed UTXOs available");
        return;
      }
      // largest-first coin selection
      confirmed.sort((a, b) => b.value - a.value);
      const selected: typeof confirmed = [];
      let total = 0;
      const target = amountSats;
      let satisfied = false;
      for (const u of confirmed) {
        selected.push(u);
        total += u.value;
        const estFee = (10 + 148 * selected.length + 68) * feeRate;
        if (total >= target + estFee) {
          satisfied = true;
          break;
        }
      }
      if (!satisfied) {
        const estFee = (10 + 148 * selected.length + 68) * feeRate;
        const shortBy = target + estFee - total;
        toast.error(
          `Insufficient funds after fees — short by ~${satsToTxc(shortBy)} TXC. Try a lower amount or fee rate.`,
        );
        return;
      }
      const { hex, feeSats } = await buildAndSign({
        account,
        utxos: selected,
        toAddress: to.trim(),
        amountSats,
        feeRate,
      });
      if (
        !confirm(
          `Send ${satsToTxc(amountSats)} TXC to\n${to.trim()}\n\nNetwork fee: ${satsToTxc(
            feeSats,
          )} TXC (${feeRate} sat/vB)\n\nProceed?`,
        )
      ) {
        return;
      }
      const txid = await esplora.broadcast(hex);
      toast.success("Broadcasted", {
        description: txid,
        action: {
          label: "View",
          onClick: () => window.open(TXC_EXPLORER_TX(txid), "_blank"),
        },
      });
      setTo("");
      setAmount("");
      onSent();
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(false);
    }
  };


  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div>
          <Label htmlFor="to">Recipient address</Label>
          <div className="flex gap-2">
            <Input
              id="to"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="T…"
              className="font-mono"
            />
            <Button variant="outline" size="icon" onClick={() => setScanning((s) => !s)}>
              <ScanLine className="h-4 w-4" />
            </Button>
          </div>
          {scanning && (
            <div className="mt-2 overflow-hidden rounded-md border border-border">
              <Scanner
                onScan={(results) => {
                  const text = results[0]?.rawValue;
                  if (text) {
                    setTo(text.replace(/^texitcoin:/i, "").split("?")[0]);
                    setScanning(false);
                  }
                }}
                onError={() => setScanning(false)}
                constraints={{ facingMode: "environment" }}
              />
            </div>
          )}
        </div>
        <div>
          <Label htmlFor="amt">Amount (TXC)</Label>
          <div className="flex gap-2">
            <Input
              id="amt"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.0"
              inputMode="decimal"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                // Spend ALL confirmed UTXOs, so fee covers all inputs + 1 output.
                const numInputs = Math.max(1, confirmedUtxos.length);
                const estFee = (10 + 148 * numInputs + 34) * feeRate;
                const max = Math.max(0, balance - estFee);
                setAmount(satsToTxc(max));
              }}
              disabled={confirmedUtxos.length === 0}
            >
              Max
            </Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Available: {satsToTxc(balance)} TXC
          </p>
        </div>
        <div>
          <Label htmlFor="fee">Fee rate (sat/vB)</Label>
          <Input
            id="fee"
            type="number"
            min={1}
            value={feeRate}
            onChange={(e) => setFeeRate(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>
        <Button className="w-full" onClick={send} disabled={busy || !to || !amount}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Send className="mr-2 h-4 w-4" /> Send
        </Button>
      </CardContent>
    </Card>
  );
}

function HistoryList({ address, txs }: { address: string; txs: Tx[] | null }) {
  if (!txs) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading history…
      </div>
    );
  }
  if (txs.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-border py-10 text-center text-sm text-muted-foreground">
        No transactions yet.
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {txs.map((tx) => {
        const inFromMe = tx.vin.reduce(
          (s, v) => s + (v.prevout?.scriptpubkey_address === address ? v.prevout.value : 0),
          0,
        );
        const outToMe = tx.vout.reduce(
          (s, v) => s + (v.scriptpubkey_address === address ? v.value : 0),
          0,
        );
        const delta = outToMe - inFromMe;
        const incoming = delta >= 0;
        return (
          <a
            key={tx.txid}
            href={TXC_EXPLORER_TX(tx.txid)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between rounded-md border border-border bg-card px-4 py-3 transition hover:border-foreground/30"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm">
                <Badge variant={incoming ? "default" : "secondary"}>
                  {incoming ? "Received" : "Sent"}
                </Badge>
                {!tx.status.confirmed && <Badge variant="outline">Pending</Badge>}
              </div>
              <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {tx.txid}
              </div>
            </div>
            <div className={`text-right text-sm font-medium ${incoming ? "text-foreground" : ""}`}>
              {incoming ? "+" : ""}
              {formatTxc(delta)}
            </div>
          </a>
        );
      })}
    </div>
  );
}
