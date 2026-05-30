import { useEffect, useState } from "react";
import { AlertTriangle, ClipboardCopy, Loader2, ShieldOff, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  dismissLegacyDetect,
  formatReport,
  hasAnyForeignData,
  isLegacyDetectDismissed,
  scanLegacy,
  unregisterForeignServiceWorkers,
  type LegacyScanResult,
} from "@/lib/txc/legacy-detect";

/**
 * Phase-1 recon banner. Shows a yellow alert on the unlock / first-visit
 * screens when we detect storage that did NOT come from this wallet — i.e.
 * leftovers from the previous (now-defunct) wallet at the same origin.
 *
 * Nothing is decrypted. The dialog lets the user copy a diagnostic report
 * we can use to write the Phase-2 decoder.
 */
export function LegacyDetectBanner() {
  const [scan, setScan] = useState<LegacyScanResult | null>(null);
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busySw, setBusySw] = useState(false);

  useEffect(() => {
    if (isLegacyDetectDismissed()) {
      setDismissed(true);
      return;
    }
    let active = true;
    scanLegacy().then((r) => {
      if (active) setScan(r);
    });
    return () => {
      active = false;
    };
  }, []);

  if (dismissed || !scan || !hasAnyForeignData(scan)) return null;

  const counts = {
    ls: scan.localStorage.length,
    ss: scan.sessionStorage.length,
    idb: scan.indexedDb.length,
    sw: scan.serviceWorkers.length,
    cache: scan.cacheStorage.length,
  };

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(formatReport(scan));
      toast.success("Diagnostic copied to clipboard");
    } catch {
      toast.error("Could not copy — select the text manually");
    }
  };

  const dismiss = () => {
    dismissLegacyDetect();
    setDismissed(true);
  };

  const clearSw = async () => {
    setBusySw(true);
    try {
      const n = await unregisterForeignServiceWorkers();
      toast.success(n === 0 ? "No service workers to clear" : `Unregistered ${n} service worker(s)`);
      const r = await scanLegacy();
      setScan(r);
    } finally {
      setBusySw(false);
    }
  };

  return (
    <>
      <div className="mx-auto mb-4 max-w-md rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-amber-900 dark:text-amber-200">
              Wallet data from a previous version was detected in this browser.
            </p>
            <p className="mt-1 text-xs text-amber-900/80 dark:text-amber-200/80">
              We found {counts.ls} localStorage, {counts.ss} sessionStorage, {counts.idb} IndexedDB
              {counts.sw > 0 ? `, ${counts.sw} service worker${counts.sw === 1 ? "" : "s"}` : ""}
              {counts.cache > 0 ? `, ${counts.cache} cache${counts.cache === 1 ? "" : "s"}` : ""} item(s)
              that didn't come from this app. A migration tool is coming — for now, you can inspect
              what's there and send us a diagnostic so we can wire it up.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
                Inspect & copy diagnostic
              </Button>
              <Button size="sm" variant="ghost" onClick={dismiss}>
                <X className="mr-1 h-3 w-3" /> Dismiss
              </Button>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Legacy storage diagnostic</DialogTitle>
            <DialogDescription>
              Read-only scan of this browser at <code className="font-mono">{scan.origin}</code>.
              Nothing here is decrypted or modified. Copy the report and send it back so we can
              build a one-click migration.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1 text-xs">
            <Section title="localStorage" count={counts.ls}>
              {scan.localStorage.map((i) => (
                <KvRow key={`ls-${i.key}`} k={i.key} bytes={i.bytes} preview={i.preview} />
              ))}
            </Section>
            <Section title="sessionStorage" count={counts.ss}>
              {scan.sessionStorage.map((i) => (
                <KvRow key={`ss-${i.key}`} k={i.key} bytes={i.bytes} preview={i.preview} />
              ))}
            </Section>
            <Section title="IndexedDB databases" count={counts.idb}>
              {scan.indexedDb.map((d) => (
                <div key={`idb-${d.name}`} className="rounded border border-border bg-muted/30 p-2 font-mono">
                  {d.name}
                  {d.version != null && <span className="text-muted-foreground"> (v{d.version})</span>}
                </div>
              ))}
            </Section>
            <Section title="Service workers" count={counts.sw}>
              {scan.serviceWorkers.map((s) => (
                <div key={`sw-${s}`} className="rounded border border-border bg-muted/30 p-2 font-mono">
                  {s}
                </div>
              ))}
              {counts.sw > 0 && (
                <Button size="sm" variant="outline" disabled={busySw} onClick={clearSw}>
                  {busySw ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <ShieldOff className="mr-1 h-3 w-3" />}
                  Unregister foreign service workers
                </Button>
              )}
            </Section>
            <Section title="Cache Storage" count={counts.cache}>
              {scan.cacheStorage.map((c) => (
                <div key={`c-${c}`} className="rounded border border-border bg-muted/30 p-2 font-mono">
                  {c}
                </div>
              ))}
            </Section>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button onClick={copyReport}>
              <ClipboardCopy className="mr-1 h-4 w-4" /> Copy diagnostic
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title} ({count})
      </div>
      {count === 0 ? (
        <p className="text-muted-foreground">none</p>
      ) : (
        <div className="space-y-1">{children}</div>
      )}
    </div>
  );
}

function KvRow({ k, bytes, preview }: { k: string; bytes: number; preview: string }) {
  return (
    <div className="rounded border border-border bg-muted/30 p-2">
      <div className="flex items-center justify-between gap-2">
        <code className="break-all font-mono text-[11px] font-semibold">{k}</code>
        <span className="shrink-0 text-[10px] text-muted-foreground">{bytes}B</span>
      </div>
      <div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{preview}</div>
    </div>
  );
}
