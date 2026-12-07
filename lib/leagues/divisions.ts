/**
 * Deterministic division ranking, promotion (top 20 %), and relegation (bottom 20 %).
 *
 * Anti-gaming property:
 * - Every new wallet starts in Bronze (entry division).
 * - Reaching Master requires winning promotions over multiple consecutive weekly seasons.
 * - Unqualified wallets in upper divisions cannot hold seats forever: on season close
 *   they step down one division.
 */

import {
  DIVISION_IDS,
  DIVISIONS_TOP_DOWN,
  ENTRY_DIVISION,
  LEAGUE_RULES,
  TOP_DIVISION,
  divisionIndex,
  divisionStep,
  type DivisionId,
  type LeagueMovement,
  type LeagueScoreRow,
} from "./model.ts";

/** Deterministic order within a division: qualified first, then higher score, lower drawdown, more sample, earlier join, address. */
export function compareScoreRows(a: LeagueScoreRow, b: LeagueScoreRow): number {
  if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
  if (a.score !== b.score) return b.score - a.score;
  const aDd = a.drawdownPct ?? 0;
  const bDd = b.drawdownPct ?? 0;
  if (aDd !== bDd) return aDd - bDd;
  const aSample = a.league === "predictors" ? a.marketsCount : a.tradesCount;
  const bSample = b.league === "predictors" ? b.marketsCount : b.tradesCount;
  if (aSample !== bSample) return bSample - aSample;
  if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
  return a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0;
}

/** Overall cross-division order: higher division first, then division comparator. */
export function compareOverallRows(a: LeagueScoreRow, b: LeagueScoreRow): number {
  const divDiff = divisionIndex(b.division) - divisionIndex(a.division);
  if (divDiff !== 0) return divDiff;
  return compareScoreRows(a, b);
}

export type DivisionBandCounts = Readonly<{
  promoteCount: number;
  relegateCount: number;
}>;

/**
 * Promotion and relegation band sizes for qualified participants in one division.
 *
 * - Top 20 % promote (requires score > 0 and division < master).
 * - Bottom 20 % relegate (requires division > bronze and never overlaps the promoted band).
 */
export function divisionBands(division: DivisionId, qualifiedRows: readonly LeagueScoreRow[]): DivisionBandCounts {
  const ordered = [...qualifiedRows].sort(compareScoreRows);
  const n = ordered.length;
  if (n === 0) return { promoteCount: 0, relegateCount: 0 };

  const positiveCount = ordered.filter((row) => row.score > 0).length;
  const canPromote = division !== TOP_DIVISION;
  const canRelegate = division !== ENTRY_DIVISION;

  const rawPromote = canPromote ? Math.ceil(n * LEAGUE_RULES.promotionShare) : 0;
  const promoteCount = canPromote ? Math.min(positiveCount, rawPromote) : 0;

  let relegateCount = 0;
  if (canRelegate) {
    const remaining = Math.max(0, n - promoteCount);
    if (remaining > 0) {
      const target = n >= 5 ? Math.ceil(n * LEAGUE_RULES.relegationShare) : Math.floor(n * LEAGUE_RULES.relegationShare);
      /* When 1..4 participants exist in an upper division, a non-positive tail still relegates. */
      const nonPositiveTail = ordered.slice(promoteCount).filter((row) => row.score <= 0).length;
      relegateCount = Math.min(remaining, Math.max(target, nonPositiveTail > 0 ? 1 : 0));
    }
  }

  return { promoteCount, relegateCount };
}

export type DivisionResolution = Readonly<{
  division: DivisionId;
  rows: readonly Readonly<{ row: LeagueScoreRow; divisionRank: number; movement: LeagueMovement; nextDivision: DivisionId }>[];
  promoteCount: number;
  relegateCount: number;
}>;

/** Rank every division and compute projected/final movement (`up`, `stay`, `down`). */
export function resolveDivisions(rows: readonly LeagueScoreRow[]): ReadonlyMap<DivisionId, DivisionResolution> {
  const byDiv = new Map<DivisionId, LeagueScoreRow[]>(DIVISION_IDS.map((id) => [id, []]));
  for (const row of rows) {
    byDiv.get(row.division)?.push(row);
  }

  const out = new Map<DivisionId, DivisionResolution>();
  for (const div of DIVISIONS_TOP_DOWN) {
    const sorted = [...(byDiv.get(div) ?? [])].sort(compareScoreRows);
    const qualified = sorted.filter((r) => r.qualified);
    const bands = divisionBands(div, qualified);
    const qCount = qualified.length;

    const resolved = sorted.map((row, index) => {
      let movement: LeagueMovement = "stay";
      if (row.qualified) {
        if (index < bands.promoteCount) {
          movement = "up";
        } else if (bands.relegateCount > 0 && index >= qCount - bands.relegateCount) {
          movement = "down";
        }
      } else if (div !== ENTRY_DIVISION) {
        /* Unqualified members in upper divisions step down at season close. */
        movement = "down";
      }
      const delta: -1 | 0 | 1 = movement === "up" ? 1 : movement === "down" ? -1 : 0;
      return {
        row,
        divisionRank: index + 1,
        movement,
        nextDivision: divisionStep(div, delta),
      };
    });

    out.set(div, {
      division: div,
      rows: resolved,
      promoteCount: bands.promoteCount,
      relegateCount: bands.relegateCount,
    });
  }

  return out;
}
