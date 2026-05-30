// Phase-2 UI: card shown on the entry screens when we detect a previous
// TXC wallet's data left behind in this origin's localStorage. Lets the
// user enter their OLD password to decrypt those keys and either:
//   - add them to the existing vault (if one exists), or
//   - create a new vault containing those keys.
//
// After a successful migration we set a "done" flag so the card stops
// nagging, and offer a one-click cleanup of the old keys.

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { KeyRound, Loader2, ShieldAlert, Trash2 } from "lucide-react";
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
import { encryptJson } from "@/lib/txc/crypto";
import { hasVault, saveVault, type VaultPayload } from "@/lib/txc/storage";
import { importWif } from "@/lib/txc/wallet";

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

export function LegacyMigrationCard({ onAddToVault, onMigrated }: Props) {
  const [present, setPresent] = useState(false);
  const [done, setDone] = useState(false);
  const [vaultExists, setVaultExists] = useState(false);
  const [oldPass, setOldPass] = useState("");
  const [newPass1, setNewPass1] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [decrypted, setDecrypted] = useState<LegacyImportItem[] | null>(null);

  useEffect(() => {
    setPresent(hasLegacyWalletData());
    setDone(isMigrationDone());
    setVaultExists(hasVault());
  }, []);

  if (!present || done) return null;

  const decrypt = async () => {
    if (!oldPass) return toast.error("Enter the old wallet password");
    setBusy(true);
    try {
      const items = await decryptLegacyFromLocalStorage(oldPass);
      if (items.length === 0) throw new Error("No keys recovered");
      setDecrypted(items);
      toast.success(`Recovered ${items.length} account${items.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Decryption failed");
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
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
      } else {
        if (newPass1.length < 12) return toast.error("New passphrase must be at least 12 characters");
        if (newPass1 !== newPass2) return toast.error("Passphrases don't match");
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
        const payload: VaultPayload = {
          derivedCount: 0,
          createdAt: Date.now(),
          imported: importedList,
        };
        const blob = await encryptJson(payload, newPass1);
        saveVault(blob);
        toast.success(`Created new vault with ${importedList.length} migrated account(s)`);
      }
      markMigrationDone();
      setDone(true);
      onMigrated?.();
      // Reload so the unlock screen picks up the freshly written vault.
      if (typeof window !== "undefined") {
        setTimeout(() => window.location.reload(), 600);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Migration failed");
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

  return (
    <Card className="border-amber-500/40 bg-amber-500/5">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-500" />
          <CardTitle className="text-base">Previous wallet detected at this address</CardTitle>
        </div>
        <CardDescription>
          We found encrypted keys left by an older TXC wallet that ran on this same URL.
          {vaultExists
            ? " Enter the OLD password to migrate those accounts into your current vault."
            : " Enter the OLD password to decrypt them, then set a new passphrase to create your vault."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!decrypted && (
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

        {decrypted && (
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
              <Button onClick={finalize} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {vaultExists ? "Add to vault" : "Create vault & migrate"}
              </Button>
              <Button variant="ghost" onClick={() => setDecrypted(null)} disabled={busy}>
                Back
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              After migration, sweep funds to a fresh address you control. The old
              site's signing code is no longer trustworthy.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
