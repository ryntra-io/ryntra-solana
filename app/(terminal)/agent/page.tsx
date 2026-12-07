import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AgentsScreen } from "@/terminal/agents/AgentsScreen";
import { FuturesAgentScreen } from "@/terminal/agents/futures/FuturesAgentScreen";
import { FUTURES_OPEN } from "@/terminal/futures/flag";
import { ScoutScreen } from "@/terminal/agents/scout/ScoutScreen";
import { TraderScreen } from "@/terminal/agents/TraderScreen";
import { WatchScreen, type TaskEveryId, type WatchPrefill } from "@/terminal/agents/watch/WatchScreen";
import { shelfOn } from "@/terminal/shell/shelves";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Agents", path: "/agent" });

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const EVERY_IDS = new Set<TaskEveryId>(["5m", "10m", "30m", "1h", "1d"]);

function watchPrefillOf(params: Record<string, string | string[] | undefined>): WatchPrefill {
  const tab = params.tab === "check" ? "check" : "watch";
  const rawEvery = typeof params.every === "string" ? params.every : "";
  const every = EVERY_IDS.has(rawEvery as TaskEveryId) ? (rawEvery as TaskEveryId) : undefined;
  const rawTime = typeof params.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(params.time) ? params.time : null;
  const coin = typeof params.coin === "string" ? params.coin.replace(/^\$+/, "").trim().slice(0, 16) : null;
  const ask = typeof params.ask === "string" ? params.ask.trim().slice(0, 200) : null;
  return { tab, every, time: rawTime, coin, ask };
}

export default async function Page({ searchParams }: Props) {
  if (!shelfOn("agents")) notFound();
  const params = await searchParams;
  const ai = params.ai;
  if (ai === "futures" && FUTURES_OPEN) return <FuturesAgentScreen said={typeof params.said === "string" ? params.said.slice(0, 300) : null} />;
  if (ai === "scout") return <ScoutScreen />;
  if (ai === "trader") return <TraderScreen />;
  if (ai === "watch") {
    const prefill = watchPrefillOf(params);
    const key = `${prefill.tab ?? "watch"}:${prefill.every ?? ""}:${prefill.time ?? ""}:${prefill.coin ?? ""}:${prefill.ask ?? ""}`;
    return <WatchScreen key={key} prefill={prefill} />;
  }
  return <AgentsScreen />;
}
