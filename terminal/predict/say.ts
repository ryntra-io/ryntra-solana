/**
 * A market asked of the agent's line: «створи ринок: Чи буде сніг у Києві до 31 грудня», «create a market: Will it
 * snow in Kyiv by Dec 31» — the question, and the end where one is said after «до», «by» or «until». The line opens the
 * creation's form with both filled; the person sets the rest, reads the review and signs there — nothing here signs.
 *
 * Pure: the line, the form and the tests read it as it is. Dates are read in the person's own zone.
 */

export type MarketSay = Readonly<{
  /** The question as said, without the words that asked for the market and without its end. */
  question: string;
  /** The end, ms since the epoch; null — none said, or one already past. */
  endsAt: number | null;
}>;

/** «create / make / launch / start a (new) (prediction) market», and «open a prediction market». */
const ASK_EN = /^(?:please\s+)?(?:(?:create|make|launch|start)\s+(?:me\s+)?(?:a\s+|the\s+)?(?:new\s+)?(?:prediction\s+)?market|open\s+(?:me\s+)?(?:a\s+|the\s+)?(?:new\s+)?prediction\s+market)(?![\p{L}\p{N}])\s*[:,—–-]?\s*(.*)$/isu;
/** «створи / зроби / запусти (мені) (новий) ринок (прогнозів)», і «відкрий ринок прогнозів». */
const ASK_UK = /^(?:будь\s+ласка,?\s+)?(?:(?:створи(?:ти)?|зроби(?:ти)?|запусти(?:ти)?)\s+(?:мені\s+)?(?:новий\s+)?ринок(?:\s+прогноз\p{L}*)?|відкри(?:й|ти)\s+(?:мені\s+)?(?:новий\s+)?ринок\s+прогноз\p{L}*)(?![\p{L}\p{N}])\s*[:,—–-]?\s*(.*)$/isu;

const MONTHS: Readonly<Record<string, number>> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
  січня: 0, січ: 0, лютого: 1, лют: 1, березня: 2, бер: 2, квітня: 3, квіт: 3, травня: 4, трав: 4, червня: 5, черв: 5, липня: 6, лип: 6, серпня: 7, серп: 7, вересня: 8, вер: 8, жовтня: 9, жовт: 9, листопада: 10, лист: 10, грудня: 11, груд: 11,
};

/** A day of the week by its name, as «by Friday» and «до п'ятниці» say it: 0 — Sunday. */
const WEEKDAYS: Readonly<Record<string, number>> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  неділі: 0, понеділка: 1, вівторка: 2, середи: 3, четверга: 4, "п'ятниці": 5, 'п’ятниці': 5, пятниці: 5, суботи: 6,
};

type Clock = Readonly<{ hour: number; minute: number }>;
/** A day named with no time ends with that day. */
const DAY_END: Clock = { hour: 23, minute: 59 };

/** «18:00», «at 18:00», «о 18:00» at the end of a date; the date without it, and the time. */
function splitTime(text: string): Readonly<{ rest: string; clock: Clock | null }> {
  const found = /(?:,?\s+(?:at|о|об|в)\s+|,?\s+)(\d{1,2}):(\d{2})\s*$/iu.exec(text);
  if (!found) return { rest: text, clock: null };
  const hour = Number(found[1]);
  const minute = Number(found[2]);
  if (hour > 23 || minute > 59) return { rest: text, clock: null };
  return { rest: text.slice(0, found.index).trim(), clock: { hour, minute } };
}

const at = (year: number, month: number, day: number, clock: Clock): number | null => {
  const date = new Date(year, month, day, clock.hour, clock.minute, 0, 0);
  // «31 February» is no day: the calendar would roll it into March.
  return date.getMonth() === month && date.getDate() === day ? date.getTime() : null;
};

/** A day and a month with no year: this year's, or the next one's when this year's has passed. */
function thisOrNext(month: number, day: number, clock: Clock, now: Date): number | null {
  const here = at(now.getFullYear(), month, day, clock);
  return here !== null && here > now.getTime() ? here : at(now.getFullYear() + 1, month, day, clock);
}

