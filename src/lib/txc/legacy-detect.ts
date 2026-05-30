// Phase-1 recon: scan browser storage for data that did NOT come from this
// wallet, so we can identify what the previous (now-defunct) wallet at the
// same origin left behind. Nothing is decrypted or modified here.

const OURS_PREFIX = "txc-wallet-";
const MIGRATION_DONE_KEY = "txc-wallet-legacy-migration-done-v1";
const DISMISSED_KEY = "txc-wallet-legacy-detect-dismissed-v1";

export interface ForeignKVItem {
  store: "localStorage" | "sessionStorage";
  key: string;
  bytes: number;
  preview: string; // first 40 + … + last 40 chars
}

export interface ForeignIdbItem {
  name: string;
  version?: number;
}

export interface LegacyScanResult {
  origin: string;
  scannedAt: string;
  localStorage: ForeignKVItem[];
  sessionStorage: ForeignKVItem[];
  indexedDb: ForeignIdbItem[];
  serviceWorkers: string[]; // scope URLs
  cacheStorage: string[];
}

function isOurs(key: string): boolean {
  return key.startsWith(OURS_PREFIX);
}

function preview(v: string): string {
  if (v.length <= 90) return v;
  return `${v.slice(0, 40)}…${v.slice(-40)}`;
}

function scanKV(store: Storage, label: "localStorage" | "sessionStorage"): ForeignKVItem[] {
  const out: ForeignKVItem[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (!k || isOurs(k)) continue;
      const v = store.getItem(k) ?? "";
      out.push({
        store: label,
        key: k,
        bytes: new Blob([v]).size,
        preview: preview(v),
      });
    }
  } catch {
    // some browsers throw when storage is disabled
  }
  return out;
}

export async function scanLegacy(): Promise<LegacyScanResult> {
  const result: LegacyScanResult = {
    origin: typeof window !== "undefined" ? window.location.origin : "",
    scannedAt: new Date().toISOString(),
    localStorage: [],
    sessionStorage: [],
    indexedDb: [],
    serviceWorkers: [],
    cacheStorage: [],
  };
  if (typeof window === "undefined") return result;

  result.localStorage = scanKV(window.localStorage, "localStorage");
  result.sessionStorage = scanKV(window.sessionStorage, "sessionStorage");

  // IndexedDB — databases() is Chromium/Safari; not in Firefox. Fail soft.
  try {
    const idb = window.indexedDB as IDBFactory & { databases?: () => Promise<IDBDatabaseInfo[]> };
    if (typeof idb.databases === "function") {
      const dbs = await idb.databases();
      result.indexedDb = dbs
        .filter((d) => d.name && !d.name.startsWith(OURS_PREFIX))
        .map((d) => ({ name: d.name as string, version: d.version }));
    }
  } catch {
    /* ignore */
  }

  // Service workers — anything registered we didn't install.
  try {
    if (navigator.serviceWorker?.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      result.serviceWorkers = regs.map((r) => r.scope);
    }
  } catch {
    /* ignore */
  }

  // Cache Storage keys.
  try {
    if ("caches" in window) {
      result.cacheStorage = await caches.keys();
    }
  } catch {
    /* ignore */
  }

  return result;
}

export function hasAnyForeignData(r: LegacyScanResult): boolean {
  return (
    r.localStorage.length > 0 ||
    r.sessionStorage.length > 0 ||
    r.indexedDb.length > 0 ||
    r.serviceWorkers.length > 0 ||
    r.cacheStorage.length > 0
  );
}

export function formatReport(r: LegacyScanResult): string {
  const lines: string[] = [];
  lines.push(`# Legacy storage diagnostic`);
  lines.push(`Origin: ${r.origin}`);
  lines.push(`Scanned: ${r.scannedAt}`);
  lines.push(``);
  const section = (title: string, items: string[]) => {
    lines.push(`## ${title} (${items.length})`);
    if (items.length === 0) lines.push(`  (none)`);
    else for (const i of items) lines.push(`  ${i}`);
    lines.push(``);
  };
  section(
    "localStorage",
    r.localStorage.map((i) => `${i.key}  [${i.bytes}B]  ${i.preview}`),
  );
  section(
    "sessionStorage",
    r.sessionStorage.map((i) => `${i.key}  [${i.bytes}B]  ${i.preview}`),
  );
  section(
    "IndexedDB databases",
    r.indexedDb.map((d) => `${d.name}${d.version != null ? ` (v${d.version})` : ""}`),
  );
  section("Service workers", r.serviceWorkers);
  section("Cache Storage", r.cacheStorage);
  return lines.join("\n");
}

export function isLegacyDetectDismissed(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(DISMISSED_KEY) === "1";
}

export function dismissLegacyDetect(): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(DISMISSED_KEY, "1");
}

export function clearLegacyDetectDismiss(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(DISMISSED_KEY);
}

export function isMigrationDone(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(MIGRATION_DONE_KEY) === "1";
}

export function markMigrationDone(): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(MIGRATION_DONE_KEY, "1");
}

/** Unregister service workers we didn't install. Phase-1 cleanup helper. */
export async function unregisterForeignServiceWorkers(): Promise<number> {
  if (typeof window === "undefined" || !navigator.serviceWorker?.getRegistrations) return 0;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    let n = 0;
    for (const r of regs) {
      try {
        await r.unregister();
        n++;
      } catch {
        /* ignore */
      }
    }
    return n;
  } catch {
    return 0;
  }
}
