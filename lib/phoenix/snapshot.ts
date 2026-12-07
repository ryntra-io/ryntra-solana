/**
 * Normalizes Phoenix's `/v1/exchange/snapshot` payload before `@ellipsis-labs/rise` parses it.
 *
 * Phoenix periodically adds spot collateral assets (such as liquid-staking tokens) whose `oraclePrice` omits
 * `lastUpdateSlot` / `staleThresholdSlots`. `@ellipsis-labs/rise` 0.6.2 requires those two fields on every spot
 * collateral entry even when building perpetual orders that never read spot collateral oracle slots. Filling missing
 * values with `"0"` preserves every perpetual market, authority and arena address unchanged while preventing upstream
 * schema drift from breaking order, collateral and agent builds.
 *
 * Pure: no I/O, safe for unit tests.
 */

import { ExchangeSnapshotViewSchema } from "@ellipsis-labs/rise";

export type ExchangeSnapshot = ReturnType<typeof ExchangeSnapshotViewSchema.parse>;
type Path = readonly PropertyKey[];

export function normalizeExchangeSnapshot(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const source = raw as Record<string, unknown>;
  if (!Array.isArray(source.spotCollaterals)) return raw;
  let changed = false;
  const spotCollaterals = source.spotCollaterals.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    const item = entry as Record<string, unknown>;
    if (!item.spot || typeof item.spot !== "object" || Array.isArray(item.spot)) return entry;
    const spot = item.spot as Record<string, unknown>;
    if (!spot.oraclePrice || typeof spot.oraclePrice !== "object" || Array.isArray(spot.oraclePrice)) return entry;
    const oracle = spot.oraclePrice as Record<string, unknown>;
    const needsUpdate = oracle.lastUpdateSlot === undefined || oracle.lastUpdateSlot === null;
    const needsStale = oracle.staleThresholdSlots === undefined || oracle.staleThresholdSlots === null;
    if (!needsUpdate && !needsStale) return entry;
    changed = true;
    return {
      ...item,
      spot: {
        ...spot,
        oraclePrice: {
          ...oracle,
          ...(needsUpdate ? { lastUpdateSlot: "0" } : {}),
          ...(needsStale ? { staleThresholdSlots: "0" } : {}),
        },
      },
    };
  });
  return changed ? { ...source, spotCollaterals } : raw;
}

const LISTS = ["spotCollaterals", "markets"] as const;
type List = (typeof LISTS)[number];
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function nameOf(entry: unknown, index: number): string {
  const symbol = isRecord(entry) ? entry.symbol : undefined;
  return typeof symbol === "string" && symbol.length > 0 ? symbol.slice(0, 16) : `#${index}`;
}

function valueAt(entry: unknown, path: Path): string {
  let value: unknown = entry;
  for (const key of path) value = isRecord(value) || Array.isArray(value) ? (value as Record<PropertyKey, unknown>)[key] : undefined;
  if (value === undefined) return "missing";
  const text = typeof value === "bigint" ? `${value}` : JSON.stringify(value);
  return (text ?? String(value)).slice(0, 40);
}

/**
 * What the SDK's schema refused, set aside so the rest of Phoenix's snapshot still parses (06.12: the snapshot failed
 * the SDK's schema for minutes at a time, and every order on the server answered «Phoenix did not answer»):
 * - a spot collateral's oracle price is dropped — the SDK allows none, and no perpetual order, margin move or agent
 *   build reads a spot collateral's oracle;
 * - any other refused part of one spot collateral or one market leaves that entry out; every other entry stays as
 *   Phoenix sent it, addresses and all.
 * Exchange-wide fields are never guessed: null, and the SDK's own refusal stands. `drift` names what was set aside.
 */
export function repairExchangeSnapshot(raw: unknown, refused: readonly Path[]): Readonly<{ value: unknown; drift: readonly string[] }> | null {
  if (!isRecord(raw) || refused.length === 0) return null;
  const oracleless = new Set<number>();
  const dropped: Record<List, Set<number>> = { spotCollaterals: new Set(), markets: new Set() };
  const drift: string[] = [];
  for (const path of refused) {
    const [list, index, ...rest] = path;
    if (!LISTS.includes(list as List) || typeof index !== "number" || !Array.isArray(raw[list as List])) return null;
    const entries = raw[list as List] as unknown[];
    if (index < 0 || index >= entries.length) return null;
    const entry = entries[index];
    const where = `${rest.map(String).join(".") || "entry"}=${valueAt(entry, rest)}`;
    if (list === "spotCollaterals" && rest[0] === "spot" && rest[1] === "oraclePrice") {
      if (!oracleless.has(index)) drift.push(`collateral ${nameOf(entry, index)}: oracle price set aside (${where})`);
      oracleless.add(index);
      continue;
    }
    if (!dropped[list as List].has(index)) drift.push(`${list === "markets" ? "market" : "collateral"} ${nameOf(entry, index)} left out (${where})`);
    dropped[list as List].add(index);
  }
  const value: Record<string, unknown> = { ...raw };
  if (oracleless.size > 0 || dropped.spotCollaterals.size > 0) {
    value.spotCollaterals = (raw.spotCollaterals as unknown[]).flatMap((entry, index) => {
      if (dropped.spotCollaterals.has(index)) return [];
      if (!oracleless.has(index) || !isRecord(entry) || !isRecord(entry.spot)) return [entry];
      return [{ ...entry, spot: { ...entry.spot, oraclePrice: null } }];
    });
  }
  if (dropped.markets.size > 0) value.markets = (raw.markets as unknown[]).filter((_, index) => !dropped.markets.has(index));
  return { value, drift };
}

/**
 * Phoenix's snapshot as the SDK reads it: normalized, parsed, and — when the SDK's schema refuses a part of one entry —
 * parsed again with that part set aside (`repairExchangeSnapshot`). Throws a short error naming the refused paths when
 * the snapshot cannot be read even so.
 */
export function parseExchangeSnapshot(raw: unknown): Readonly<{ snapshot: ExchangeSnapshot; drift: readonly string[] }> {
  const normalized = normalizeExchangeSnapshot(raw);
  const first = ExchangeSnapshotViewSchema.safeParse(normalized);
  if (first.success) return { snapshot: first.data, drift: [] };
  const refusal = (issues: readonly { path: Path }[]) =>
    new Error(`Phoenix snapshot does not fit the SDK: ${[...new Set(issues.map((issue) => issue.path.map(String).join(".") || "root"))].slice(0, 6).join(", ")}`);
  const repaired = repairExchangeSnapshot(normalized, first.error.issues.map((issue) => issue.path));
  if (!repaired) throw refusal(first.error.issues);
  const second = ExchangeSnapshotViewSchema.safeParse(repaired.value);
  if (!second.success) throw refusal(second.error.issues);
  return { snapshot: second.data, drift: repaired.drift };
}
