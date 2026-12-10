import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { launchNetwork } from "@/lib/launch/config.server";
import { convictionOpenFor } from "@/lib/launch/conviction.server";
import { LaunchScreen } from "@/terminal/launch/LaunchScreen";
import { shelfOn } from "@/terminal/shell/shelves";
import { LAUNCH_EARLY } from "@/terminal/shell/early";
import { EarlyReads } from "@/terminal/shell/EarlyReads";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Launch", path: "/launch" });

/* The Launch shelf: a new coin's picture, name and ticker, how it starts trading, and one action. The frame around it —
   the rail, the header's line, the wallet, the phone's tabs — is the terminal's layout; with the switch closed the
   address answers 404, as every address of the terminal does. */
export default function Page() {
  if (!shelfOn("launch")) notFound();
  const network = launchNetwork();
  const convictionOpen = Boolean(network && convictionOpenFor(network, process.env));
  return (
    <>
      {/* Launch's first reads, asked as the page arrives. */}
      <EarlyReads urls={LAUNCH_EARLY} />
      <LaunchScreen convictionOpen={convictionOpen} />
    </>
  );
}
