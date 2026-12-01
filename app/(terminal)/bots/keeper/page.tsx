import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BotsScreen } from "@/terminal/bots/BotsScreen";
import { botDoors, botOpen } from "@/terminal/bots/kinds";
import { shelfOn } from "@/terminal/shell/shelves";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Pool keeper", path: "/bots/keeper" });

/* The pool keeper's own page in «Bots»: the frame around it is the terminal's layout. It stands on the Agents
   shelf unless the deployment closed the keeper; then, and with the terminal's switch closed, the address answers 404. */
export default function Page() {
  if (!shelfOn("agents") || !botOpen("keeper", botDoors())) notFound();
  return <BotsScreen bot="keeper" />;
}
