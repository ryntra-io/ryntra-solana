/**
 * A futures agent said to the agent's line: «торгуй SOL-PERP на 50
 * USDC з плечем 3, стоп −5 %», «trade SOL perp with 100 at 5x for a week», «веди лонг BTC на 200 з плечем 2». A verb that
 * hands the trading to the agent, and a perpetual's mark — «-PERP», «perp», «ф'ючерс», a leverage or a side. The line
 * opens the agent's budget ticket with these numbers; nothing here signs — her one approval does, on the ticket.
 *
 * The money, the leverage, the stop, the take and the market are read by the Futures shelf's own reader
 * (`../../futures/say.ts`), so «on 50 at 3x, stop 5%» means the same on both screens. A side not said is the agent's own
 * choice: the day's. «Торгуй на 1 SOL на день» — no perpetual's mark — stays the spot agent's. Pure.
 */

import { readPerp } from '../../futures/say.ts';

export type FuturesAgentSide = 'long' | 'short' | 'auto';

export type FuturesAgentSay = Readonly<{
  symbol: string;
  /** Dollars she puts in, as plain text («50»); null — not said. */
  usd: string | null;
  leverage: number | null;
  stopPercent: number | null;
  takePercent: number | null;
  side: FuturesAgentSide;
  /** The term in days; null — the ticket's own. */
  days: number | null;
  /** Optional explicit term in seconds (e.g. «за годину», «over 4h»). */
  termSeconds?: number | null;
  /** TWAP parameters when the sentence asks for time-sliced execution. */
  twap?: Readonly<{
    slices: number | null;
    intervalSeconds: number | null;
    priceLimitUsd: string | null;
  }> | null;
}>;

/** Words that hand the trading to the agent. */
const AGENT_VERB = /(?<![\p{L}\p{N}])(?:торгуй\p{L}*|торгува\p{L}*|поторгуй\p{L}*|веди|ведіть|агент\p{L}*|trade|trading|run|agent)(?![\p{L}\p{N}])/iu;
/** Words that explicitly ask for a TWAP perpetuals agent. */
const TWAP_MARK = /(?<![\p{L}\p{N}])(?:twap|частин\p{L}*|по\s+частин\p{L}*|slices?)(?![\p{L}\p{N}])/iu;
const TWAP_MARK_ALL = /(?<![\p{L}\p{N}])(?:twap|частин\p{L}*|по\s+частин\p{L}*|slices?)(?![\p{L}\p{N}])/giu;
/** A perpetual's mark: its name, its leverage, its side. */
const PERP_MARK = /(?:-perp|(?<![\p{L}])perps?(?![\p{L}])|(?<![\p{L}])перп\p{L}*|ф['’]?ючерс\p{L}*|фючерс\p{L}*|futures|плеч\p{L}*|leverage|(?<![\p{L}\p{N}.,])\d{1,3}\s*[xх×](?![\p{L}\p{N}])|(?<![\p{L}])[xх×]\s*\d{1,3}|лонг\p{L}*|шорт\p{L}*|(?<![\p{L}])long(?![\p{L}])|(?<![\p{L}])short(?![\p{L}]))/iu;
const SIDE = /(?<![\p{L}\p{N}])(long|лонг\p{L}*|short|шорт\p{L}*)(?![\p{L}\p{N}])/iu;

/** «на тиждень», «на 7 днів», «for a week», «for 3 days», «на місяць»: the term in days. */
const TERM: readonly Readonly<{ rule: RegExp; days: (hit: RegExpExecArray) => number }>[] = [
  { rule: /(?<![\p{L}\p{N}])(?:на|for|за|over)\s+(\d{1,4})\s*(?:дн\p{L}*|день|доб\p{L}*|days?|d)(?![\p{L}])/iu, days: (hit) => Number(hit[1]) },
  { rule: /(?<![\p{L}\p{N}])(?:на|for|за|over)\s+(\d{1,3})\s*(?:тиж\p{L}*|weeks?|w)(?![\p{L}])/iu, days: (hit) => Number(hit[1]) * 7 },
  { rule: /(?<![\p{L}\p{N}])(?:на|for)\s+(?:a\s+|one\s+|один\s+)?(?:тиждень|week)(?![\p{L}])/iu, days: () => 7 },
  { rule: /(?<![\p{L}\p{N}])(?:на|for)\s+(?:a\s+|one\s+|один\s+)?(?:місяць|month)(?![\p{L}])/iu, days: () => 30 },
  { rule: /(?<![\p{L}\p{N}])(?:на|for)\s+(?:a\s+|one\s+|один\s+)?(?:день|day|добу)(?![\p{L}])/iu, days: () => 1 },
];

/** Short durations in hours/minutes: «за годину», «за 4 години», «over 2h», «for 30m». */
const TERM_SECONDS: readonly Readonly<{ rule: RegExp; seconds: (hit: RegExpExecArray) => number }>[] = [
  { rule: /(?<![\p{L}\p{N}])(?:за|на|for|over)\s+(\d{1,3})\s*(?:год\p{L}*|hours?|hrs?|h)(?![\p{L}])/iu, seconds: (hit) => Number(hit[1]) * 3_600 },
  { rule: /(?<![\p{L}\p{N}])(?:за|на|for|over)\s+(?:a\s+|an\s+|one\s+|одну\s+)?(?:годину|годин|hour)(?![\p{L}])/iu, seconds: () => 3_600 },
  { rule: /(?<![\p{L}\p{N}])(?:за|на|for|over)\s+(\d{1,3})\s*(?:хв\p{L}*|mins?|minutes?|m)(?![\p{L}])/iu, seconds: (hit) => Number(hit[1]) * 60 },
];

const TWAP_STEP = /(?<![\p{L}\p{N}])(?:кожн\p{L}*|крок\p{L}*|every|step)\s+(\d{1,3})\s*(хв\p{L}*|mins?|minutes?|m|год\p{L}*|hours?|hrs?|h)(?![\p{L}])/iu;
const TWAP_SLICES = /(?<![\p{L}\p{N}])(\d{1,4})\s*(?:частин\p{L}*|ордер\p{L}*|slices?|parts?)(?![\p{L}])/iu;
const TWAP_LIMIT = /(?<![\p{L}\p{N}])(?:ліміт\p{L}*|не\s+дорожче|не\s+нижче|не\s+дешевше|limit|cap|under|below|above|min\s+price|max\s+price)\s*\$?\s*(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}])/iu;

