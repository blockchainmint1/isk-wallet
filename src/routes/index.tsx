import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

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
});

function IndexRoute() {
  // Wallet code uses Web Crypto, WASM, and bitcoinjs-lib — render client-only.
  const [Wallet, setWallet] = useState<React.ComponentType | null>(null);

  useEffect(() => {
    let cancelled = false;
    import("@/components/wallet/Wallet").then((mod) => {
      if (!cancelled) setWallet(() => mod.Wallet);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!Wallet) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-muted-foreground">
        Loading wallet…
      </div>
    );
  }
  return <Wallet />;
}
