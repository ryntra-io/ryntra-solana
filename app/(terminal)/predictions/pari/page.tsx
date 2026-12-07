import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PariListScreen } from "@/terminal/predict/pari/PariListScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/pari" });

/* «Bets»: bets between people on the «Predictions» shelf — the list, and the wallet's own under «Mine». */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return <PariListScreen />;
}
