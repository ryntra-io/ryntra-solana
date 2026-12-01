import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { shelfOn } from "@/terminal/shell/shelves";
import { StocksScreen } from "@/terminal/stocks/shelf/StocksScreen";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Stocks", path: "/stocks" });

/* «Stocks» — every tokenized stock on Solana the stocks engine lists, from every issuer it knows, with the
   exchange open or closed now and the companies before their IPO; a row opens the stock's own page. A page of the
   Market's shelf, in «Trade»; with the switch closed the address answers 404, as every address of the terminal does. */
export default function Page() {
  if (!shelfOn("market")) notFound();
  return <StocksScreen />;
}
