/**
 * A result's rule — written down before a pari starts, so anyone can check the result against it.
 *
 * The rule is one JSON object; its canonical text (keys in alphabetical order at every level, no spaces, no line
 * breaks, UTF-8) is what its hash is taken of, so the same content always gives the same hash whoever writes it.
 *
 * The moment that decides is in the rule itself: `at`, a whole minute in unix seconds. The vault's name carries the same
 * minute for people (`… @ 08 Dec 16:00 UTC`), and the creation's memo carries the hash over the rule with it — so the
 * judge takes the minute from the rule, never from the market's end. The program fixes `market_end_ts` when the creation
 * lands, a few seconds after the ticket was built; the engine sets it before `at` by more than any landing takes, so
 * when the transaction lands never moves the bar that decides.
 *
 * Version 1 knows two kinds of rule:
 * - **A price against a threshold** (`price_above`, `price_below`): «Yes» when the price is strictly above (or below)
 *   `threshold`; equal is «No». `source: "phoenix_mark"` with `pick: "close_at"` — the close of the one-minute bar of
 *   the mark price of `market` on Phoenix whose close time is `at` (the bar from `at − 60` to `at`), checked against a
 *   second source (`coingecko`) that must agree on the side and stay within `max_gap_bps`; otherwise `no_result: "void"`.
 * - **A coin graduating from its bonding curve by a deadline** (`graduated_by`): «Yes» when the coin's
 *   Meteora DBC bonding curve (`curve`, for `mint`) migrates to its graduated Meteora pool in a finalized on-chain
 *   transaction with `blockTime <= at`; «No» when it has not migrated by `at` (or migrated strictly after `at`).
 *   We intentionally never offer «coin price at time T» on a new coin — a single pool's price is cheap to move, while
 *   filling a bonding curve to graduation takes real money.
 *
 * Pure: no hashing here (`hash.ts`), so a screen may import the words and the types.
 */

