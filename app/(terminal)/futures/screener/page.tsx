import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ScreenerScreen } from "@/terminal/futures/screener/ScreenerScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Perps", path: "/futures/screener" });

/* The futures screener: every Phoenix perpetual in one table, by ready-made views. It stands under the Futures shelf and
   answers with it: with the shelf's switch closed the address answers 404, as every address of the terminal does. */
export default function Page() {
  if (!shelfOn("futures")) notFound();
  return <ScreenerScreen />;
}
