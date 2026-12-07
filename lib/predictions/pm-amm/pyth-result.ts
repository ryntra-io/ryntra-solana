/**
 * The result a Pyth price market proposes, read from Pyth's archive — pure: the answers of the archive in, a proposal or
 * the reason there is none out. The fetching is `pyth-archive.server.ts`.
 *
 * The rule (`pyth-rule.ts`) says: the price «last published at or before» the moment, against the threshold. Pyth's
 * archive answers a moment with the opposite: the earliest update published at or after it (`/v2/updates/price/{t}`
 * on Hermes and the same route on Benchmarks — «the earliest VAA … published since the given publish time», in Pyth's
 * own client). So the update the rule names is found from that answer:
 *
 * - the answer published exactly at the moment is the rule's update itself;
 * - otherwise the rule's update is the one before the answer: Pyth stamps every update with the publish time of the
 *   update before it (`metadata.prev_publish_time`), and the archive is asked again for exactly that time — the update
 *   it returns must carry exactly that publish time, or nothing is proposed.
 *
 * Pyth publishes several updates within one second, all with the same publish time, and «last published at or before»
 * the moment is the last of them. The archive's «at or after» answer gives only the first of a second, so once the
 * deciding second is proven, every update of it is read (the interval route with repeated stamps kept): a result is
 * proposed only when all of them give the same side, and the last one's price is shown.
 *
 * Nothing is proposed — the result is then named by hand — when the archive does not answer, asks for a key, or not in
 * time; when it gives no update at or before the moment; when that update is older than `PYTH_STALE_SECONDS` before the
 * moment; when the updates of the deciding second cannot be read, or give both sides; when a price equals the
 * threshold; or when the threshold lies between the second's updates and the next one after the moment, so a second's
 * doubt about the moment could change the result.
 */

/** The oldest the rule's update may be, seconds before the moment, for a proposal. */
export const PYTH_STALE_SECONDS = 60;

/**
 * How long after its moment a market's source is first asked, for both sources: before then the deciding second (or
 * bar) may still be filling in, and a half-read one could propose the wrong side.
 */
export const RESULT_SETTLE_SECONDS = 30;

/** One price update from the archive, in dollars. */
export type PythUpdate = Readonly<{
  feed: string;
  price: number;
  conf: number;
  publishTime: number;
  /** The publish time of the update before this one, as Pyth stamped it; null when the archive did not say. */
  prevPublishTime: number | null;
}>;

/**
 * What the archive answered around the moment: the first update of the deciding second (`at`), every update of that
 * second in the archive's order (`second` — null when that list did not read), and the next update after the moment.
 * `refused` — the archive was not read at all: no key (or the key was refused), not in time, or too early to ask.
 */
export type PythAround = Readonly<{
  at: PythUpdate | null;
  after: PythUpdate | null;
  second?: readonly PythUpdate[] | null;
  source: string | null;
  refused?: "key" | "timeout" | "early" | null;
}>;

export type PythNoProposal = "archive" | "key" | "timeout" | "early" | "late" | "stale" | "split" | "equal" | "straddle" | "rule";

export type PythProposal = Readonly<{
  kind: "pyth";
  /** The rule's terms, as the market carries them. */
  feed: string;
  atSeconds: number;
  threshold: number;
  /** The rule's update — the price, its publish time and how long before the moment it was published. */
  price: number | null;
  publishTime: number | null;
  ageSeconds: number | null;
  /** How many updates the archive holds in the deciding second; null when that list was not read. */
  inSecond: number | null;
  /** The next update after the moment, for the doubt check. */
  next: Readonly<{ price: number; publishTime: number }> | null;
  source: string | null;
  /** The proposed result; null — named by hand, for `reason`. */
  side: "yes" | "no" | null;
  reason: PythNoProposal | null;
}>;

const toNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return null;
};

/** A raw integer price with its exponent, in dollars — exact enough for any threshold the template writes. */
export function scaled(raw: string | number, expo: number): number | null {
  const text = String(raw);
  if (!/^-?\d+$/.test(text) || !Number.isInteger(expo) || expo > 0 || expo < -18) return null;
  const negative = text.startsWith("-");
  const digits = (negative ? text.slice(1) : text).padStart(-expo + 1, "0");
  const whole = expo === 0 ? digits : `${digits.slice(0, digits.length + expo)}.${digits.slice(digits.length + expo)}`;
  const value = Number(`${negative ? "-" : ""}${whole}`);
  return Number.isFinite(value) ? value : null;
}

/**
 * The feed's update in an archive answer: Hermes' `{ parsed: [...] }`, or a list of them. Null when the feed is not in
 * it, or its fields are not numbers.
 */
export function parsePythUpdate(body: unknown, feed: string): PythUpdate | null {
  const id = feedId(feed);
  const entry = entriesOf(body).find((e) => entryFeed(e) === id);
  return entry === undefined ? null : updateOf(entry);
}