/** What the sentence says to the futures agent, or null when it is not a job for it. */
export function readFuturesAgent(sentence: string): FuturesAgentSay | null {
  let text = ` ${sentence.normalize('NFC').trim()} `;
  if (!text.trim() || /\?\s*$/u.test(text)) return null;
  const verb = AGENT_VERB.exec(text);
  const twapHit = TWAP_MARK.exec(text);
  if ((!verb && !twapHit) || !PERP_MARK.test(text)) return null;
  if (verb) text = `${text.slice(0, verb.index)} ${text.slice(verb.index + verb[0].length)}`;

  let twap: FuturesAgentSay['twap'] = null;
  if (twapHit) {
    let slices: number | null = null;
    let intervalSeconds: number | null = null;
    let priceLimitUsd: string | null = null;
    const step = TWAP_STEP.exec(text);
    if (step) {
      const value = Number(step[1]);
      const isHours = /^(?:год|h)/iu.test(step[2]!);
      if (Number.isInteger(value) && value >= 1) intervalSeconds = value * (isHours ? 3_600 : 60);
      text = `${text.slice(0, step.index)} ${text.slice(step.index + step[0].length)}`;
    }
    const sl = TWAP_SLICES.exec(text);
    if (sl) {
      const value = Number(sl[1]);
      if (Number.isInteger(value) && value >= 2) slices = value;
      text = `${text.slice(0, sl.index)} ${text.slice(sl.index + sl[0].length)}`;
    }
    const lim = TWAP_LIMIT.exec(text);
    if (lim) {
      priceLimitUsd = lim[1]!.replace(',', '.');
      text = `${text.slice(0, lim.index)} ${text.slice(lim.index + lim[0].length)}`;
    }
    text = text.replace(TWAP_MARK_ALL, ' ');
    twap = { slices, intervalSeconds, priceLimitUsd };
  }

  let days: number | null = null;
  let termSeconds: number | null = null;
  for (const { rule, days: of } of TERM) {
    const hit = rule.exec(text);
    if (!hit) continue;
    const value = of(hit);
    if (Number.isInteger(value) && value >= 1 && value <= 3650) days = value;
    text = `${text.slice(0, hit.index)} ${text.slice(hit.index + hit[0].length)}`;
    break;
  }
  if (days === null) {
    for (const { rule, seconds: of } of TERM_SECONDS) {
      const hit = rule.exec(text);
      if (!hit) continue;
      const value = of(hit);
      if (Number.isInteger(value) && value >= 60) termSeconds = value;
      text = `${text.slice(0, hit.index)} ${text.slice(hit.index + hit[0].length)}`;
      break;
    }
  }
  const effectiveTermSec = termSeconds ?? (days !== null ? days * 86_400 : null);
  if (twap && twap.slices === null && twap.intervalSeconds !== null && effectiveTermSec !== null) {
    const inferred = Math.floor(effectiveTermSec / twap.intervalSeconds);
    if (inferred >= 2) twap = { ...twap, slices: inferred };
  }

  /* «SOL-PERP» is the market SOL; «perp», «ф'ючерси» say only that it is one. */
  text = text.replace(/-perp(?![\p{L}])/giu, ' ').replace(/(?<![\p{L}])(?:perps?|futures|перп\p{L}*|ф['’]?ючерс\p{L}*|фючерс\p{L}*)(?![\p{L}])/giu, ' ');
  const side = SIDE.exec(text);
  /* The Futures shelf's reader takes a side: with none said, it is handed one only to read the rest, and the agent chooses. */
  const perp = readPerp(side ? text : `long ${text}`, twap ? { anyMarket: true } : undefined);
  if (!perp) return null;
  let usd = perp.usd;
  if (twap && usd === null) {
    /* Allow bare USD amount after market in shorthand TWAP prompts while stripping all leverage/stop/take phrases. */
    const stripped = text
      .replace(/(?<![\p{L}\p{N}])(?:стоп(?:[-\s]?лос\p{L}*)?|stop(?:[-\s]?loss)?|sl)\s*(?:на\s*|at\s*)?[−–-]?\s*\d{1,2}(?:[.,]\d{1,2})?\s*(?:%|відсот\p{L}*|percent)?(?![\p{L}\p{N}])/giu, ' ')
      .replace(/(?<![\p{L}\p{N}])(?:тейк(?:[-\s]?профіт\p{L}*)?|take(?:[-\s]?profit)?|tp)\s*(?:на\s*|at\s*)?\+?\s*\d{1,2}(?:[.,]\d{1,2})?\s*(?:%|відсот\p{L}*|percent)?(?![\p{L}\p{N}])/giu, ' ')
      .replace(/(?<![\p{L}\p{N}])(?:плеч\p{L}*|leverage|lev)\s*(?:of\s*|в\s*)?[xх×]?\s*\d{1,3}(?!\p{N}|[.,]\p{N})/giu, ' ')
      .replace(/(?<![\p{L}\p{N}.,])\d{1,3}\s*(?:плеч\p{L}*|leverage)(?![\p{L}])/giu, ' ')
      .replace(/(?<![\p{L}\p{N}.,])\d{1,3}\s*[xх×](?![\p{L}\p{N}])/giu, ' ')
      .replace(/(?<![\p{L}\p{N}])[xх×]\s*\d{1,3}(?!\p{N}|[.,]\p{N})/giu, ' ')
      .replace(/\d{1,2}(?:[.,]\d{1,2})?\s*(?:%|відсот\p{L}*|percent)/giu, ' ');
    const bare = /(?<![\p{L}\p{N}.,\-−–])(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}])/u.exec(stripped);
    if (bare) {
      const cleaned = bare[1]!.replace(',', '.');
      if (Number(cleaned) > 0) usd = cleaned;
    }
  }
  return {
    symbol: perp.symbol,
    usd,
    leverage: perp.leverage,
    stopPercent: perp.stopPercent ?? null,
    takePercent: perp.takePercent ?? null,
    side: side ? perp.side : 'auto',
    days,
    ...(termSeconds !== null ? { termSeconds } : {}),
    ...(twap ? { twap } : {}),
  };
}

/** The ticket's address on the Agents shelf, with the sentence it reads. */
export const futuresAgentHref = (sentence: string): string => `/agent?ai=futures&said=${encodeURIComponent(sentence.trim())}`;
