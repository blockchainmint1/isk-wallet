// Full-page takeover when legacy TXC wallet data is detected at this origin
// and no new vault exists yet. Forces the user through a strict 4-step flow:
//   1) decrypt the old keys with the OLD password
//   2) set a NEW vault passphrase (we build a vault containing a fresh
//      mnemonic + the imported WIFs, then force-download an encrypted backup)
//   3) show the new recovery phrase; require an "I've saved it" ack
//   4) auto-sweep all confirmed UTXOs from the imported accounts into the
//      first address of the new mnemonic, broadcast, show result
//
// The user cannot skip ahead. The only escape hatch in step 1 is
// "Discard old data", which wipes the legacy blobs and lets normal
// wallet creation proceed.

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import {
  KeyRound,
  Loader2,
  ShieldAlert,
  Trash2,
  Download,
  ArrowRightLeft,
  ExternalLink,
  Copy,
  CheckCircle2,
  Circle,
} from "lucide-react";
import {
  decryptLegacyFromLocalStorage,
  wipeLegacyWalletData,
  type LegacyImportItem,
} from "@/lib/txc/legacy-import";
import { markMigrationDone } from "@/lib/txc/legacy-detect";
import { encryptJson, type EncryptedBlob } from "@/lib/txc/crypto";
import { saveVault, type VaultPayload } from "@/lib/txc/storage";
import {
  importWif,
  generateMnemonic,
  deriveAccount,
  buildAndSignSweep,
  type AccountKey,
} from "@/lib/txc/wallet";
import { esplora } from "@/lib/txc/esplora";
import { TXC_DEFAULT_FEE_RATE, TXC_EXPLORER_TX } from "@/lib/txc/network";
import { formatTxc } from "@/lib/txc/units";
import { copySensitive } from "@/lib/txc/clipboard";

interface Props {
  /** Called when migration completes or is explicitly discarded. */
  onDone?: () => void;
}

type Step = "decrypt" | "newpass" | "showseed" | "sweep";

const STEPS: { id: Step; label: string }[] = [
  { id: "decrypt", label: "Decrypt old wallet" },
  { id: "newpass", label: "Set new passphrase" },
  { id: "showseed", label: "Save recovery phrase" },
  { id: "sweep", label: "Sweep to new wallet" },
];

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