/**
 * Every update in an interval answer of the archive (a list of `{ binary, parsed }`), in its order. Null — nothing to
 * rely on — when it holds no update, an update of another feed, or one whose fields are not numbers.
 */
export function parsePythUpdates(body: unknown, feed: string): readonly PythUpdate[] | null {
  const id = feedId(feed);
  const entries = entriesOf(body);
  if (entries.length === 0 || entries.some((e) => entryFeed(e) !== id)) return null;
  const updates = entries.map(updateOf);
  return updates.every((u): u is PythUpdate => u !== null) ? updates : null;
}

const feedId = (feed: string) => feed.toLowerCase().replace(/^0x/, "");

function entriesOf(body: unknown): unknown[] {
  const entries: unknown[] = [];
  const collect = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") {
      const parsed = (value as { parsed?: unknown }).parsed;
      if (Array.isArray(parsed)) entries.push(...parsed);
      else if ("price" in value && "id" in value) entries.push(value);
    }
  };
  collect(body);
  return entries;
}

const entryFeed = (entry: unknown): string | null => {
  const id = (entry as { id?: unknown } | null)?.id;
  return typeof id === "string" ? feedId(id) : null;
};

function updateOf(raw: unknown): PythUpdate | null {
  const id = entryFeed(raw);
  const entry = raw as { price?: { price?: unknown; conf?: unknown; expo?: unknown; publish_time?: unknown }; metadata?: { prev_publish_time?: unknown } } | null;
  if (!id || !entry?.price) return null;
  const expo = toNumber(entry.price.expo);
  const publishTime = toNumber(entry.price.publish_time);
  if (expo === null || publishTime === null || publishTime <= 0) return null;
  const price = typeof entry.price.price === "string" || typeof entry.price.price === "number" ? scaled(entry.price.price, expo) : null;
  const conf = typeof entry.price.conf === "string" || typeof entry.price.conf === "number" ? scaled(entry.price.conf, expo) : null;
  if (price === null || !(price > 0)) return null;
  const prev = toNumber(entry.metadata?.prev_publish_time);
  return { feed: id, price, conf: conf ?? 0, publishTime, prevPublishTime: prev !== null && prev > 0 ? prev : null };
}

/** The proposal from what the archive answered around the moment. */
export function proposeResult(feed: string, atSeconds: number, threshold: number, around: PythAround): PythProposal {
  const id = feedId(feed);
  const base = { kind: "pyth" as const, feed, atSeconds, threshold, source: around.source, next: around.after ? { price: around.after.price, publishTime: around.after.publishTime } : null };
  const none = (reason: PythNoProposal, at: PythUpdate | null = null, inSecond: number | null = null): PythProposal => ({
    ...base,
    price: at?.price ?? null,
    publishTime: at?.publishTime ?? null,
    ageSeconds: at ? atSeconds - at.publishTime : null,
    inSecond,
    side: null,
    reason,
  });
  if (!(threshold > 0) || !Number.isFinite(atSeconds)) return none("rule");
  if (around.refused) return none(around.refused);
  const at = around.at;
  if (!at) return none(around.after && around.after.publishTime > atSeconds ? "late" : "archive");
  if (at.publishTime > atSeconds) return none("late", at);
  if (atSeconds - at.publishTime > PYTH_STALE_SECONDS) return none("stale", at);
  /* Every update of the deciding second, exactly that second and that feed — or nothing is relied on. */
  const second = around.second ?? null;
  if (!second || second.length === 0 || second.some((u) => u.publishTime !== at.publishTime || feedId(u.feed) !== id)) return none("archive", at);
  const last = second[second.length - 1]!;
  if (second.some((u) => u.price === threshold)) return none("equal", last, second.length);
  const sideOf = (price: number) => (price > threshold ? "yes" : "no");
  const side = sideOf(last.price);
  if (second.some((u) => sideOf(u.price) !== side)) return none("split", last, second.length);
  const after = around.after;
  if (after && after.publishTime > atSeconds && (after.price === threshold || sideOf(after.price) !== side)) return none("straddle", last, second.length);
  if (!after || after.publishTime <= atSeconds) return none("archive", last, second.length);
  return { ...base, price: last.price, publishTime: last.publishTime, ageSeconds: atSeconds - last.publishTime, inSecond: second.length, side, reason: null };
}

/** No proposal for a rule's terms because the archive was not read: no key, not in time, or no answer. */
export function pythUnread(feed: string, atSeconds: number, threshold: number, why: "key" | "timeout" | "early" | "archive"): PythProposal {
  if (why === "archive") return proposeResult(feed, atSeconds, threshold, { at: null, after: null, second: null, source: null });
  return proposeResult(feed, atSeconds, threshold, { at: null, after: null, second: null, source: null, refused: why });
}