export const RULE_VERSION = 1;
export const PRICE_RULE_KINDS = ["price_above", "price_below"] as const;
export type PriceRuleKind = (typeof PRICE_RULE_KINDS)[number];
export const RULE_KINDS = ["price_above", "price_below", "graduated_by"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

export type PriceRule = Readonly<{
  v: 1;
  kind: PriceRuleKind;
  /** The asset whose price decides, by its ticker: `SOL`. */
  asset: string;
  /** The Phoenix market whose mark price is read: `SOL-PERP`. */
  market: string;
  /** The threshold in US dollars, as a decimal string with its own digits: `"75.00"`. */
  threshold: string;
  source: "phoenix_mark";
  /** The close of the bar whose close time is `at`. */
  pick: "close_at";
  /** The minute that decides: unix seconds, a whole minute. */
  at: number;
  /** The bar's length, seconds. */
  bar_s: 60;
  check: Readonly<{ source: "coingecko"; same_side: true; max_gap_bps: number }>;
  no_result: "void";
}>;

export type GraduatedRule = Readonly<{
  v: 1;
  kind: "graduated_by";
  /** The coin's ticker: `KITE`. */
  asset: string;
  /** The coin's mint address on Solana. */
  mint: string;
  /** The coin's Meteora DBC bonding curve address (`VirtualPool`). */
  curve: string;
  source: "meteora_dbc";
  /** The deadline minute: unix seconds, a whole minute. A migration tx with `blockTime <= at` wins «Yes». */
  at: number;
  no_result: "void";
}>;

export type Rule = PriceRule | GraduatedRule;

export const isPriceRule = (rule: Rule): rule is PriceRule => rule.kind === "price_above" || rule.kind === "price_below";
export const isGraduatedRule = (rule: Rule): rule is GraduatedRule => rule.kind === "graduated_by";

/** The second source's tolerance in version 1: two percent. */
export const DEFAULT_MAX_GAP_BPS = 200;

const TICKER = /^[A-Z0-9]{1,10}$/;
const PHOENIX_MARKET = /^[A-Z0-9]{1,10}-PERP$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TX_SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
/** A price in dollars: digits, an optional point and up to eight decimals, no sign, no exponent. */
const PRICE = /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/;

/** Whether a moment is a positive unix timestamp in seconds. */
const wholeSecond = (at: unknown): at is number => typeof at === "number" && Number.isSafeInteger(at) && at > 0;
/** Whether a moment is a whole minute a rule may name: a positive safe integer of seconds divisible by 60. */
const wholeMinute = (at: unknown): at is number => wholeSecond(at) && at % 60 === 0;

/** A price rule of version 1 with its fixed parts. */
export function priceRule(input: Readonly<{ asset: string; kind: PriceRuleKind; threshold: string; at: number; market?: string; maxGapBps?: number }>): PriceRule {
  return {
    v: 1,
    kind: input.kind,
    asset: input.asset,
    market: input.market ?? `${input.asset}-PERP`,
    threshold: input.threshold,
    source: "phoenix_mark",
    pick: "close_at",
    at: input.at,
    bar_s: 60,
    check: { source: "coingecko", same_side: true, max_gap_bps: input.maxGapBps ?? DEFAULT_MAX_GAP_BPS },
    no_result: "void",
  };
}

/** A curve-graduation rule of version 1 with its fixed parts. */
export function graduatedRule(input: Readonly<{ asset: string; mint: string; curve: string; at: number }>): GraduatedRule {
  return {
    v: 1,
    kind: "graduated_by",
    asset: input.asset,
    mint: input.mint,
    curve: input.curve,
    source: "meteora_dbc",
    at: input.at,
    no_result: "void",
  };
}

/**
 * A rule read strictly from JSON: every key of version 1 present with its allowed value, and nothing else. Null when
 * anything is missing, extra or malformed — such a rule has no hash Ryntra writes.
 */
export function readRule(value: unknown): Rule | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(",");
  if (v.kind === "graduated_by") {
    if (keys !== "asset,at,curve,kind,mint,no_result,source,v") return null;
    if (v.v !== RULE_VERSION || v.source !== "meteora_dbc" || !wholeMinute(v.at) || v.no_result !== "void") return null;
    if (typeof v.asset !== "string" || !TICKER.test(v.asset)) return null;
    if (typeof v.mint !== "string" || !ADDRESS.test(v.mint)) return null;
    if (typeof v.curve !== "string" || !ADDRESS.test(v.curve) || v.mint === v.curve) return null;
    return graduatedRule({ asset: v.asset, mint: v.mint, curve: v.curve, at: v.at });
  }
  if (keys !== "asset,at,bar_s,check,kind,market,no_result,pick,source,threshold,v") return null;
  if (v.v !== RULE_VERSION || !PRICE_RULE_KINDS.includes(v.kind as PriceRuleKind)) return null;
  if (typeof v.asset !== "string" || !TICKER.test(v.asset)) return null;
  if (typeof v.market !== "string" || !PHOENIX_MARKET.test(v.market)) return null;
  if (typeof v.threshold !== "string" || !PRICE.test(v.threshold) || Number(v.threshold) <= 0) return null;
  if (v.source !== "phoenix_mark" || v.pick !== "close_at" || !wholeMinute(v.at) || v.bar_s !== 60 || v.no_result !== "void") return null;
  const check = v.check;
  if (typeof check !== "object" || check === null || Array.isArray(check)) return null;
  const c = check as Record<string, unknown>;
  if (Object.keys(c).sort().join(",") !== "max_gap_bps,same_side,source") return null;
  if (c.source !== "coingecko" || c.same_side !== true || typeof c.max_gap_bps !== "number" || !Number.isInteger(c.max_gap_bps) || c.max_gap_bps < 0 || c.max_gap_bps > 10_000) return null;
  return priceRule({ asset: v.asset, kind: v.kind as PriceRuleKind, threshold: v.threshold, at: v.at, market: v.market, maxGapBps: c.max_gap_bps });
}

/* ------------------------------------------------------------------ the canonical text */

