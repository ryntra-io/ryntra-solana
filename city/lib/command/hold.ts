/**
 * «Hold my coins above ×N until <when>» (Conviction Pool, `docs/research/conviction-pool-2026-11-20/REPORT.md`
 * §3 p. 5): the part of a sentence that asks the agent to keep the person's coins as a ladder in a DLMM Pro pool, sold
 * only above a multiple of the price, under a lock for a term. English and Ukrainian, with the Russian a Ukrainian phone
 * often types: «launch me a token Kite and hold my coins above 2x until summer», «тримай мої KITE вище ×1,25 пів року».
 *
 * Pure: no store, no wallet, no network, no clock. What is said is kept as said — the multiple and the term — and the
 * engine's own steps are picked from it: the nearest multiple of ×1.25 · ×2 · ×5, and, once a moment is given, the
 * nearest lock of 3 · 6 · 12 months (`lockOf`). The person is told which were taken (`HoldAsk.x`, `lockOf`).
 *
 * The steps are the Conviction Pool's engine's;
 * nothing here builds, signs or sends.
 */

/** The multiples of the price the engine sells above, smallest first. */
export const HOLD_XS = [1.25, 2, 5] as const;
export type HoldX = (typeof HOLD_XS)[number];
/** The locks the engine takes, in months. */
export const HOLD_MONTHS = [3, 6, 12] as const;
export type HoldMonths = (typeof HOLD_MONTHS)[number];
/** What the engine takes when the sentence names no multiple, or no term. */
export const HOLD_X_DEFAULT: HoldX = 1.25;
export const HOLD_MONTHS_DEFAULT: HoldMonths = 6;

/**
 * The term as said, without a clock: a count of months («for 6 months», «пів року»), or a moment of the calendar — a
 * month's first day («until June», «до літа» — the season's first month), a day («до 01.06.2027»), or the year's end.
 */
export type HoldTerm =
  | Readonly<{ kind: 'months'; months: number }>
  | Readonly<{ kind: 'until'; month: number; day: number; year: number | null }>;

export type HoldAsk = Readonly<{
  /** The multiple taken: the nearest of the engine's to what was said, or its default. */
  x: HoldX;
  /** The multiple as said; null — none was. */
  xSaid: number | null;
  /** The term as said; null — none was (the engine's default lock). */
  term: HoldTerm | null;
}>;

/** What the reader found in a sentence: the ask, the sentence without its words, and the coin the clause names. */
export type HoldReading = Readonly<{
  ask: HoldAsk;
  /** The sentence without the hold clause and the word that joined it: «launch me a token Kite». */
  rest: string;
  /** The words between «hold» and «above» — «my coins», «мої KITE» — as written. */
  what: string;
}>;

/* ------------------------------------------------------------------------------------------------ The words */

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';

/** «Hold», «keep», «тримай», «утримуй», «держи». */
const HOLD = new RegExp(`${B}(?:hold|keep|тримай\\p{L}*|тримати|утримуй\\p{L}*|утримати|держи|держать|держите)${E}`, 'iu');
/** «Above», «over», «not below», «вище», «понад», «не нижче», «выше». */
const ABOVE = new RegExp(`${B}(?:above|over|at\\s+least|not\\s+below|no\\s+lower\\s+than|вище|понад|не\\s+нижче|щонайменше|выше|не\\s+ниже)${E}`, 'iu');
/** A multiple: «2x», «x2», «×1,25», «2х» (a Cyrillic х), «у 2 рази», «2 times». */
const MULTIPLE = new RegExp(
  `(?:${B}[x×х]\\s*(\\d+(?:[.,]\\d+)?)${E}|${B}(\\d+(?:[.,]\\d+)?)\\s*(?:[x×х]|рази?|разів|раз|times)${E})`,
  'iu',
);
/** «Double», «вдвічі»: twice the price. */
const DOUBLE = new RegExp(`${B}(?:double|twice|вдвічі|удвічі|вдвое|вдвоє)${E}`, 'iu');
/** The word that joins the clause to the rest: «and», «і», «й», «та», «a», a comma, «then». */
const JOIN = /(?:\s*,\s*|\s+)(?:(?:and|then|also|і|й|та|а|потім|и|затем)\s+)?$/iu;

