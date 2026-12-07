import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { MarketScreen } from "@/terminal/predict/MarketScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

type Props = { params: Promise<{ provider: string; event: string }> };

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions" });

/* A prediction market's own page: `/predictions/<provider>/<event>` — the event, its markets and the
   «Yes / No» ticket of the chosen one. */
export default async function Page({ params }: Props) {
  if (!shelfOn("predict")) notFound();
  const { provider, event } = await params;
  if (!/^[a-z0-9-]{1,32}$/.test(provider) || !/^[A-Za-z0-9_:-]{1,90}$/.test(decodeURIComponent(event))) notFound();
  return <MarketScreen provider={provider} event={decodeURIComponent(event)} />;
}