/**
 * The canonical JSON of a value: object keys sorted by their UTF-16 code units at every level, arrays in their order,
 * no whitespace. Strings are escaped as `JSON.stringify` escapes them (the same for everyone); integers only — a number
 * that is not a safe integer is refused, so no float's printing can make two texts of one rule.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new RangeError("the canonical text takes integers only");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new TypeError(`the canonical text takes no ${typeof value}`);
}

/** A rule's canonical text — what its hash is taken of. */
export const ruleText = (rule: Rule): string => canonicalJson(rule);

/* ------------------------------------------------------------------ the memo lines */

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * A person's pari with Ryntra's judge:
 * - price rule: `ryntra:pari:1|h=<hash>`
 * - curve-graduation rule: `ryntra:pari:1|h=<hash>|m=<mint>|c=<curve>` (so the rule is reconstructed from chain alone).
 */
export function pariMemo(hash: string, extra?: Readonly<{ mint: string; curve: string }>): string {
  if (!HEX64.test(hash)) throw new RangeError("a rule's hash is 64 lowercase hex digits");
  if (!extra) return `ryntra:pari:1|h=${hash}`;
  if (!ADDRESS.test(extra.mint) || !ADDRESS.test(extra.curve) || extra.mint === extra.curve) {
    throw new RangeError("a graduation pari carries distinct base58 mint and curve addresses");
  }
  return `ryntra:pari:1|h=${hash}|m=${extra.mint}|c=${extra.curve}`;
}

/** The agent's call: `ryntra:call:1|n=<number>|p=<chance, bps>|h=<hash>`. */
export function callMemo(n: number, chanceBps: number, hash: string): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("a call's number is a positive integer");
  if (!Number.isInteger(chanceBps) || chanceBps < 0 || chanceBps > 10_000) throw new RangeError("a chance is 0–10000 bps");
  if (!HEX64.test(hash)) throw new RangeError("a rule's hash is 64 lowercase hex digits");
  return `ryntra:call:1|n=${n}|p=${chanceBps}|h=${hash}`;
}

/** The judge's result for a price rule: `ryntra:result:1|[n=<number>|]price=<close>|bar=<unix close of the bar>|chk=<second source>`. */
export function resultMemo(input: Readonly<{ n?: number | null; price: string; bar: number; check: string }>): string {
  if (!PRICE.test(input.price) || !PRICE.test(input.check)) throw new RangeError("a price is a plain decimal");
  if (!Number.isSafeInteger(input.bar) || input.bar <= 0) throw new RangeError("a bar's close is unix seconds");
  const n = input.n === null || input.n === undefined ? "" : `n=${input.n}|`;
  return `ryntra:result:1|${n}price=${input.price}|bar=${input.bar}|chk=${input.check}`;
}

/**
 * The judge's result for a curve-graduation rule:
 * - graduated by deadline: `ryntra:result:1|grad=1|at=<blockTime>|tx=<sig>`
 * - not graduated by deadline: `ryntra:result:1|grad=0|by=<rule.at>`
 * - graduated strictly after deadline: `ryntra:result:1|grad=0|by=<rule.at>|at=<blockTime>|tx=<sig>`
 */
export function gradResultMemo(
  input: Readonly<{ grad: true; at: number; tx: string }> | Readonly<{ grad: false; by: number; at?: number | null; tx?: string | null }>,
): string {
  if (input.grad) {
    if (!wholeSecond(input.at)) throw new RangeError("a graduation time is unix seconds");
    if (!TX_SIG.test(input.tx)) throw new RangeError("a graduation transaction is a base58 signature");
    return `ryntra:result:1|grad=1|at=${input.at}|tx=${input.tx}`;
  }
  if (!wholeMinute(input.by)) throw new RangeError("a graduation deadline is a whole minute in unix seconds");
  const hasLate = input.at !== undefined && input.at !== null;
  const hasTx = input.tx !== undefined && input.tx !== null;
  if (hasLate !== hasTx) throw new RangeError("a late graduation names both its time and its transaction");
  if (hasLate && hasTx) {
    if (!wholeSecond(input.at) || input.at <= input.by) throw new RangeError("a late graduation time must be strictly after the deadline");
    if (!TX_SIG.test(input.tx as string)) throw new RangeError("a graduation transaction is a base58 signature");
    return `ryntra:result:1|grad=0|by=${input.by}|at=${input.at}|tx=${input.tx}`;
  }
  return `ryntra:result:1|grad=0|by=${input.by}`;
}

