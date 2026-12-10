import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { MarketScreen } from "@/terminal/market/MarketScreen";
import { shelfOn } from "@/terminal/shell/shelves";
import { marketEarly } from "@/terminal/shell/early";
import { requestLang } from "@/terminal/shell/lang.server";
import { EarlyReads } from "@/terminal/shell/EarlyReads";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata();

/* The Market: every coin of the market read, its moves, a sort by any column; a row opens the coin's own screen. The
   frame around it — the rail, the agent's line, the wallet, the market read — is the terminal's layout. */
export default async function Page() {
  if (!shelfOn("market")) notFound();
  // The screen's first reads, asked as the page arrives.
  const lang = await requestLang();
  return (
    <>
      <EarlyReads urls={marketEarly(lang === "uk" ? "uk" : "en")} />
      <MarketScreen />
    </>
  );
}
