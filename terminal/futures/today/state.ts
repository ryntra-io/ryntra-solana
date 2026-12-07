import { isBrief, type BriefAnswer, type BriefRead } from '../brief/answer.ts';

export { briefHref, isBrief, readAtOn, type BriefAnswer } from '../brief/answer.ts';

/**
 * What «Today» shows, from what the brief answered. Pure: the screen and the tests read it as it is.
 *
 * - `before` — nothing asked yet: one line and the one action;
 * - `reading` — the market is being read; what was shown stays in place under it, nothing jumps;
 * - `candidates` — up to five markets, each with a plan;
 * - `stand` — the market was read and nothing meets the rules: better not to trade today, said as a full answer;
 * - `short` — too little was read to judge: never «a quiet market»; asked again after `retryAt`;
 * - `failed` — the answer did not come: one line, and «Try again».
 */
export type TodayView =
  | Readonly<{ kind: 'before' }>
  /** `readAt` — when the brief's markets were read, on this device's clock: a plan's age is counted from it. */
  | Readonly<{ kind: 'candidates'; brief: BriefAnswer; readAt: number }>
  | Readonly<{ kind: 'stand'; brief: BriefAnswer; checked: number; moved: number }>
  | Readonly<{ kind: 'short'; brief: BriefAnswer; retryAt: number | null }>
  | Readonly<{ kind: 'failed' }>;

/** The view of an answer that came at `now`: by its verdict, or its candidates when there is none. */
export function viewOf(answer: BriefAnswer, now: number, readAt: number = now): TodayView {
  if (!answer.coverage.enough || answer.verdict?.code === 'NOT_ENOUGH_READ') {
    return { kind: 'short', brief: answer, retryAt: answer.retryAfterSeconds !== null && answer.retryAfterSeconds > 0 ? now + answer.retryAfterSeconds * 1000 : null };
  }
  if (answer.candidates.length === 0) return { kind: 'stand', brief: answer, checked: answer.verdict?.checked ?? answer.markets.length, moved: answer.verdict?.withSignals ?? 0 };
  return { kind: 'candidates', brief: answer, readAt: Math.min(readAt, now) };
}

/**
 * The view of the shelf's shared read: nothing asked, or the first ask still under way — `before`; the newest ask
 * brought no brief — `failed`; else the view of the answer, by the clocks it came with.
 */
export function viewOfRead(read: BriefRead): TodayView {
  if (read.status === 'failed') return { kind: 'failed' };
  if (!read.brief || read.receivedAt === null || !isBrief(read.brief)) return { kind: 'before' };
  return viewOf(read.brief, read.receivedAt, read.readAt ?? read.receivedAt);
}

/** The seconds left until the brief may be asked again; 0 once it may. */
export const secondsLeft = (retryAt: number | null, now: number): number => (retryAt === null ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1000)));

/** Where this device keeps the risk the person named. */
export const RISK_KEY = 'ryntra.futures.risk.v1';

/** The risk the field opens with until the person names one: the brief's own when none is named. */
export const RISK_START = '100';

const grouped = (text: string, mark: ',' | '.'): boolean => new RegExp(`^\\d{1,3}(?:\\${mark}\\d{3})+$`).test(text);

/**
 * The risk as the brief takes it: a positive amount of dollars as a person writes one in their language, null for
 * anything else. Spaces of any width group thousands («1 000»); in English a comma before three digits does too
 * («1,000», «1,000.50»), in Ukrainian a comma is the decimal mark («1000,50»); a point is a decimal mark in both. With
 * both marks, the last is the decimal one. Ryntra sets no ceiling.
 */
export function riskOf(text: string, lang: 'en' | 'uk' = 'en'): number | null {
  const plain = text.replace(/[\s\u00a0\u202f$]/g, '');
  if (!/^\d[\d.,]*$/.test(plain)) return null;
  const comma = plain.lastIndexOf(',');
  const point = plain.lastIndexOf('.');
  let normal: string;
  if (comma >= 0 && point >= 0) {
    const at = Math.max(comma, point);
    const head = plain.slice(0, at);
    const tail = plain.slice(at + 1);
    const mark = at === comma ? '.' : ',';
    if (!/^\d+$/.test(tail) || !(grouped(head, mark) || /^\d+$/.test(head))) return null;
    normal = `${head.split(mark).join('')}.${tail}`;
  } else if (comma >= 0 || point >= 0) {
    const mark = comma >= 0 ? ',' : '.';
    const parts = plain.split(mark);
    if (lang === 'en' && mark === ',' && grouped(plain, ',')) normal = parts.join('');
    else if (parts.length === 2 && parts[1]!.length > 0) normal = `${parts[0]}.${parts[1]}`;
    else return null;
  } else normal = plain;
  const value = Number(normal);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** A risk as this device keeps it: plain digits with a point, read the same in either language. */
export const riskKept = (value: number): string => String(value);

/** The address's mark that «Today» opens already reading: the desk's «Analyse again». */
export const AGAIN_PARAM = 'again';

/** The reading's address for a round and a language. */
export const readingHref = (computedAt: number, lang: 'en' | 'uk'): string => `/api/solana/futures/brief/reading?at=${computedAt}&lang=${lang}`;
