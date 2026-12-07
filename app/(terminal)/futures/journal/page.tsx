import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { JournalScreen } from "@/terminal/futures/journal/JournalScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Perps", path: "/futures/journal", index: false });

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TRIP = /^[0-9A-Za-z_:-]{1,140}$/;
const one = (value: string | string[] | undefined): string | null => (typeof value === "string" ? value : null);

/* The Futures shelf's journal: every trade of a wallet on Phoenix, built from its own fills. The connected wallet's, or
   any address's by `?owner=<address>` (read only — Phoenix's reads are public); `&trip=<id>` opens one trade. With the
   shelf's switch closed the address answers 404, as every address of the terminal does. */
export default async function Page({ searchParams }: Props) {
  if (!shelfOn("futures")) notFound();
  const params = await searchParams;
  const owner = one(params.owner);
  const trip = one(params.trip);
  const clip = one(params.clip) === "1";
  return <JournalScreen owner={owner && ADDRESS.test(owner) ? owner : null} trip={trip && TRIP.test(trip) ? trip : null} clip={clip} />;
}
