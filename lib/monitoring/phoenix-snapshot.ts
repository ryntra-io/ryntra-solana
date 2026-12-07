/**
 * The watch over Phoenix's exchange snapshot: every futures order, margin move and agent build reads it first, through
 * the SDK's strict schema. When Phoenix changes its format the orders stop, so the monitoring cron reads the snapshot
 * the way the order ticket does (`lib/phoenix/client.server.ts`: the same address, two attempts of five seconds, the
 * parse inside the retry) and parses it with the same `parseExchangeSnapshot`.
 *
 * What it tells, through the existing alert channel, once per event:
 * - an alert when the snapshot no longer parses (with the refused paths), or when its address answers with a lasting
 *   refusal (an HTTP 4xx other than 408 and 429, or a page that is not JSON) — the ticket refuses on the same answer;
 * - an alert when the parse had to set aside a noticeable share of markets or collaterals, one of the main perpetuals
 *   (SOL, BTC, ETH) or every market (one or two collaterals, or one other market, are ordinary and stay quiet); again
 *   when that drift widens — twice the entries set aside, or a main market or the last market newly gone;
 * - one note when it parses whole again;
 * - a quiet note when Phoenix has not answered for several checks in a row, and an alert when that lasts about an hour
 *   (once per outage) — a network failure says nothing about the format, so it neither raises nor clears the format
 *   alert.
 *
 * The state lives in one row of `monitoringTriggers`; the decision is pure (`decideSnapshotWatch`) and the read takes
 * its `fetch` from the caller, so tests and the manual check run without the network.
 */

import type { GuardStore } from "../guard/store.ts";
import { PHOENIX_API_URL } from "../phoenix/market-data.ts";
import { parseExchangeSnapshot } from "../phoenix/snapshot.ts";

export const SNAPSHOT_URL = `${PHOENIX_API_URL}/v1/exchange/snapshot`;
const ATTEMPTS = 2;
const ATTEMPT_MS = 5_000;

/** Markets set aside before it is an alert: at least two, and at least this share of all markets. */
export const MARKET_SHARE = 0.05;
/** Collaterals set aside (left out or oracle dropped) before it is an alert. */
export const COLLATERALS_LOUD = 3;
/** The perpetuals people trade first: one of them set aside is an alert whatever the share. */
export const MAIN_MARKETS: readonly string[] = ["SOL", "BTC", "ETH"];
/** Checks in a row without an answer before the quiet note. At one check per five minutes, a quarter of an hour. */
export const UNREACHABLE_RUNS = 3;
/** Checks in a row without an answer before it is an alert. At one check per five minutes, about an hour. */
export const UNREACHABLE_ALERT_RUNS = 12;
const CHECK_MINUTES = 5;

export type SnapshotRead =
  | Readonly<{ ok: true; raw: unknown }>
  | Readonly<{
      ok: false;
      reason: string;
      /** The address answered, and the answer itself is refused (a lasting HTTP error, a page that is not JSON). */
      refused?: boolean;
    }>;

/** An HTTP status that says the address refuses (moved, gone, blocked), not a passing failure a retry may clear. */
export function isLastingStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** Phoenix's snapshot as the order ticket asks for it; never throws. */
export async function readExchangeSnapshotRaw(fetchImpl: typeof fetch = fetch): Promise<SnapshotRead> {
  let failed: Readonly<{ reason: string; refused: boolean }> = { reason: "no answer", refused: false };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(SNAPSHOT_URL, {
        headers: { accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(ATTEMPT_MS),
      });
      if (!response.ok) {
        failed = { reason: `HTTP ${response.status}`, refused: isLastingStatus(response.status) };
        continue;
      }
      const body = await response.text();
      try {
        return { ok: true, raw: JSON.parse(body) as unknown };
      } catch {
        failed = { reason: "not JSON", refused: true };
      }
    } catch (error) {
      failed = { reason: error instanceof Error ? error.message : String(error), refused: false };
    }
  }
  return { ok: false, reason: failed.reason.slice(0, 200), ...(failed.refused ? { refused: true } : {}) };
}

