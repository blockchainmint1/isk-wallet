// Phase-2 UI: migration card shown on the entry screens when we detect a
// previous TXC wallet's data left behind in this origin's localStorage.
//
// New flow (no existing vault):
//   1. Enter OLD password           → decrypt legacy WIFs.
//   2. Set new vault passphrase     → we create a vault that contains BOTH
//                                     the imported legacy WIFs AND a brand-new
//                                     HD mnemonic (SegWit). The encrypted vault
//                                     is force-downloaded immediately.
//   3. Show the new recovery phrase → user must confirm they wrote it down,
//                                     and download a plaintext copy.
//   4. Sweep all funds from the imported legacy accounts into the FIRST
//      address of the new mnemonic, then broadcast.
//   5. Mark migration done, reload into the unlock screen.
//
// If a vault already exists we keep the old behaviour: add the WIFs to it
// (the user can sweep manually from the wallet UI).

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { KeyRound, Loader2, ShieldAlert, Trash2, Download, ArrowRightLeft, ExternalLink, Copy } from "lucide-react";
import {
  hasLegacyWalletData,
  decryptLegacyFromLocalStorage,
  wipeLegacyWalletData,
  type LegacyImportItem,
} from "@/lib/txc/legacy-import";
import {
  isMigrationDone,
  markMigrationDone,
} from "@/lib/txc/legacy-detect";
import { encryptJson, type EncryptedBlob } from "@/lib/txc/crypto";
import { hasVault, saveVault, type VaultPayload } from "@/lib/txc/storage";
import { importWif, generateMnemonic, deriveAccount, buildAndSignSweep, type AccountKey } from "@/lib/txc/wallet";
import { esplora } from "@/lib/txc/esplora";
import { TXC_DEFAULT_FEE_RATE, TXC_EXPLORER_TX } from "@/lib/txc/network";
import { satsToTxc, formatTxc } from "@/lib/txc/units";
import { copySensitive } from "@/lib/txc/clipboard";

interface Props {
  /**
   * Add already-decrypted legacy items into an existing vault using its
   * current passphrase. Returns the count actually added (dups skipped).
   * Required when a vault already exists on this device.
   */
  onAddToVault?: (
    passphrase: string,
    items: { wif: string; label?: string; type?: "legacy" | "segwit" }[],
  ) => Promise<number>;
  /** Called after successful migration so the parent can unlock/refresh. */
  onMigrated?: () => void;
}

type Step = "password" | "newpass" | "showseed" | "sweep" | "done";

