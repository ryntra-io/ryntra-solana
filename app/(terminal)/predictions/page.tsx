import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PredictScreen } from "@/terminal/predict/PredictScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";
import { PREDICT_EARLY } from "@/terminal/shell/early";
import { EarlyReads } from "@/terminal/shell/EarlyReads";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions" });

/* «Predictions» — the live «Yes / No» markets of every provider, a market's page with its
   ticket, and «My predictions». With the terminal's switch closed the address answers 404, as every address of the
   terminal does. */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return (
    <>
      {/* The shelf's first reads, asked as the page arrives. */}
      <EarlyReads urls={PREDICT_EARLY} />
      <PredictScreen />
    </>
  );
}