export type SnapshotVerdict = Readonly<{
  /**
   * ok: parses, nothing or little set aside; drift: parses, a noticeable share, a main market or every market set
   * aside; refused: does not parse, or the address answers with a lasting refusal; unreachable: no answer to judge.
   */
  kind: "ok" | "drift" | "refused" | "unreachable";
  /** Markets and collaterals as Phoenix sent them; null when nothing was read. */
  sent: Readonly<{ markets: number; collaterals: number }> | null;
  /** Markets and collaterals the SDK reads after the parse; null when it did not parse. */
  parsed: Readonly<{ markets: number; collaterals: number }> | null;
  marketsSetAside: number;
  collateralsSetAside: number;
  /** The main perpetuals (`MAIN_MARKETS`) Phoenix sent that the parse set aside. */
  mainSetAside: readonly string[];
  /** What the parse set aside, one line per entry (`parseExchangeSnapshot`'s drift). */
  drift: readonly string[];
  /** The paths the SDK refused, or the refused answer ("HTTP 404", "not JSON"), when it did not parse. */
  paths: readonly string[];
  /** Why nothing was judged, when Phoenix did not answer or answered with a lasting refusal. */
  reason: string | null;
}>;

const lengthOf = (raw: unknown, key: string): number => {
  const list = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list.length : 0;
};

/** A market's name as the main list spells it: upper case, without a "-PERP" ending. */
function marketName(entry: unknown): string | null {
  const symbol = entry && typeof entry === "object" ? (entry as Record<string, unknown>).symbol : undefined;
  return typeof symbol === "string" ? symbol.trim().toUpperCase().replace(/-PERP$/, "") : null;
}

function marketNames(raw: unknown): ReadonlySet<string> {
  const list = raw && typeof raw === "object" ? (raw as Record<string, unknown>).markets : undefined;
  const names = new Set<string>();
  for (const entry of Array.isArray(list) ? list : []) {
    const name = marketName(entry);
    if (name) names.add(name);
  }
  return names;
}

export function marketsLoudAt(markets: number): number {
  return Math.max(2, Math.ceil(markets * MARKET_SHARE));
}