/** A date as a person says it, in their own zone; null when the words are no date. */
export function readEnd(text: string, now: Date): number | null {
  const { rest, clock } = splitTime(text.trim().replace(/[.?!]+$/u, '').trim());
  const time = clock ?? DAY_END;
  const said = rest.toLowerCase().replace(/^the\s+/u, '');
  let found: RegExpExecArray | null;
  if ((found = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(said))) return at(Number(found[1]), Number(found[2]) - 1, Number(found[3]), time);
  // «15.01», «15.01.2027», «1/5/2027». With no year the month takes two digits: «до 1.5» is a number, not the 1st of May.
  if ((found = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?$/u.exec(said)) && (found[3] || found[2]!.length === 2)) {
    const day = Number(found[1]);
    const month = Number(found[2]) - 1;
    if (month < 0 || month > 11) return null;
    if (!found[3]) return thisOrNext(month, day, time, now);
    return at(found[3].length === 2 ? 2000 + Number(found[3]) : Number(found[3]), month, day, time);
  }
  // «31 грудня», «31 December 2026», «31st of December».
  if ((found = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([\p{L}'’]+)\.?(?:,?\s+(\d{4}))?(?:\s+року)?$/u.exec(said)) && found[2]! in MONTHS) {
    const month = MONTHS[found[2]!]!;
    return found[3] ? at(Number(found[3]), month, Number(found[1]), time) : thisOrNext(month, Number(found[1]), time, now);
  }
  // «December 31», «Dec 31, 2026».
  if ((found = /^([\p{L}]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/u.exec(said)) && found[1]! in MONTHS) {
    const month = MONTHS[found[1]!]!;
    return found[3] ? at(Number(found[3]), month, Number(found[2]), time) : thisOrNext(month, Number(found[2]), time, now);
  }
  const day = (plus: number) => at(now.getFullYear(), now.getMonth(), now.getDate() + plus, time) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() + plus, time.hour, time.minute).getTime();
  if (said === 'tomorrow' || said === 'завтра') return day(1);
  if (said === 'today' || said === 'tonight' || said === 'сьогодні' || said === 'кінця дня' || said === 'end of the day' || said === 'end of day') return day(0);
  if (said in WEEKDAYS) return day((WEEKDAYS[said]! - now.getDay() + 7) % 7 || 7);
  if (/^(end of (the )?week|кінця тижня)$/u.test(said)) return day((7 - now.getDay()) % 7);
  if (/^(end of (the )?month|кінця місяця)$/u.test(said)) return new Date(now.getFullYear(), now.getMonth() + 1, 0, time.hour, time.minute).getTime();
  if (/^(end of (the )?year|кінця року|new year|нового року)$/u.test(said)) return at(now.getFullYear(), 11, 31, time);
  return null;
}

/** The question without the marks that wrapped it. */
function plain(text: string): string {
  return text
    .trim()
    .replace(/^[«"“”'‘’]+|[»"“”'‘’]+$/gu, '')
    .replace(/[\s,;:—–-]+$/u, '')
    .trim();
}

/**
 * The market a sentence asks for, or null when it asks for none. The end is the last «до …», «by …», «until …» whose
 * words are a date still ahead; a «до» that is no date stays in the question.
 */
export function readCreateMarket(input: string, now: Date = new Date()): MarketSay | null {
  const said = input.trim();
  const asked = ASK_EN.exec(said) ?? ASK_UK.exec(said);
  if (!asked) return null;
  const rest = (asked[1] ?? '').trim();
  const ends = [...rest.matchAll(/(?:^|\s)(?:до|по|by|until|till|before)\s+/giu)];
  for (const mark of ends.reverse()) {
    const end = readEnd(rest.slice(mark.index + mark[0].length), now);
    if (end === null || end <= now.getTime()) continue;
    const question = plain(rest.slice(0, mark.index));
    // A question asked with its mark keeps it: «…by Dec 31?» is «…?» with the end set apart.
    return { question: /\?\s*$/u.test(rest) && question && !question.endsWith('?') ? `${question}?` : question, endsAt: end };
  }
  return { question: plain(rest), endsAt: null };
}
