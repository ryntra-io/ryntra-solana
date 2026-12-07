import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CreateScreen } from "@/terminal/predict/create/CreateScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/new" });

/* «Create a market»: the shelf's own form — anyone opens a «Yes / No» market, with the liquidity that opens its pool. */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return <CreateScreen />;
}
