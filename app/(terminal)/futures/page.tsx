import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { FuturesScreen } from "@/terminal/futures/FuturesScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Futures", path: "/futures" });

/* The Futures shelf: Phoenix's perpetuals on the desk of a chart, on the market last open (else SOL); a market's own
   address is `/futures/<SYMBOL>`. With the shelf's switch closed the address answers 404, as every address of the
   terminal does; the frame around it is the terminal's layout. */
export default function Page() {
  if (!shelfOn("futures")) notFound();
  return <FuturesScreen symbol={null} />;
}
