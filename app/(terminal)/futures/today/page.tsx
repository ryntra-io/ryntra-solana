import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { TodayScreen } from "@/terminal/futures/today/TodayScreen";
import { TODAY_PATH } from "@/terminal/futures/views";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Perps", path: TODAY_PATH });

/* The day's analysis on the Futures shelf: up to five Phoenix markets worth a look, each with a plan. It stands and falls
   with the shelf's own switch, as every view of it does. */
export default function Page() {
  if (!shelfOn("futures")) notFound();
  return <TodayScreen />;
}
