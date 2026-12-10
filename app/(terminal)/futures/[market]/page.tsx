import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { FuturesScreen } from "@/terminal/futures/FuturesScreen";
import { symbolOf } from "@/terminal/futures/market";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";
import { futuresEarly } from "@/terminal/shell/early";
import { EarlyReads } from "@/terminal/shell/EarlyReads";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Perps", path: "/futures" });

type Props = { params: Promise<{ market: string }> };

/* One market's desk: `/futures/BTC`. Anything that is no market's symbol answers 404; a symbol Phoenix does not list
   opens Solana's own desk instead, once the markets are read. */
export default async function Page({ params }: Props) {
  if (!shelfOn("futures")) notFound();
  const symbol = symbolOf((await params).market);
  if (symbol === null) notFound();
  return (
    <>
      {/* The market's first reads, asked as the page arrives. */}
      <EarlyReads urls={futuresEarly(symbol)} />
      <FuturesScreen symbol={symbol} />
    </>
  );
}
