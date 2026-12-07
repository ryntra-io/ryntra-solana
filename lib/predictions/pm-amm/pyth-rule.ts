/**
 * The words of a rule Ryntra resolves a price market by: a Pyth price feed's last price at or before a moment, against a
 * threshold. The template of the markets on record (`catalog.ts`) only; the day's ladder resolves by Phoenix's mark price
 * and has its own template (`phoenix-rule.ts`).
 */

export const PYTH_SOL_USD = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
export const PYTH_BTC_USD = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
export const PYTH_ETH_USD = "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace";
export const PYTH_JUP_USD = "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996";
export const PYTH_MET_USD = "0292e0f405bcd4a496d34e48307f6787349ad2bcd8505c3d3a9f77d81a67a682";

export const PYTH_SOURCE = "Pyth Benchmarks, https://benchmarks.pyth.network";

/** `at` — «2026-12-08 18:00:00 UTC»; `threshold` — «$60.00». */
export const pythRule = (pair: string, feed: string, at: string, threshold: string): string =>
  `Yes if the Pyth ${pair} price (feed ${feed.slice(0, 6)}…${feed.slice(-4)}) last published at or before ${at} is above ${threshold}; otherwise No.`;

/** Every feed a rule of this template may name, by its full id. */
export const PYTH_FEEDS: readonly Readonly<{ pair: string; feed: string }>[] = [
  { pair: "SOL/USD", feed: PYTH_SOL_USD },
  { pair: "BTC/USD", feed: PYTH_BTC_USD },
  { pair: "ETH/USD", feed: PYTH_ETH_USD },
  { pair: "JUP/USD", feed: PYTH_JUP_USD },
  { pair: "MET/USD", feed: PYTH_MET_USD },
];

/** A rule of this template, read back: the feed it names, the moment, the threshold. */
export type PythRuleTerms = Readonly<{ pair: string; feed: string; atSeconds: number; threshold: number; thresholdText: string }>;

const RULE = /^Yes if the Pyth ([A-Z]{2,6}\/USD) price \(feed ([0-9a-f]{6})…([0-9a-f]{4})\) last published at or before (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) UTC is above (\$[\d,]+(?:\.\d+)?); otherwise No\.$/;

/**
 * The terms of a rule `pythRule` wrote — null for any other wording, a feed off the list, or a pair that is not the
 * feed's. The rule is read word for word: the pair, the feed, the moment and the threshold are exactly what the market
 * carries in its memo.
 */
export function readPythRule(rule: string): PythRuleTerms | null {
  const match = RULE.exec(rule);
  if (!match) return null;
  const [, pair, head, tail, y, mo, d, h, mi, s, thresholdText] = match;
  const known = PYTH_FEEDS.find((f) => f.feed.startsWith(head!) && f.feed.endsWith(tail!));
  if (!known || known.pair !== pair) return null;
  const atMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const at = new Date(atMs);
  if (at.getUTCFullYear() !== Number(y) || at.getUTCMonth() !== Number(mo) - 1 || at.getUTCDate() !== Number(d)) return null;
  const threshold = Number(thresholdText!.slice(1).replace(/,/g, ""));
  if (!(threshold > 0) || !Number.isFinite(threshold)) return null;
  if (pythRule(pair!, known.feed, `${y}-${mo}-${d} ${h}:${mi}:${s} UTC`, thresholdText!) !== rule) return null;
  return { pair: pair!, feed: known.feed, atSeconds: atMs / 1000, threshold, thresholdText: thresholdText! };
}