/** The snapshot judged as the order ticket would read it. Pure. */
export function judgeExchangeSnapshot(read: SnapshotRead): SnapshotVerdict {
  const none = { marketsSetAside: 0, collateralsSetAside: 0, mainSetAside: [], drift: [], paths: [] } as const;
  if (!read.ok) {
    if (read.refused) return { kind: "refused", sent: null, parsed: null, ...none, paths: [read.reason], reason: read.reason };
    return { kind: "unreachable", sent: null, parsed: null, ...none, reason: read.reason };
  }
  const sent = { markets: lengthOf(read.raw, "markets"), collaterals: lengthOf(read.raw, "spotCollaterals") };
  try {
    const { snapshot, drift } = parseExchangeSnapshot(read.raw);
    const marketsSetAside = drift.filter((line) => line.startsWith("market ")).length;
    const collateralsSetAside = drift.filter((line) => line.startsWith("collateral ")).length;
    const sentNames = marketNames(read.raw);
    const parsedNames = new Set(snapshot.markets.map((market) => marketName(market)));
    const mainSetAside = MAIN_MARKETS.filter((name) => sentNames.has(name) && !parsedNames.has(name));
    const loud =
      snapshot.markets.length === 0 ||
      mainSetAside.length > 0 ||
      marketsSetAside >= marketsLoudAt(sent.markets) ||
      collateralsSetAside >= COLLATERALS_LOUD;
    return {
      kind: loud ? "drift" : "ok",
      sent,
      parsed: { markets: snapshot.markets.length, collaterals: snapshot.spotCollaterals?.length ?? 0 },
      marketsSetAside,
      collateralsSetAside,
      mainSetAside,
      drift,
      paths: [],
      reason: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const listed = /does not fit the SDK: (.*)$/.exec(message)?.[1];
    const paths = listed ? listed.split(", ").filter(Boolean) : [message.slice(0, 120)];
    return { kind: "refused", sent, parsed: null, ...none, paths, reason: null };
  }
}

/**
 * Read and judge as the order ticket does: it parses inside its retry, so a refusal counts only when a second read is
 * refused too (a second read without an answer keeps the first refusal). Worst case four asks of five seconds.
 */
export async function checkExchangeSnapshot(
  read: () => Promise<SnapshotRead> = () => readExchangeSnapshotRaw(),
): Promise<Readonly<{ verdict: SnapshotVerdict; read: SnapshotRead }>> {
  const first = await read();
  const firstVerdict = judgeExchangeSnapshot(first);
  if (firstVerdict.kind !== "refused") return { verdict: firstVerdict, read: first };
  const second = await read();
  const secondVerdict = judgeExchangeSnapshot(second);
  if (secondVerdict.kind === "unreachable") return { verdict: firstVerdict, read: first };
  return { verdict: secondVerdict, read: second };
}

export const WATCH_KEY = "phoenix-snapshot:watch";

/** One row in `monitoringTriggers` (its `identity`/`at` shape, with the watch's own fields beside them). */
export type SnapshotWatchState = Readonly<{
  identity: string;
  at: string;
  format: "ok" | "drift" | "refused";
  /** When the current format event began; null while the format is ok. */
  since: string | null;
  /** The event's short description, for the note that it has passed. */
  detail: string | null;
  /** Entries (markets and collaterals) set aside when the drift was last told; 0 outside a drift. */
  toldSetAside: number;
  /** What made a drift loud on its own, as already told: main markets set aside, or no market left. */
  toldMarks: readonly string[];
  unreachableRuns: number;
  unreachableTold: boolean;
  /** The outage has been an alert (`UNREACHABLE_ALERT_RUNS`); once per outage. */
  unreachableAlerted: boolean;
}>;

export type SnapshotNotice = Readonly<{ level: "alert" | "note"; text: string }>;

const FRESH: Omit<SnapshotWatchState, "at"> = {
  identity: WATCH_KEY,
  format: "ok",
  since: null,
  detail: null,
  toldSetAside: 0,
  toldMarks: [],
  unreachableRuns: 0,
  unreachableTold: false,
  unreachableAlerted: false,
};

const NO_MARKET = "no market";

function setAsideOf(verdict: SnapshotVerdict): number {
  return verdict.marketsSetAside + verdict.collateralsSetAside;
}

function marksOf(verdict: SnapshotVerdict): readonly string[] {
  return [...verdict.mainSetAside, ...(verdict.parsed?.markets === 0 ? [NO_MARKET] : [])];
}

function describe(verdict: SnapshotVerdict): string {
  if (verdict.kind === "refused") {
    return verdict.sent === null ? `answered ${verdict.paths.join(", ")}` : `does not fit the SDK at ${verdict.paths.join(", ")}`;
  }
  const sent = verdict.sent ?? { markets: 0, collaterals: 0 };
  return `${verdict.marketsSetAside} of ${sent.markets} markets and ${verdict.collateralsSetAside} of ${sent.collaterals} collaterals set aside`;
}

function alertText(verdict: SnapshotVerdict, wider: boolean): string {
  if (verdict.kind === "refused") {
    if (verdict.sent === null) {
      return `Phoenix snapshot cannot be read as the order ticket reads it — it answered ${verdict.paths.join(", ")}; futures orders are refused.`;
    }
    return `Phoenix snapshot no longer fits the SDK — futures orders are refused. Refused paths: ${verdict.paths.join(", ")}`;
  }
  const head =
    verdict.parsed?.markets === 0
      ? `Phoenix snapshot holds no market the SDK can read — futures orders are refused; ${describe(verdict)}.`
      : `Phoenix snapshot parses only in part${wider ? ", wider than last told" : ""} — ${describe(verdict)}; those take no orders.`;
  const main = verdict.mainSetAside.length > 0 ? ` Main markets set aside: ${verdict.mainSetAside.join(", ")}.` : "";
  const lines = verdict.drift.slice(0, 6).join("; ");
  return `${head}${main} ${lines}`.trim().slice(0, 600);
}

/** What this check changes and says, given the last state. Pure: one notice per event, none while it lasts. */
export function decideSnapshotWatch(
  previous: SnapshotWatchState | undefined,
  verdict: SnapshotVerdict,
  nowIso: string,
): Readonly<{ next: SnapshotWatchState; notices: readonly SnapshotNotice[]; changed: boolean }> {
  /* A row written before a field existed reads that field as fresh. */
  const prev: SnapshotWatchState = { ...FRESH, at: nowIso, ...previous };
  const notices: SnapshotNotice[] = [];

  if (verdict.kind === "unreachable") {
    const unreachableRuns = prev.unreachableRuns + 1;
    const why = verdict.reason ?? "no answer";
    const tell = unreachableRuns >= UNREACHABLE_RUNS && !prev.unreachableTold;
    const escalate = unreachableRuns >= UNREACHABLE_ALERT_RUNS && !prev.unreachableAlerted;
    if (tell) {
      notices.push({
        level: "note",
        text: `Phoenix snapshot has not answered for ${unreachableRuns} checks in a row (${why}). Its format is not judged until it answers.`,
      });
    }
    if (escalate) {
      notices.push({
        level: "alert",
        text: `Phoenix snapshot has not answered for ${unreachableRuns} checks in a row, about ${unreachableRuns * CHECK_MINUTES} minutes (${why}) — futures orders cannot be built while it does not answer.`,
      });
    }
    const next: SnapshotWatchState = {
      ...prev,
      at: nowIso,
      unreachableRuns,
      unreachableTold: prev.unreachableTold || tell,
      unreachableAlerted: prev.unreachableAlerted || escalate,
    };
    return { next, notices, changed: true };
  }

  let next: SnapshotWatchState = { ...prev, at: nowIso, unreachableRuns: 0, unreachableTold: false, unreachableAlerted: false };
  const formatChanges = verdict.kind !== prev.format;
  if (prev.unreachableTold && !formatChanges) notices.push({ level: "note", text: "Phoenix snapshot answers again." });
  let widened = false;

  if (verdict.kind === "ok") {
    if (formatChanges) {
      notices.push({
        level: "note",
        text: `Phoenix snapshot parses again — futures orders are back. It ${prev.detail ?? "did not parse"} since ${prev.since ?? "the last check"}.`,
      });
      next = { ...next, format: "ok", since: null, detail: null, toldSetAside: 0, toldMarks: [] };
    }
  } else if (formatChanges) {
    notices.push({ level: "alert", text: alertText(verdict, false) });
    next = { ...next, format: verdict.kind, since: nowIso, detail: describe(verdict), toldSetAside: setAsideOf(verdict), toldMarks: marksOf(verdict) };
  } else if (verdict.kind === "drift") {
    const count = setAsideOf(verdict);
    const newMarks = marksOf(verdict).filter((mark) => !prev.toldMarks.includes(mark));
    widened = (count > 0 && count >= 2 * prev.toldSetAside) || newMarks.length > 0;
    if (widened) {
      notices.push({ level: "alert", text: alertText(verdict, true) });
      next = { ...next, detail: describe(verdict), toldSetAside: count, toldMarks: [...prev.toldMarks, ...newMarks] };
    }
  }

  const changed = formatChanges || widened || prev.unreachableRuns !== 0 || previous === undefined;
  return { next, notices, changed };
}

export type SnapshotNotify = Readonly<{
  /** The loud channel: the format changed and orders stop, or Phoenix has not answered for about an hour. */
  alert: (text: string) => Promise<void>;
  /** The quiet one: it has passed, or Phoenix does not answer. */
  note: (text: string) => Promise<void>;
}>;

/**
 * One check of the cron: read, judge, decide against the stored state, tell, store. A store that cannot be read skips
 * the check rather than alert every five minutes; a notice that fails is the channel's own (best effort).
 */
export async function watchPhoenixSnapshot(
  store: GuardStore,
  nowMs: number,
  deps: Readonly<{ notify: SnapshotNotify; read?: () => Promise<SnapshotRead> }>,
): Promise<SnapshotVerdict> {
  const { verdict } = await checkExchangeSnapshot(deps.read);
  const rows = store.collection<SnapshotWatchState>("monitoringTriggers");
  const previous = await rows.get(WATCH_KEY);
  const { next, notices, changed } = decideSnapshotWatch(previous, verdict, new Date(nowMs).toISOString());
  if (changed) await rows.set(WATCH_KEY, next);
  for (const notice of notices) await (notice.level === "alert" ? deps.notify.alert(notice.text) : deps.notify.note(notice.text));
  return verdict;
}
