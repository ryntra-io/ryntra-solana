import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { flowLive } from "@/city/lib/money/flag";
import { shelfOn } from "@/terminal/shell/shelves";
import { SwapScreen } from "@/terminal/swap/SwapScreen";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Bridge", path: "/bridge" });

/* The Bridge: the Swap screen itself, opened on its «Bridge» tab — money between Solana and another network,
   both ways, in the same form as a swap. It stands where the Swap's shelf does and only while the engine lets money move
   between networks; otherwise, and with the terminal's switch closed, the address answers 404. */
export default function Page() {
  if (!shelfOn("swap") || !(flowLive("bridge") || flowLive("deposit"))) notFound();
  return <SwapScreen tab="bridge" />;
}