export type ReadMemo =
  | Readonly<{ kind: "pari"; hash: string; mint?: string; curve?: string }>
  | Readonly<{ kind: "call"; n: number; chanceBps: number; hash: string }>
  | Readonly<{ kind: "result"; n: number | null; price: string; bar: number; check: string }>
  | Readonly<{ kind: "grad_result"; grad: true; at: number; tx: string }>
  | Readonly<{ kind: "grad_result"; grad: false; by: number; at: number | null; tx: string | null }>;

/** One of Ryntra's memo lines read back; null for any other text. */
export function readMemo(text: string): ReadMemo | null {
  let m = /^ryntra:pari:1\|h=([0-9a-f]{64})(?:\|m=([1-9A-HJ-NP-Za-km-z]{32,44})\|c=([1-9A-HJ-NP-Za-km-z]{32,44}))?$/.exec(text);
  if (m) {
    if (m[2] && m[3]) return m[2] !== m[3] ? { kind: "pari", hash: m[1]!, mint: m[2], curve: m[3] } : null;
    return { kind: "pari", hash: m[1]! };
  }
  m = /^ryntra:call:1\|n=([1-9]\d{0,15})\|p=(\d{1,5})\|h=([0-9a-f]{64})$/.exec(text);
  if (m) {
    const n = Number(m[1]);
    const chanceBps = Number(m[2]);
    return Number.isSafeInteger(n) && chanceBps <= 10_000 ? { kind: "call", n, chanceBps, hash: m[3]! } : null;
  }
  m = /^ryntra:result:1\|(?:n=([1-9]\d{0,15})\|)?price=([0-9.]+)\|bar=([1-9]\d{0,15})\|chk=([0-9.]+)$/.exec(text);
  if (m && PRICE.test(m[2]!) && PRICE.test(m[4]!)) return { kind: "result", n: m[1] ? Number(m[1]) : null, price: m[2]!, bar: Number(m[3]), check: m[4]! };
  m = /^ryntra:result:1\|grad=1\|at=([1-9]\d{0,15})\|tx=([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(text);
  if (m) {
    const at = Number(m[1]);
    return wholeSecond(at) ? { kind: "grad_result", grad: true, at, tx: m[2]! } : null;
  }
  m = /^ryntra:result:1\|grad=0\|by=([1-9]\d{0,15})(?:\|at=([1-9]\d{0,15})\|tx=([1-9A-HJ-NP-Za-km-z]{64,90}))?$/.exec(text);
  if (m) {
    const by = Number(m[1]);
    if (!wholeMinute(by)) return null;
    if (m[2] && m[3]) {
      const at = Number(m[2]);
      return wholeSecond(at) && at > by ? { kind: "grad_result", grad: false, by, at, tx: m[3] } : null;
    }
    return { kind: "grad_result", grad: false, by, at: null, tx: null };
  }
  return null;
}

/* ------------------------------------------------------------------ the vault's name */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The vault's on-chain name for a rule: Latin only (<= 64 bytes), the rule's minute in UTC:
 * - price: `SOL > 75.00 USD @ 08 Dec 16:00 UTC`
 * - graduation: `KITE graduates @ 08 Dec 16:00 UTC`
 * The text a person reads is kept off chain.
 */
export function ruleName(rule: Rule): string {
  const at = new Date(rule.at * 1000);
  const stamp = `${pad(at.getUTCDate())} ${MONTHS[at.getUTCMonth()]} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC`;
  if (isGraduatedRule(rule)) return `${rule.asset} graduates @ ${stamp}`;
  const sign = rule.kind === "price_above" ? ">" : "<";
  return `${rule.asset} ${sign} ${rule.threshold} USD @ ${stamp}`;
}

const NAME = /^([A-Z0-9]{1,10}) ([<>]) ((?:0|[1-9]\d{0,11})(?:\.\d{1,8})?) USD @ (\d{2}) ([A-Z][a-z]{2}) (\d{2}):(\d{2}) UTC$/;
const GRAD_NAME = /^([A-Z0-9]{1,10}) graduates @ (\d{2}) ([A-Z][a-z]{2}) (\d{2}):(\d{2}) UTC$/;

function minuteCandidates(dayText: string, monthText: string, hoursText: string, minutesText: string, nearTs: number): number[] {
  const month = MONTHS.indexOf(monthText as (typeof MONTHS)[number]);
  const [day, hours, minutes] = [Number(dayText), Number(hoursText), Number(minutesText)];
  if (month < 0 || day < 1 || day > 31 || hours > 23 || minutes > 59) return [];
  const year = new Date(nearTs * 1000).getUTCFullYear();
  const out: number[] = [];
  for (const y of [year - 1, year, year + 1]) {
    const at = Date.UTC(y, month, day, hours, minutes) / 1000;
    if (new Date(at * 1000).getUTCDate() !== day) continue;
    out.push(at);
  }
  return out;
}

/**
 * The price rules a vault's name can stand for, with version 1's fixed parts — candidates, which `hash.ts` holds to the
 * hash the creation's memo carries. The name has no year, so there is one candidate for each year around `nearTs`
 * (the year before, its own, the next) in which its day exists; the memo's hash picks the one. Empty when the name is
 * not one Ryntra writes.
 */
export function rulesFromName(name: string, nearTs: number): PriceRule[] {
  const m = NAME.exec(name);
  if (!m) return [];
  return minuteCandidates(m[4]!, m[5]!, m[6]!, m[7]!, nearTs).map((at) =>
    priceRule({ asset: m[1]!, kind: m[2] === ">" ? "price_above" : "price_below", threshold: m[3]!, at }),
  );
}

/**
 * The curve-graduation rules a vault's name and creation memo's mint/curve can stand for around `nearTs`.
 * Empty when the name or addresses are not ones Ryntra writes.
 */
export function graduatedRulesFromName(name: string, mint: string, curve: string, nearTs: number): GraduatedRule[] {
  if (!ADDRESS.test(mint) || !ADDRESS.test(curve) || mint === curve) return [];
  const m = GRAD_NAME.exec(name);
  if (!m) return [];
  return minuteCandidates(m[2]!, m[3]!, m[4]!, m[5]!, nearTs).map((at) => graduatedRule({ asset: m[1]!, mint, curve, at }));
}

/** How long after a market's end its rule's minute may come for Ryntra's judge, seconds: the engine leaves three minutes; ten is the room. */
export const DECIDING_ROOM_SECONDS = 600;

/**
 * Whether Ryntra's judge reads a rule for a market that ends at `marketEndTs`: the rule's minute comes no earlier than
 * the market's end — a market still trading when its outcome is read is not one the judge decides — and at most
 * `DECIDING_ROOM_SECONDS` after it.
 */
export function judgeReads(rule: Rule, marketEndTs: number): boolean {
  return rule.at >= marketEndTs && rule.at - marketEndTs <= DECIDING_ROOM_SECONDS;
}

/** Which side a price rule names for a price, before the second source is heard: strictly above (or below) is «Yes». */
export function sideFor(rule: PriceRule, price: string): "yes" | "no" {
  const [whole, part = ""] = price.split(".");
  const [tw, tp = ""] = rule.threshold.split(".");
  const digits = Math.max(part.length, tp.length);
  const a = BigInt(`${whole}${part.padEnd(digits, "0")}`);
  const b = BigInt(`${tw}${tp.padEnd(digits, "0")}`);
  if (rule.kind === "price_above") return a > b ? "yes" : "no";
  return a < b ? "yes" : "no";
}
