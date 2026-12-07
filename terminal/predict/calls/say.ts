import type { Side, Stance } from './model.ts';

/**
 * A call said to the agent's line: «стань за виклик на 20», «стань
 * проти виклику №42 на 10», «постав 20 на «так» у виклику», «back the call with 20», «bet against today's call 15»,
 * «stake 20 on yes in call #42». The line opens the call's page with its ticket filled — the side and the stake; the
 * person reads it and presses the one action there. Nothing here signs.
 *
 * Pure: the line, the page and the tests read it as it is.
 */
export type CallSay = Readonly<{
  /** With the agent or against it; null — a side said by its name, or none. */
  stance: Stance | null;
  /** «Yes» or «No» said by name; null — none. */
  side: Side | null;
  /** The stake as said, in USDC: «20», «12.5»; null — none said. */
  amount: string | null;
  /** The call's number when one is said: «№42», «#42», «call 42»; null — today's call. */
  n: number | null;
}>;

/** The call itself: «виклик», «виклику», «виклик дня»; «the call», «today's call», «call #42», «call of the day». */
const CALL_UK = /(?<![\p{L}\p{N}])виклик\p{L}*/iu;
const CALL_EN = /(?<![\p{L}\p{N}])(?:(?:the|this|today['’]?s?|agent['’]?s?|your|its)\s+call|call\s*(?:#|№|no\.?\s*|number\s*)\d{1,9}|call\s+of\s+the\s+day)(?![\p{L}\p{N}])/iu;

/** A word that puts money on it: stand, stake, bet, back, take, fade. */
const MOVE_UK = /(?<![\p{L}\p{N}])(?:стан\p{L}*|став\p{L}*|постав\p{L}*|ставк\p{L}*|бер\p{L}*|бери|візьми|підтрима\p{L}*|йди|іди|піду|за|проти)(?![\p{L}\p{N}])/iu;
const MOVE_EN = /(?<![\p{L}\p{N}])(?:back|stake|bet|take|fade|join|side|go|put|with|against|for)(?![\p{L}\p{N}])/iu;

const AGAINST = /(?<![\p{L}\p{N}])(?:проти|against|fade|опонуй)(?![\p{L}\p{N}])/iu;
const FOR = /(?<![\p{L}\p{N}])(?:за|підтрима\p{L}*|з\s+агентом|back|with|for|join)(?![\p{L}\p{N}])/iu;
const YES = /(?<![\p{L}\p{N}])(?:так|yes)(?![\p{L}\p{N}])/iu;
const NO = /(?<![\p{L}\p{N}])(?:ні|no)(?![\p{L}\p{N}])/iu;

/** The call's number, only with its mark: «№42», «#42», «номер 42», «no. 42» — a bare number is the stake. */
const NUMBER = /(?:№|#|(?<![\p{L}])(?:номер|no\.|number)\s*)\s*(\d{1,9})(?![\d.,])/iu;
/** The stake: «20», «$20», «20 USDC», «12,5 доларів», «на 20». */
const AMOUNT = /(?<![\p{L}\p{N}#№.,])\$?\s?(\d{1,9}(?:[.,]\d{1,6})?)(?![\d])/u;

/** «Yes» / «No» said as the side, in quotes or not, never inside another word. */
function sideSaid(text: string): Side | null {
  const yes = YES.test(text);
  const no = NO.test(text);
  if (yes === no) return null;
  return yes ? 'yes' : 'no';
}

/**
 * A call the sentence asks to stake on, or null when it asks for none. A sentence that only names a call — «what is
 * today's call?» — is a question, not a stake: it needs a word that puts money on it, a side or a sum.
 */
export function readCallSay(input: string): CallSay | null {
  const said = input.trim().replace(/[«»"“”„]/gu, ' ');
  if (!said || /\?\s*$/u.test(said)) return null;
  const uk = CALL_UK.test(said);
  const en = CALL_EN.test(said);
  if (!uk && !en) return null;
  const numbered = NUMBER.exec(said);
  const n = numbered ? Number(numbered[1]) : null;
  const rest = numbered ? said.slice(0, numbered.index) + ' ' + said.slice(numbered.index + numbered[0].length) : said;
  const amountFound = AMOUNT.exec(rest);
  const amount = amountFound && Number(amountFound[1]!.replace(',', '.')) > 0 ? amountFound[1]!.replace(',', '.') : null;
  const side = sideSaid(rest);
  const stance = side ? null : AGAINST.test(rest) ? 'against' : FOR.test(rest) ? 'for' : null;
  const moved = (uk && MOVE_UK.test(rest)) || (en && MOVE_EN.test(rest));
  if (!moved && !side && !amount) return null;
  return { stance: stance ?? (side ? null : 'for'), side, amount, n };
}