const MONTH_WORDS: readonly (readonly [RegExp, number])[] = [
  [/^(?:jan(?:uary)?|січ\p{L}*|январ\p{L}*)$/iu, 0],
  [/^(?:feb(?:ruary)?|лют\p{L}*|феврал\p{L}*)$/iu, 1],
  [/^(?:mar(?:ch)?|берез\p{L}*|март\p{L}*)$/iu, 2],
  [/^(?:apr(?:il)?|квіт\p{L}*|апрел\p{L}*)$/iu, 3],
  [/^(?:may|трав\p{L}*|ма[йя])$/iu, 4],
  [/^(?:june?|черв\p{L}*|июн\p{L}*)$/iu, 5],
  [/^(?:july?|лип\p{L}*|июл\p{L}*)$/iu, 6],
  [/^(?:aug(?:ust)?|серп\p{L}*|август\p{L}*)$/iu, 7],
  [/^(?:sep(?:t(?:ember)?)?|верес\p{L}*|сентябр\p{L}*)$/iu, 8],
  [/^(?:oct(?:ober)?|жовт\p{L}*|октябр\p{L}*)$/iu, 9],
  [/^(?:nov(?:ember)?|листопад\p{L}*|ноябр\p{L}*)$/iu, 10],
  [/^(?:dec(?:ember)?|груд\p{L}*|декабр\p{L}*)$/iu, 11],
];
/** A season's first month: summer — June, autumn — September, winter — December, spring — March. */
const SEASONS: readonly (readonly [RegExp, number])[] = [
  [/^(?:summer|summertime|літ\p{L}*|лет\p{L}*)$/iu, 5],
  [/^(?:autumn|fall|осен\p{L}*|осін\p{L}*)$/iu, 8],
  [/^(?:winter|зим\p{L}*)$/iu, 11],
  [/^(?:spring|весн\p{L}*)$/iu, 2],
];

/** «Until», «till», «to», «by», «до», «по». */
const UNTIL = new RegExp(`${B}(?:until|till|til|up\\s+to|through|by|to|до|по|аж\\s+до)\\s+`, 'iu');
/** «For», «на», «протягом», «впродовж», «в течение» — before a count of time; or none at all («6 months»). */
const FOR = `(?:${B}(?:for|на|протягом|впродовж|продовж|в\\s+течение|на\\s+протяжении)\\s+)?`;
const COUNT = '(a|an|one|one\\s+and\\s+a\\s+half|один|одна|одну|два|дві|три|чотири|шість|дванадцять)';
const UNITS = `(months?|mo|mos|міс\\p{L}*|мес\\p{L}*|years?|yrs?|рок\\p{L}*|рік|років|года?|лет|weeks?|тиж\\p{L}*|недел\\p{L}*|days?|дн\\p{L}*|день|дні|днів)`;
const SPAN = new RegExp(`${FOR}${B}(?:(\\d{1,3})\\s*|${COUNT}\\s+)${UNITS}${E}`, 'iu');
/** Half a year, a year, a quarter — without a count. */
const HALF_YEAR = new RegExp(`${FOR}${B}(?:half\\s+a\\s+year|a\\s+half[-\\s]year|six\\s+months|пів\\s*року|півроку|полгода|пол\\s+года)${E}`, 'iu');
const A_YEAR = new RegExp(`${FOR}${B}(?:a\\s+year|one\\s+year|year|рік|один\\s+рік)${E}`, 'iu');
const A_QUARTER = new RegExp(`${FOR}${B}(?:a\\s+quarter|quarter|квартал|три\\s+місяці|three\\s+months)${E}`, 'iu');
/** «Until the end of the year», «до кінця року». */
const YEAR_END = new RegExp(`${B}(?:(?:until|till|to|by)\\s+(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?year|year[-\\s]end|до\\s+кінця\\s+року|до\\s+конца\\s+года)${E}`, 'iu');
/** A date: «01.06.2027», «1/6/2027», «2027-06-01». */
const DATE_DMY = new RegExp(`${B}(\\d{1,2})[./](\\d{1,2})[./](\\d{4})${E}`, 'u');
const DATE_ISO = new RegExp(`${B}(\\d{4})-(\\d{2})-(\\d{2})${E}`, 'u');