function downloadBlob(filename: string, contents: string, mime = "text/plain") {
  const file = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadEncryptedVault(blob: EncryptedBlob) {
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadBlob(
    `txc-wallet-migration-backup-${ts}.json`,
    JSON.stringify(blob, null, 2),
    "application/json",
  );
}

export function LegacyMigrationCard({ onAddToVault, onMigrated }: Props) {
  const [present, setPresent] = useState(false);
  const [done, setDone] = useState(false);
  const [vaultExists, setVaultExists] = useState(false);

  const [step, setStep] = useState<Step>("password");
  const [oldPass, setOldPass] = useState("");
  const [newPass1, setNewPass1] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [decrypted, setDecrypted] = useState<LegacyImportItem[] | null>(null);

  // Set in step "newpass" once the vault is created.
  const [newMnemonic, setNewMnemonic] = useState<string | null>(null);
  const [newAddress, setNewAddress] = useState<string | null>(null);
  const [seedSavedAck, setSeedSavedAck] = useState(false);

  // Sweep result.
  const [sweepInfo, setSweepInfo] = useState<{
    txid?: string;
    amountSats?: number;
    feeSats?: number;
    nothingToSweep?: boolean;
    error?: string;
  } | null>(null);

  useEffect(() => {
    setPresent(hasLegacyWalletData());
    setDone(isMigrationDone());
    setVaultExists(hasVault());
  }, []);

  if (!present || done) return null;

  /* ───────── step: password ───────── */
  const decrypt = async () => {
    if (!oldPass) return toast.error("Enter the old wallet password");
    setBusy(true);
    try {
      const items = await decryptLegacyFromLocalStorage(oldPass);
      if (items.length === 0) throw new Error("No keys recovered");
      setDecrypted(items);
      setStep("newpass");
      toast.success(`Recovered ${items.length} account${items.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Decryption failed");
    } finally {
      setBusy(false);
    }
  };

  /* ───────── step: newpass ─────────
     Builds the new vault (imports + fresh mnemonic), force-downloads its
     encrypted backup, then either advances to seed-display (new vault path)
     or finalises (existing vault path).
  */
  const createVault = async () => {
    if (!decrypted) return;
    setBusy(true);
    try {
      if (vaultExists) {
        if (!onAddToVault) throw new Error("Cannot add to vault here");
        if (!newPass1) return toast.error("Enter your current vault passphrase");
        const added = await onAddToVault(
          newPass1,
          decrypted.map((d) => ({ wif: d.wif, label: d.label, type: d.type })),
        );
        toast.success(`Added ${added} account${added === 1 ? "" : "s"} to your vault`);
        markMigrationDone();
        setDone(true);
        onMigrated?.();
        if (typeof window !== "undefined") {
          setTimeout(() => window.location.reload(), 600);
        }
        return;
      }

      if (newPass1.length < 12) return toast.error("New passphrase must be at least 12 characters");
      if (newPass1 !== newPass2) return toast.error("Passphrases don't match");

      // Validate WIFs.
      const importedList: NonNullable<VaultPayload["imported"]> = [];
      for (const d of decrypted) {
        try {
          const acct = await importWif(d.wif, d.label, d.type);
          importedList.push({ wif: d.wif, label: acct.label, type: d.type });
        } catch {
          /* skip bad keys */
        }
      }
      if (importedList.length === 0) throw new Error("No valid keys to import");

      // Generate a fresh HD seed and derive its first SegWit address — this
      // becomes the sweep destination and the user's "new" wallet.
      const mnemonic = await generateMnemonic(128);
      const first = await deriveAccount(mnemonic, 0, "segwit", "Main");

      const payload: VaultPayload = {
        mnemonic,
        derivedCount: 0,
        segwitDerivedCount: 1,
        imported: importedList,
        createdAt: Date.now(),
      };
      const blob = await encryptJson(payload, newPass1);
      saveVault(blob);
      downloadEncryptedVault(blob);

      setNewMnemonic(mnemonic);
      setNewAddress(first.address);
      setStep("showseed");
      toast.success("Encrypted backup downloaded — keep it safe");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Migration failed");
    } finally {
      setBusy(false);
    }
  };

  /* ───────── step: showseed ─────────
     User must download/copy the mnemonic and tick the ack box.
  */
  const downloadSeed = () => {
    if (!newMnemonic || !newAddress) return;
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const txt =
      `TEXITcoin Wallet — Recovery Phrase\n` +
      `Generated: ${new Date().toISOString()}\n` +
      `First address (SegWit): ${newAddress}\n\n` +
      `Mnemonic (12 words):\n${newMnemonic}\n\n` +
      `Keep this file OFFLINE. Anyone with these words can spend your coins.\n`;
    downloadBlob(`txc-wallet-recovery-${ts}.txt`, txt);
    toast.success("Recovery file downloaded");
  };

  const copySeed = async () => {
    if (!newMnemonic) return;
    await copySensitive(newMnemonic);
    toast.success("Recovery phrase copied");
  };

  /* ───────── step: sweep ───────── */
  const runSweep = async () => {
    if (!decrypted || !newAddress) return;
    setBusy(true);
    setStep("sweep");
    try {
      // Rebuild AccountKey objects from the WIFs we just imported.
      const accounts: AccountKey[] = [];
      for (const d of decrypted) {
        try {
          accounts.push(await importWif(d.wif, d.label, d.type));
        } catch {
          /* skip bad keys */
        }
      }

      // Fetch UTXOs in parallel.
      const utxoLists = await Promise.all(
        accounts.map(async (a) => {
          try {
            const u = await esplora.addressUtxos(a.address);
            // Only confirmed UTXOs are spendable.
            return u.filter((x) => x.status?.confirmed);
          } catch {
            return [];
          }
        }),
      );

      const inputs = accounts
        .map((account, i) => ({
          account,
          utxos: utxoLists[i].map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
        }))
        .filter((g) => g.utxos.length > 0);

      if (inputs.length === 0) {
        setSweepInfo({ nothingToSweep: true });
        markMigrationDone();
        setDone(true);
        onMigrated?.();
        return;
      }

      const fees = await esplora.feeRates().catch(() => ({} as Record<string, number>));
      const feeRate = Math.max(
        1,
        Math.round(fees.halfHourFee ?? fees.hourFee ?? TXC_DEFAULT_FEE_RATE),
      );

      const built = await buildAndSignSweep({
        inputs,
        destination: newAddress,
        feeRate,
      });
      const txid = await esplora.broadcast(built.hex);

      setSweepInfo({
        txid,
        amountSats: built.sendAmount,
        feeSats: built.feeSats,
      });
      markMigrationDone();
      setDone(true);
      onMigrated?.();
      toast.success("Sweep broadcast — funds are on the way to your new wallet");
    } catch (e) {
      setSweepInfo({ error: e instanceof Error ? e.message : "Sweep failed" });
      toast.error(e instanceof Error ? e.message : "Sweep failed");
    } finally {
      setBusy(false);
    }
  };

  const cleanup = () => {
    wipeLegacyWalletData();
    markMigrationDone();
    setDone(true);
    toast.success("Old wallet data removed");
  };

  /* ─────────────────── render ─────────────────── */
  return (
    <Card className="border-amber-500/40 bg-amber-500/5">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-500" />
          <CardTitle className="text-base">Previous wallet detected at this address</CardTitle>
        </div>
        <CardDescription>
          {step === "password" && (
            vaultExists
              ? "Enter the OLD password to migrate those accounts into your current vault."
              : "Enter the OLD password to decrypt them. We'll then create a brand-new wallet, back it up, and sweep all funds into it automatically."
          )}
          {step === "newpass" && (
            vaultExists
              ? "Enter your CURRENT vault passphrase to add the recovered accounts."
              : "Set a new passphrase. We'll download an encrypted backup right away."
          )}
          {step === "showseed" && "Write down your new recovery phrase before sweeping funds. This is the ONLY copy."}
          {step === "sweep" && "Broadcasting the sweep transaction…"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Step 1: old password */}
        {step === "password" && (
          <div className="space-y-2">
            <Label>Old wallet password</Label>
            <Input
              type="password"
              autoComplete="current-password"
              value={oldPass}
              onChange={(e) => setOldPass(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !busy && decrypt()}
              placeholder="Password used on the previous wallet"
            />
            <div className="flex gap-2">
              <Button onClick={decrypt} disabled={busy || !oldPass}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
                Decrypt legacy keys
              </Button>
              <Button variant="ghost" onClick={cleanup} disabled={busy}>
                <Trash2 className="mr-2 h-4 w-4" />
                Discard old data
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: recovered list + new passphrase */}
        {step === "newpass" && decrypted && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-background/60 p-3">
              <div className="mb-2 text-sm font-medium">
                Recovered {decrypted.length} account{decrypted.length === 1 ? "" : "s"}:
              </div>
              <ul className="space-y-1 text-xs">
                {decrypted.map((d, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono">
                      {d.legacyAddress ?? "(address unknown)"}
                    </span>
                    <span className="flex items-center gap-2">
                      {d.label && <span className="text-muted-foreground">{d.label}</span>}
                      <Badge variant="secondary" className="text-[10px]">{d.type}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {vaultExists ? (
              <div className="space-y-2">
                <Label>Your current vault passphrase</Label>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={newPass1}
                  onChange={(e) => setNewPass1(e.target.value)}
                  placeholder="Used to unlock this wallet"
                />
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>New vault passphrase</Label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPass1}
                    onChange={(e) => setNewPass1(e.target.value)}
                    placeholder="At least 12 characters"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Confirm</Label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPass2}
                    onChange={(e) => setNewPass2(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button onClick={createVault} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {vaultExists ? "Add to vault" : "Create new wallet & download backup"}
              </Button>
              <Button variant="ghost" onClick={() => { setStep("password"); setDecrypted(null); }} disabled={busy}>
                Back
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: show new mnemonic */}
        {step === "showseed" && newMnemonic && newAddress && (
          <div className="space-y-3">
            <div className="rounded-md border border-amber-500/50 bg-background/60 p-3">
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-amber-600">
                New recovery phrase — write it down
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono text-sm sm:grid-cols-4">
                {newMnemonic.split(" ").map((w, i) => (
                  <div key={i} className="rounded border border-border bg-muted/40 px-2 py-1">
                    <span className="mr-1 text-xs text-muted-foreground">{i + 1}.</span>
                    {w}
                  </div>
                ))}
              </div>
              <div className="mt-3 text-xs text-muted-foreground">
                New destination address (SegWit):{" "}
                <span className="font-mono">{newAddress}</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={downloadSeed}>
                  <Download className="mr-2 h-3.5 w-3.5" /> Download recovery file
                </Button>
                <Button size="sm" variant="ghost" onClick={copySeed}>
                  <Copy className="mr-2 h-3.5 w-3.5" /> Copy
                </Button>
              </div>
            </div>

            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={seedSavedAck}
                onCheckedChange={(v) => setSeedSavedAck(v === true)}
              />
              <span>
                I've saved the recovery phrase somewhere safe and understand it
                is the only way to restore this wallet.
              </span>
            </label>

            <div className="flex flex-wrap gap-2">
              <Button onClick={runSweep} disabled={busy || !seedSavedAck}>
                <ArrowRightLeft className="mr-2 h-4 w-4" />
                Sweep funds to new wallet
              </Button>
            </div>
          </div>
        )}

        {/* Step 4: sweep in progress / result */}
        {step === "sweep" && (
          <div className="space-y-3">
            {busy && !sweepInfo && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Gathering UTXOs, building &amp; broadcasting sweep transaction…
              </div>
            )}

            {sweepInfo?.nothingToSweep && (
              <div className="rounded-md border border-border bg-background/60 p-3 text-sm">
                No confirmed funds were found in the recovered accounts.
                Your new wallet is ready to use — reload to unlock it.
                <div className="mt-3">
                  <Button size="sm" onClick={() => window.location.reload()}>
                    Reload
                  </Button>
                </div>
              </div>
            )}

            {sweepInfo?.txid && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
                <div className="mb-1 font-medium text-emerald-600">
                  Sweep broadcast
                </div>
                <div>
                  Sent <strong>{formatTxc(satsToTxc(sweepInfo.amountSats ?? 0))} TXC</strong>{" "}
                  to your new wallet (fee {sweepInfo.feeSats} sats).
                </div>
                <div className="mt-1 truncate font-mono text-xs">{sweepInfo.txid}</div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href={`${TXC_EXPLORER_TX}${sweepInfo.txid}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center text-xs text-primary underline"
                  >
                    View on explorer <ExternalLink className="ml-1 h-3 w-3" />
                  </a>
                  <Button size="sm" onClick={() => window.location.reload()}>
                    Continue to wallet
                  </Button>
                </div>
              </div>
            )}

            {sweepInfo?.error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                <div className="font-medium text-destructive">Sweep failed</div>
                <div className="mt-1">{sweepInfo.error}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  Your new wallet was still created and backed up. You can
                  unlock it and retry the sweep from the wallet UI.
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={runSweep} disabled={busy}>
                    Retry sweep
                  </Button>
                  <Button size="sm" onClick={() => window.location.reload()}>
                    Continue to wallet
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
