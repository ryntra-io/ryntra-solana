import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { isPoolAddress } from "@/lib/earn-pools/bins";
import { CreatePoolScreen } from "@/terminal/pool/create/CreatePoolScreen";
import { requestLang } from "@/terminal/shell/lang.server";
import { inLang } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

import { buildTerminalMetadata } from "../../../seo";

type Props = { searchParams: Promise<{ coin?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  return { ...inLang(buildTerminalMetadata({ name: "Create a pool", path: "/pool/new" }), "/pool/new", await requestLang()), robots: { index: false, follow: true } };
}

/* «Create a pool»: a new Meteora pool of any two coins the wallet holds, a coin launched anywhere included, with
   the person's first position. `?coin=<address>` — the coin the page was opened for, first when the wallet holds it. */
export default async function Page({ searchParams }: Props) {
  if (!shelfOn("earn")) notFound();
  const given = (await searchParams).coin;
  const coin = typeof given === "string" && isPoolAddress(given) ? given : null;
  return <CreatePoolScreen coin={coin} />;
}
