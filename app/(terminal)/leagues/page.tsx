import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LeaguesScreen } from "@/terminal/leagues/LeaguesScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { LEAGUES_PATH, shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Leagues", path: LEAGUES_PATH, index: true });

/* Weekly Leagues: traders, predictors, and budget agents with divisions and weekly fund pools. */
export default function Page() {
  if (!shelfOn("portfolio")) notFound();
  return <LeaguesScreen />;
}
