/**
 * The creator's morning in the pult, pure: which markets' results go under one approval (those their rule's price
 * source proposes a result for), which markets' liquidity goes under the next (those with a named result and something
 * left on them), each list less the rows the creator unticked, and cut into approvals of at most `PER_APPROVAL`
 * transactions — the ticked rows past that go under the next approval.
 */

/** The most transactions one approval of the creator wallet carries: a day's ladder and the markets on record. */
export const PER_APPROVAL = 20;

export type MorningRow = Readonly<{
  marketId: string;
  address: string;
  stage: "planned" | "open" | "awaiting" | "resolved" | "foreign";
  collectable: boolean;
  proposal: Readonly<{ side: "yes" | "no" | null }> | null;
}>;

export type ResolveAsk = Readonly<{ action: "resolve"; market: string; side: "yes" | "no" }>;
export type CollectAsk = Readonly<{ action: "collect"; market: string }>;

/** Markets awaiting their result with a proposal from their rule's price source. */
export const withProposal = <R extends MorningRow>(rows: readonly R[]): readonly R[] => rows.filter((r) => r.stage === "awaiting" && Boolean(r.proposal?.side));

/** Resolved markets with something of the creator's left on them. */
export const toCollect = <R extends MorningRow>(rows: readonly R[]): readonly R[] => rows.filter((r) => r.stage === "resolved" && r.collectable);

/**
 * The ticked rows of one table split by approval: `now` — the first `PER_APPROVAL`, the ones this approval carries;
 * `later` — how many ticked rows wait for the next one.
 */
export function splitTicked<R extends MorningRow>(rows: readonly R[], unticked: ReadonlySet<string>): Readonly<{ now: readonly R[]; later: number }> {
  const ticked = rows.filter((r) => !unticked.has(r.marketId));
  return { now: ticked.slice(0, PER_APPROVAL), later: Math.max(0, ticked.length - PER_APPROVAL) };
}

/** The results to name together: each proposed one, less the unticked (by market id), at most one approval's worth. */
export function resultBatch(rows: readonly MorningRow[], unticked: ReadonlySet<string>): readonly ResolveAsk[] {
  return splitTicked(withProposal(rows), unticked).now.map((r) => ({ action: "resolve", market: r.address, side: r.proposal!.side! }));
}

/** The liquidity to collect together: each market with some left, less the unticked, at most one approval's worth. */
export function collectBatch(rows: readonly MorningRow[], unticked: ReadonlySet<string>): readonly CollectAsk[] {
  return splitTicked(toCollect(rows), unticked).now.map((r) => ({ action: "collect", market: r.address }));
}
