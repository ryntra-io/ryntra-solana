import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BotsScreen } from "@/terminal/bots/BotsScreen";
import { botDoors, botOpen } from "@/terminal/bots/kinds";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Funding bot", path: "/bots/funding" });

export default function BotsFundingPage() {
  if (!shelfOn("agents") || !botOpen("funding", botDoors())) notFound();
  return <BotsScreen bot="funding" />;
}
