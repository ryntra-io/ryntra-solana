/**
 * What the judge reads of a rule's minute: Phoenix's one-minute mark bars around it and CoinGecko's price around it.
 * Each read is bounded and never throws: a source that does not answer is a verdict that waits — never «no result»,
 * however late; only a source that answered that it has no point for the minute makes «no result» final.
 *
 * The asset's CoinGecko id is found from its ticker — a few well-known ids first, then CoinGecko's own search, the
 * exact ticker with the best rank. It is a lookup, not a list: any asset Phoenix lists and CoinGecko knows is judged.
 */

import type { Connection } from "@solana/web3.js";

import { coingeckoGet } from "../../coingecko/client.server.ts";
import { getJson } from "../../phoenix/read.server.ts";
import { candlesFrom } from "../../phoenix/market-data.ts";
import { isGraduatedRule, type GraduatedRule, type Rule } from "../rule/rule.ts";
import { gradVerdictOf, type GraduationChainFact } from "./graduation.ts";
import { readGraduation } from "./graduation.server.ts";
import { barAt, checkAt, CHECK_WINDOW_SECONDS, verdictOf, type CheckPoint, type MarkBar, type Verdict } from "./read.ts";

const KNOWN_IDS: Readonly<Record<string, string>> = { SOL: "solana", BTC: "bitcoin", ETH: "ethereum", JUP: "jupiter-exchange-solana", MET: "meteora", BNB: "binancecoin", XRP: "ripple", DOGE: "dogecoin", SUI: "sui" };
const FOUND = new Map<string, Readonly<{ id: string | null; at: number }>>();
/** How long CoinGecko's «no such asset» is kept, ms: an asset it learns later is found again. */
const NOT_FOUND_MS = 10 * 60_000;

/** Phoenix's own symbol of a rule's market: the rule writes `SOL-PERP`, Phoenix's candles answer to `SOL`. */
export const phoenixSymbol = (market: string): string => market.replace(/-PERP$/, "");

/**
 * What a source said: `ok` with its answer — the point, or null when it answered that there is none — or not `ok` when
 * it did not answer at all (a refusal, a limit, a timeout). Only an answer of «none» can make a verdict final.
 */
export type SourceRead<T> = Readonly<{ ok: true; value: T | null }> | Readonly<{ ok: false }>;
const DOWN = { ok: false } as const;

/** Phoenix's mark bar that closes at `at`, as Phoenix answered. */
export async function markBarRead(market: string, at: number): Promise<SourceRead<MarkBar>> {
  const from = (at - 60 - 5 * 60) * 1000;
  const to = (at + 60) * 1000;
  const query = new URLSearchParams({ timeframe: "1m", from: String(from), to: String(to), limit: "10", includePartial: "true" }).toString();
  const symbol = phoenixSymbol(market);
  const read = await getJson(`/v1/candles_v2/${encodeURIComponent(symbol)}?${query}`).catch(() => ({ ok: false as const }));
  /* Any refusal — a 404 included, which a CDN or a moved route gives as readily as the API — is a silence, not «no bar». */
  if (!read.ok) return DOWN;
  return { ok: true, value: barAt(candlesFrom(read.value, symbol, "1m", Date.now()).mark, at) };
}

/** Phoenix's mark bar that closes at `at`; null — not there (yet), or Phoenix did not answer. */
export async function readMarkBar(market: string, at: number): Promise<MarkBar | null> {
  const read = await markBarRead(market, at);
  return read.ok ? read.value : null;
}

