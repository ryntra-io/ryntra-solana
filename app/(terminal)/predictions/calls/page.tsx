import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CallsScreen } from "@/terminal/predict/calls/CallsScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/calls" });

/* «Calls»: the agent's call of the day on the «Predictions» shelf — its page in every state, the day without a call,
   and the agent's score under its own tab. */
export default function Page() {
  if (!shelfOn("predict")) notFound();
  return <CallsScreen />;
}
