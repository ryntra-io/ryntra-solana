import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { NewPariScreen } from "@/terminal/predict/pari/NewPariScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/pari/new" });

/* «New bet»: a price at a minute or the creator's own event, the side and the stake, one signature. */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return <NewPariScreen />;
}
