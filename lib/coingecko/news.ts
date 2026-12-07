/**
 * News and insights from CoinGecko — types and parsing, no network. Both are served on the paid plan only
 * (`/news`, `/insights`); the keyless way answers neither, and the readers say `NEEDS_KEY` instead of an empty list.
 *
 * The answers were not seen keyless: the fields are read by the names CoinGecko's documents give, from the list or a
 * `{ data: [...] }` around it, and a field that is not there stays null.
 */

import { timeOf } from "./derivatives.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : null;
}

function listOf(body: unknown): readonly unknown[] | null {
  if (Array.isArray(body)) return body;
  if (isObject(body) && Array.isArray(body.data)) return body.data;
  return null;
}

const HTTP = /^https?:\/\//;

function linkOf(value: unknown): string | null {
  const link = text(value, 1_000);
  return link && HTTP.test(link) ? link : null;
}

function coinIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const id = typeof item === "string" ? text(item, 120) : isObject(item) ? text(item.id ?? item.coin_id, 120) : null;
    if (id) out.push(id);
  }
  return out;
}

export type NewsItem = Readonly<{
  title: string;
  url: string;
  image: string | null;
  source: string | null;
  publishedAt: number | null;
  /** The coins the piece is about, CoinGecko ids. */
  coins: readonly string[];
}>;

/** `/news`; null when the body is not a list of pieces. */
export function parseNews(body: unknown): readonly NewsItem[] | null {
  const list = listOf(body);
  if (!list) return null;
  const out: NewsItem[] = [];
  for (const raw of list) {
    if (!isObject(raw)) continue;
    const title = text(raw.title, 400);
    const url = linkOf(raw.url);
    if (!title || !url) continue;
    out.push({
      title,
      url,
      image: linkOf(raw.image ?? raw.thumb_2x ?? raw.thumb),
      source: text(raw.news_site ?? raw.source ?? raw.author, 120),
      publishedAt: timeOf(raw.published_at ?? raw.created_at ?? raw.updated_at),
      coins: coinIds(raw.related_coin_ids ?? raw.coins ?? raw.related_coins),
    });
  }
  return out;
}

export type Insight = Readonly<{
  /** The coin it is about, CoinGecko id; null when the answer does not say. */
  coinId: string | null;
  text: string;
  at: number | null;
}>;

/** `/insights` (optionally `?coin_id=`); null when the body is not a list of insights. */
export function parseInsights(body: unknown): readonly Insight[] | null {
  const list = listOf(body);
  if (!list) return null;
  const out: Insight[] = [];
  for (const raw of list) {
    if (!isObject(raw)) continue;
    const said = text(raw.insight ?? raw.summary ?? raw.text ?? raw.content ?? raw.description, 4_000);
    if (!said) continue;
    out.push({ coinId: text(raw.coin_id ?? raw.id, 120), text: said, at: timeOf(raw.created_at ?? raw.published_at ?? raw.timestamp ?? raw.date) });
  }
  return out;
}