export function MigrationScreen({ onDone }: Props) {
  const [step, setStep] = useState<Step>("decrypt");
  const [busy, setBusy] = useState(false);

  // Step 1
  const [oldPass, setOldPass] = useState("");
  const [decrypted, setDecrypted] = useState<LegacyImportItem[] | null>(null);

  // Step 2
  const [newPass1, setNewPass1] = useState("");
  const [newPass2, setNewPass2] = useState("");

  // Step 3
  const [newMnemonic, setNewMnemonic] = useState<string | null>(null);
  const [newAddress, setNewAddress] = useState<string | null>(null);
  const [seedSavedAck, setSeedSavedAck] = useState(false);

  // Step 4
  const [sweepInfo, setSweepInfo] = useState<{
    txid?: string;
    amountSats?: number;
    feeSats?: number;
    nothingToSweep?: boolean;
    error?: string;
  } | null>(null);

  // Auto-run the sweep once we land on step 4.
  useEffect(() => {
    if (step === "sweep" && !sweepInfo && !busy) {
      void runSweep();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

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

  const discard = () => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        "Discard the old wallet data on this device? This cannot be undone. " +
          "Make sure you have your old backup file before continuing.",
      )
    )
      return;
    wipeLegacyWalletData();
    markMigrationDone();
    toast.success("Old wallet data removed");
    onDone?.();
    if (typeof window !== "undefined") window.location.reload();
  };

  const createVault = async () => {
    if (!decrypted) return;
    if (newPass1.length < 12) return toast.error("New passphrase must be at least 12 characters");
    if (newPass1 !== newPass2) return toast.error("Passphrases don't match");

    setBusy(true);
    try {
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

  const runSweep = async () => {
    if (!decrypted || !newAddress) return;
    setBusy(true);
    setSweepInfo(null);
    try {
      const accounts: AccountKey[] = [];
      for (const d of decrypted) {
        try {
          accounts.push(await importWif(d.wif, d.label, d.type));
        } catch {
          /* skip bad keys */
        }
      }

      const utxoLists = await Promise.all(
        accounts.map(async (a) => {
          try {
            const u = await esplora.addressUtxos(a.address);
            return u.filter((x) => x.status?.confirmed);
          } catch {
            return [];
          }
        }),
      );

      const inputs = accounts
        .map((account, i) => ({
          account,
          utxos: utxoLists[i].map((u) => ({
            txid: u.txid,
            vout: u.vout,
            value: u.value,
          })),
        }))
        .filter((g) => g.utxos.length > 0);

      if (inputs.length === 0) {
        setSweepInfo({ nothingToSweep: true });
        markMigrationDone();
        return;
      }

      const fees = await esplora
        .feeRates()
        .catch(() => ({}) as Record<string, number>);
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
      toast.success("Sweep broadcast — funds are on the way to your new wallet");
    } catch (e) {
      setSweepInfo({ error: e instanceof Error ? e.message : "Sweep failed" });
      toast.error(e instanceof Error ? e.message : "Sweep failed");
    } finally {
      setBusy(false);
    }
  };

  const skipSweep = () => {
    markMigrationDone();
    if (typeof window !== "undefined") window.location.reload();
  };

  const continueToWallet = () => {
    onDone?.();
    if (typeof window !== "undefined") window.location.reload();
  };

  /* ─────────────────── render ─────────────────── */
  const currentIdx = STEPS.findIndex((s) => s.id === step);

  return (
    <div className="mx-auto max-w-2xl">
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-500" />
            <CardTitle className="text-base">
              Previous TEXITcoin wallet detected
            </CardTitle>
          </div>
          <CardDescription>
            We found encrypted keys left by an older TXC wallet that ran on this
            same URL. To protect your funds you must complete this migration
            before using the new wallet.
          </CardDescription>

          {/* Step indicator */}
          <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            {STEPS.map((s, i) => {
              const isCurrent = i === currentIdx;
              const isDone = i < currentIdx;
              return (
                <li
                  key={s.id}
                  className={`flex items-center gap-1.5 ${
                    isCurrent
                      ? "font-medium text-foreground"
                      : isDone
                        ? "text-emerald-600"
                        : "text-muted-foreground"
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Circle className="h-3.5 w-3.5" />
                  )}
                  {i + 1}. {s.label}
                </li>
              );
            })}
          </ol>
        </CardHeader>

        <CardContent className="space-y-3">
          {/* Step 1: decrypt */}
          {step === "decrypt" && (
            <div className="space-y-3">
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
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={decrypt} disabled={busy || !oldPass}>
                  {busy ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <KeyRound className="mr-2 h-4 w-4" />
                  )}
                  Decrypt legacy keys
                </Button>
                <Button variant="ghost" onClick={discard} disabled={busy}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Discard old data
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                "Discard" permanently removes the old encrypted keys from this
                browser. Only do this if you already have your backup file.
              </p>
            </div>
          )}

          {/* Step 2: new passphrase */}
          {step === "newpass" && decrypted && (
            <div className="space-y-3">
              <div className="rounded-md border border-border bg-background/60 p-3">
                <div className="mb-2 text-sm font-medium">
                  Recovered {decrypted.length} account
                  {decrypted.length === 1 ? "" : "s"}:
                </div>
                <ul className="space-y-1 text-xs">
                  {decrypted.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate font-mono">
                        {d.legacyAddress ?? "(address unknown)"}
                      </span>
                      <span className="flex items-center gap-2">
                        {d.label && (
                          <span className="text-muted-foreground">{d.label}</span>
                        )}
                        <Badge variant="secondary" className="text-[10px]">
                          {d.type}
                        </Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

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

              <div className="flex flex-wrap gap-2">
                <Button onClick={createVault} disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Create new wallet &amp; download backup
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                We'll generate a brand-new recovery seed for you on the next
                step, and immediately download an encrypted backup of this
                wallet.
              </p>
            </div>
          )}

          {/* Step 3: show seed */}
          {step === "showseed" && newMnemonic && newAddress && (
            <div className="space-y-3">
              <div className="rounded-md border border-amber-500/50 bg-background/60 p-3">
                <div className="mb-2 text-xs font-medium uppercase tracking-wide text-amber-600">
                  New recovery phrase — write it down
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono text-sm sm:grid-cols-4">
                  {newMnemonic.split(" ").map((w, i) => (
                    <div
                      key={i}
                      className="rounded border border-border bg-muted/40 px-2 py-1"
                    >
                      <span className="mr-1 text-xs text-muted-foreground">
                        {i + 1}.
                      </span>
                      {w}
                    </div>
                  ))}
                </div>
                <div className="mt-3 text-xs text-muted-foreground">
                  Sweep destination (your new SegWit address):{" "}
                  <span className="break-all font-mono">{newAddress}</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={downloadSeed}>
                    <Download className="mr-2 h-3.5 w-3.5" /> Download recovery
                    file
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
                  I've saved the recovery phrase somewhere safe and understand
                  it is the only way to restore this wallet.
                </span>
              </label>

              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => setStep("sweep")}
                  disabled={!seedSavedAck}
                >
                  <ArrowRightLeft className="mr-2 h-4 w-4" />
                  Continue &amp; sweep funds
                </Button>
              </div>
            </div>
          )}

          {/* Step 4: sweep */}
          {step === "sweep" && (
            <div className="space-y-3">
              {busy && !sweepInfo && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Gathering UTXOs, building &amp; broadcasting sweep
                  transaction…
                </div>
              )}

              {sweepInfo?.nothingToSweep && (
                <div className="rounded-md border border-border bg-background/60 p-3 text-sm">
                  No confirmed funds were found in the recovered accounts. Your
                  new wallet is ready — continue to unlock it.
                  <div className="mt-3">
                    <Button size="sm" onClick={continueToWallet}>
                      Continue to wallet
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
                    Sent{" "}
                    <strong>
                      {formatTxc(sweepInfo.amountSats ?? 0)} TXC
                    </strong>{" "}
                    to your new wallet (fee {sweepInfo.feeSats} sats).
                  </div>
                  <div className="mt-1 break-all font-mono text-xs">
                    {sweepInfo.txid}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a
                      href={`${TXC_EXPLORER_TX}${sweepInfo.txid}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-xs text-primary underline"
                    >
                      View on explorer{" "}
                      <ExternalLink className="ml-1 h-3 w-3" />
                    </a>
                    <Button size="sm" onClick={continueToWallet}>
                      Continue to wallet
                    </Button>
                  </div>
                </div>
              )}

              {sweepInfo?.error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                  <div className="font-medium text-destructive">
                    Sweep failed
                  </div>
                  <div className="mt-1">{sweepInfo.error}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Your new wallet was still created and backed up. You can
                    unlock it and retry the sweep from the wallet UI.
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={runSweep}
                      disabled={busy}
                    >
                      Retry sweep
                    </Button>
                    <Button size="sm" onClick={skipSweep}>
                      Skip &amp; continue to wallet
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
