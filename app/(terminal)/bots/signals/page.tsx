import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BotsScreen } from "@/terminal/bots/BotsScreen";
import { botDoors, botOpen } from "@/terminal/bots/kinds";
import { shelfOn } from "@/terminal/shell/shelves";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Signals bot", path: "/bots/signals" });

/* A bot's own page in «Bots»: the frame around it is the terminal's layout. It stands on the Agents shelf
   while this bot's engine runs here; otherwise, and with the terminal's switch closed, the address answers 404. */
export default function Page() {
  if (!shelfOn("agents") || !botOpen("signals", botDoors())) notFound();
  return <BotsScreen bot="signals" />;
}