const COUNT_WORDS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, один: 1, одна: 1, одну: 1, два: 2, дві: 2, три: 3, чотири: 4, шість: 6, дванадцять: 12,
  'one and a half': 1.5,
};

const number = (text: string) => Number(text.replace(',', '.'));

/* ------------------------------------------------------------------------------------------------ Reading */

/** The engine's multiple nearest to the one said — by ratio, so ×3 is ×2 and ×4 is ×5; a tie goes to the higher. */
export function nearestX(said: number): HoldX {
  let best: HoldX = HOLD_XS[0];
  for (const x of HOLD_XS) if (Math.abs(Math.log(said / x)) <= Math.abs(Math.log(said / best))) best = x;
  return best;
}

/** The engine's lock nearest to a term in months; a tie goes to the longer — the coins are held at least as long as asked. */
export function nearestMonths(months: number): HoldMonths {
  let best: HoldMonths = HOLD_MONTHS[0];
  for (const m of HOLD_MONTHS) if (Math.abs(months - m) <= Math.abs(months - best)) best = m;
  return best;
}

/** The term said in a piece of the sentence, or null. */
export function termOf(text: string): HoldTerm | null {
  const iso = DATE_ISO.exec(text);
  if (iso) return dateTerm(Number(iso[3]), Number(iso[2]), Number(iso[1]));
  const dmy = DATE_DMY.exec(text);
  if (dmy) return dateTerm(Number(dmy[1]), Number(dmy[2]), Number(dmy[3]));
  if (YEAR_END.test(text)) return { kind: 'until', month: 11, day: 31, year: null };
  if (HALF_YEAR.test(text)) return { kind: 'months', months: 6 };
  if (A_QUARTER.test(text)) return { kind: 'months', months: 3 };
  const span = SPAN.exec(text);
  if (span) {
    const count = span[1] !== undefined ? Number(span[1]) : (COUNT_WORDS[span[2]!.toLowerCase().replace(/\s+/gu, ' ')] ?? null);
    const unit = span[3]!.toLowerCase();
    if (count !== null && count > 0) {
      if (/^(?:y|рок|рік|рок|год|лет)/u.test(unit)) return { kind: 'months', months: count * 12 };
      if (/^(?:w|тиж|недел)/u.test(unit)) return { kind: 'months', months: (count * 7) / 30.4375 };
      if (/^(?:d|дн|день|дні)/u.test(unit)) return { kind: 'months', months: count / 30.4375 };
      return { kind: 'months', months: count };
    }
  }
  if (A_YEAR.test(text) && !UNTIL.test(text)) return { kind: 'months', months: 12 };
  // «until summer», «до червня», «by March 2027»: the first word after «until» that names a month or a season.
  const until = UNTIL.exec(text);
  if (until) {
    const words = text.slice(until.index + until[0].length).split(/\s+/u).map((w) => w.replace(/[«»"'“”,.!?;:()]/gu, ''));
    for (let i = 0; i < Math.min(words.length, 3); i += 1) {
      const word = words[i]!;
      const season = SEASONS.find(([re]) => re.test(word));
      const month = MONTH_WORDS.find(([re]) => re.test(word));
      const named = season?.[1] ?? month?.[1];
      if (named === undefined) continue;
      const yearWord = words[i + 1];
      const year = yearWord && /^\d{4}$/u.test(yearWord) ? Number(yearWord) : null;
      return { kind: 'until', month: named, day: 1, year };
    }
  }
  return null;
}

function dateTerm(day: number, month: number, year: number): HoldTerm | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return null;
  return { kind: 'until', month: month - 1, day, year };
}

/** The months from `now` to the term's moment; null when the moment has passed or cannot be read. */
export function monthsOf(term: HoldTerm, now: Date): number | null {
  if (term.kind === 'months') return term.months > 0 ? term.months : null;
  const at = new Date(now.getTime());
  at.setHours(0, 0, 0, 0);
  at.setDate(1);
  at.setFullYear(term.year ?? now.getFullYear(), term.month, term.day);
  // A month named without a year is the next one to come: «until June» in November is next year's June.
  if (term.year === null && at.getTime() <= now.getTime()) at.setFullYear(at.getFullYear() + 1);
  const days = (at.getTime() - now.getTime()) / 86_400_000;
  return days > 0 ? days / 30.4375 : null;
}

/** The lock taken for what was said, at the moment it is read: the nearest of the engine's, or its default. */
export function lockOf(term: HoldTerm | null, now: Date): HoldMonths {
  const months = term ? monthsOf(term, now) : null;
  return months === null ? HOLD_MONTHS_DEFAULT : nearestMonths(months);
}

/**
 * The hold clause of a sentence — «hold» (or «keep», «тримай»…), the coins, «above», a multiple, and a term — or null
 * when the sentence asks nothing of the kind. Without «above» and a multiple a «hold» is not this ask: «hold my SOL»
 * keeps its old meaning. The clause runs from «hold» to the multiple or to the term, whichever comes later.
 */
export function readHold(input: string): HoldReading | null {
  const text = input.trim();
  const hold = HOLD.exec(text);
  if (!hold) return null;
  const after = text.slice(hold.index + hold[0].length);
  const above = ABOVE.exec(after);
  if (!above) return null;
  const tail = after.slice(above.index + above[0].length);
  const multiple = MULTIPLE.exec(tail);
  const double = DOUBLE.exec(tail);
  const said = multiple ? number(multiple[1] ?? multiple[2]!) : double ? 2 : null;
  // A multiple of one or less is no ladder above the price: not this ask.
  if (said === null || !Number.isFinite(said) || said <= 1) return null;
  const xEnd = multiple ? multiple.index + multiple[0].length : double!.index + double![0].length;
  const what = after.slice(0, above.index);
  // The clause after the multiple runs to the next comma or «and»: a term there is the hold's, never another clause's.
  const after_x = tail.slice(xEnd);
  const termText = after_x.slice(0, clauseEnd(after_x));
  const term = termOf(termText) ?? termOf(what);
  // A term — read or not («till next year») — is the clause's own: it never stays in the coin's name.
  const termEnd = termOf(termText) || TERM_START.test(termText) ? termText.length : 0;
  const start = hold.index;
  const end = hold.index + hold[0].length + above.index + above[0].length + xEnd + termEnd;
  const before = text.slice(0, start).replace(JOIN, '');
  const rest = `${before} ${text.slice(end)}`.replace(/\s+/gu, ' ').replace(/^[\s,.;]+|[\s,.;]+$/gu, '').trim();
  return { ask: { x: nearestX(said), xSaid: said, term }, rest, what: what.trim() };
}

/** A term's first word: «until», «for», «до», «на», «протягом». */
const TERM_START = /^\s*(?:until|till|til|by|to|through|for|до|по|на|протягом|впродовж|аж)(?![\p{L}\p{N}])/iu;

/** How much of the text after the multiple the term takes: up to the next comma, «and», or the end. */
function clauseEnd(text: string): number {
  const stop = text.search(/;|,(?!\d)|\s(?:and|і|й|та|then|потім)\s/iu);
  return stop < 0 ? text.length : stop;
}
