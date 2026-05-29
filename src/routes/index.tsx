import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { Wallet } from "@/components/wallet/Wallet";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "TEXITcoin Wallet" },
      {
        name: "description",
        content:
          "A non-custodial, browser-based wallet for TEXITcoin (TXC). Your keys never leave this device.",
      },
      { property: "og:title", content: "TEXITcoin Wallet" },
      {
        property: "og:description",
        content:
          "Non-custodial TEXITcoin (TXC) wallet — create, import, send, and receive directly in your browser.",
      },
    ],
  }),
  component: IndexRoute,
  errorComponent: RouteErrorBoundary,
});

function hardReload() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.set("v", Date.now().toString(36));
  window.location.replace(url.toString());
}

function softReload() {
  if (typeof window !== "undefined") window.location.reload();
}

function FallbackScreen({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center shadow-sm">
        <h1 className="mb-2 text-lg font-semibold">{title}</h1>
        <p className="mb-4 text-sm text-muted-foreground">{message}</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={softReload}
            className="rounded-md border border-border bg-secondary px-4 py-2 text-sm font-medium text-secondary-foreground hover:bg-secondary/80"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={hardReload}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Hard reload (clear cache)
          </button>
        </div>
      </div>
    </div>
  );
}

function RouteErrorBoundary({ error, reset }: { error: Error; reset: () => void }) {
  const router = useRouter();
  useEffect(() => {
    // eslint-disable-next-line no-console
    if (import.meta.env.DEV) console.error(error);
  }, [error]);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center shadow-sm">
        <h1 className="mb-2 text-lg font-semibold">Wallet failed to load</h1>
        <p className="mb-4 break-words text-sm text-muted-foreground">
          {error?.message || "Unexpected error"}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="rounded-md border border-border bg-secondary px-4 py-2 text-sm font-medium text-secondary-foreground hover:bg-secondary/80"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={hardReload}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Hard reload
          </button>
        </div>
      </div>
    </div>
  );
}

function IndexRoute() {
  const [Wallet, setWallet] = useState<React.ComponentType | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    let cancelled = false;

    // Defensive: if a service worker was ever registered, stale precaches
    // can pin old chunk hashes and break dynamic imports. Wipe them.
    try {
      navigator.serviceWorker?.getRegistrations?.().then(
        (rs) => rs.forEach((r) => r.unregister()),
        () => {},
      );
    } catch {
      /* ignore */
    }

    import("@/components/wallet/Wallet")
      .then((mod) => {
        if (!cancelled) setWallet(() => mod.Wallet);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg || "Failed to load wallet bundle");
      });

    const stuckTimer = window.setTimeout(() => {
      if (!cancelled) setStuck(true);
    }, 8000);

    return () => {
      cancelled = true;
      window.clearTimeout(stuckTimer);
    };
  }, []);

  if (loadError) {
    return (
      <FallbackScreen
        title="Couldn't load the wallet"
        message={`${loadError}. This usually means a stale cached version. A hard reload should fix it.`}
      />
    );
  }

  if (Wallet) return <Wallet />;

  if (stuck) {
    return (
      <FallbackScreen
        title="Still loading…"
        message="The wallet bundle is taking longer than expected. This is usually a stale cache — try a hard reload."
      />
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background text-muted-foreground">
      Loading wallet…
    </div>
  );
}
