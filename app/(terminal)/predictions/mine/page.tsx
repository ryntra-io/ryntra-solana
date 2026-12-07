import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { MineScreen } from "@/terminal/predict/MineScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/mine" });

/* «My predictions»: the wallet's holdings at every provider of the «Predictions» shelf, to sell or collect. */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return <MineScreen />;
}