/** The asset's CoinGecko id, as CoinGecko answered: null — it does not know the asset. A non-answer is not kept. */
export async function coingeckoIdRead(asset: string): Promise<SourceRead<string>> {
  const known = KNOWN_IDS[asset];
  if (known) return { ok: true, value: known };
  const found = FOUND.get(asset);
  if (found && (found.id !== null || Date.now() - found.at < NOT_FOUND_MS)) return { ok: true, value: found.id };
  const read = await coingeckoGet(`/search?query=${encodeURIComponent(asset)}`, { priority: "collect" }).catch(() => ({ ok: false as const }));
  if (!read.ok) return DOWN;
  const coins = ((read as { body: unknown }).body as { coins?: { id?: unknown; symbol?: unknown; market_cap_rank?: unknown }[] }).coins ?? [];
  const exact = coins
    .filter((coin) => typeof coin.id === "string" && typeof coin.symbol === "string" && coin.symbol.toUpperCase() === asset)
    .sort((a, b) => (typeof a.market_cap_rank === "number" ? a.market_cap_rank : 1e9) - (typeof b.market_cap_rank === "number" ? b.market_cap_rank : 1e9));
  const id = (exact[0]?.id as string | undefined) ?? null;
  FOUND.set(asset, { id, at: Date.now() });
  return { ok: true, value: id };
}

/** The asset's CoinGecko id; null — CoinGecko does not know it, or did not answer. */
export async function coingeckoIdOf(asset: string): Promise<string | null> {
  const read = await coingeckoIdRead(asset);
  return read.ok ? read.value : null;
}

/** CoinGecko's price of the asset nearest `at`, as CoinGecko answered. */
export async function checkRead(asset: string, at: number): Promise<SourceRead<number>> {
  const id = await coingeckoIdRead(asset);
  if (!id.ok) return DOWN;
  if (!id.value) return { ok: true, value: null };
  const read = await coingeckoGet(`/coins/${encodeURIComponent(id.value)}/market_chart/range?vs_currency=usd&from=${at - 2 * CHECK_WINDOW_SECONDS}&to=${at + 2 * CHECK_WINDOW_SECONDS}`, { priority: "collect" }).catch(() => ({ ok: false as const }));
  if (!read.ok) return DOWN;
  const prices = ((read as { body: unknown }).body as { prices?: unknown }).prices;
  const points = Array.isArray(prices) ? prices.filter((p): p is CheckPoint => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number") : [];
  return { ok: true, value: checkAt(points, at) };
}

/** CoinGecko's price of the asset nearest `at`; null — no point in the window (yet), or CoinGecko did not answer. */
export async function readCheck(asset: string, at: number): Promise<number | null> {
  const read = await checkRead(asset, at);
  return read.ok ? read.value : null;
}

export type JudgeRead = Readonly<{
  bar?: typeof markBarRead;
  check?: typeof checkRead;
  graduation?: (rule: GraduatedRule) => Promise<SourceRead<GraduationChainFact>>;
  connection?: Connection;
  untilMs?: number;
}>;

/** The verdict on a rule now, from its authoritative source(s). A source that did not answer keeps the verdict waiting, however late. */
export async function judgeRule(rule: Rule, now: number = Math.floor(Date.now() / 1000), read: JudgeRead = {}): Promise<Verdict> {
  if (isGraduatedRule(rule)) {
    if (now < rule.at + 60) return gradVerdictOf(rule, { fact: null, now });
    const grad = await (read.graduation ?? ((r: GraduatedRule) => readGraduation(r, read.connection, read.untilMs ? { untilMs: read.untilMs } : {})))(rule);
    return gradVerdictOf(rule, { fact: grad.ok ? grad.value : null, now, ...(grad.ok ? {} : { down: true }) });
  }
  if (now < rule.at + 60) return verdictOf(rule, { bar: null, check: null, now });
  const [bar, check] = await Promise.all([(read.bar ?? markBarRead)(rule.market, rule.at), (read.check ?? checkRead)(rule.asset, rule.at)]);
  return verdictOf(rule, { bar: bar.ok ? bar.value : null, check: check.ok ? check.value : null, now, ...(bar.ok ? {} : { barDown: true }), ...(check.ok ? {} : { checkDown: true }) });
}
