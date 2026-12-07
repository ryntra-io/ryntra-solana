import type { Brief } from '../../../lib/futures-brief/types.ts';

/**
 * The brief as the route answers it: Phoenix's markets measured, the day's candidates with a plan each, and — when too
 * little was read — the seconds until asking again is worth it. Pure: the screens and the tests read it as it is.
 */
export type BriefAnswer = Brief & Readonly<{ retryAfterSeconds: number | null }>;

/** The risk a plan is sized from when the person named none: the route's own. */
export const RISK_DEFAULT_USD = 100;

/** The brief's address for a risk. */
export const briefHref = (riskUsd: number): string => `/api/solana/futures/brief?risk=${encodeURIComponent(String(riskUsd))}`;

/** Whether an answer is a brief at all: what came from the network is checked before it is drawn. */
export function isBrief(value: unknown): value is BriefAnswer {
  if (!value || typeof value !== 'object') return false;
  const brief = value as Partial<BriefAnswer>;
  return typeof brief.computedAt === 'number' && Array.isArray(brief.candidates) && Array.isArray(brief.markets) && !!brief.coverage && typeof brief.coverage.enough === 'boolean';
}

/**
 * When a brief was read, on this device's clock. The brief names the server's time of reading; a device's clock may
 * stand apart from the server's, so the age is taken on the server's side — the time the answer was sent less the time
 * of reading, and the time it waited in a cache on the way (`Date` and `Age` of the answer) — and counted back from the
 * moment the answer came. Without those, the two clocks are compared as they are. Never later than the answer came.
 */
export function readAtOn(computedAt: number, receivedAt: number, served: Readonly<{ date: string | null; age: string | null }>): number {
  const sent = served.date ? Date.parse(served.date) : Number.NaN;
  const cached = Number(served.age);
  const old = Number.isFinite(sent) ? Math.max(0, sent - computedAt) + (Number.isFinite(cached) && cached > 0 ? cached * 1000 : 0) : Math.max(0, receivedAt - computedAt);
  return receivedAt - old;
}

/**
 * The shelf's one read of the brief, as every view holds it. `idle` — never asked; `reading` — the first ask is under
 * way; `ready` — the answer on screen is the newest ask's; `failed` — the newest ask brought none: the answer that came
 * before, if any, stays (`brief`). `busy` — an ask is under way now, whatever is on screen.
 */
export type BriefRead = Readonly<{
  status: 'idle' | 'reading' | 'ready' | 'failed';
  busy: boolean;
  brief: BriefAnswer | null;
  /** The risk the answer's plans are sized from, dollars. */
  riskUsd: number | null;
  /** This browser's clock when the answer came, ms. */
  receivedAt: number | null;
  /** When the answer's markets were read, on this browser's clock, ms. */
  readAt: number | null;
}>;

export const NOTHING_READ: BriefRead = { status: 'idle', busy: false, brief: null, riskUsd: null, receivedAt: null, readAt: null };

/** The read once an ask starts: what is on screen stays; with nothing on screen, the first read is under way. */
export const asking = (was: BriefRead): BriefRead => ({ ...was, busy: true, status: was.brief ? was.status : 'reading' });

/** The read once an answer came at `now`: a brief replaces what was on screen; anything else is a failed ask. */
export function answered(was: BriefRead, body: unknown, riskUsd: number, now: number, served: Readonly<{ date: string | null; age: string | null }>): BriefRead {
  if (!isBrief(body)) return { ...was, busy: false, status: 'failed' };
  return { status: 'ready', busy: false, brief: body, riskUsd, receivedAt: now, readAt: Math.min(now, readAtOn(body.computedAt, now, served)) };
}
