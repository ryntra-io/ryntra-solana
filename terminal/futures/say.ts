/**
 * A perpetual said to the agent's line: «лонг SOL 5x на
 * 50», «short BTC with 100 at 3x», «шорт біток на 100 з плечем 3» — the side, the market, the leverage and the money put
 * in. The line opens the market's Futures screen with its ticket filled; the person reads it and presses Long or Short
 * — nothing here signs, and an agent with a budget never trades a perpetual by itself.
 *
 * The money said is what the person puts in — the margin — so «5x on 50» is a $250 position with $50 of margin, as the
 * ticket's Margin line then shows. Pure: the line, the screen and the tests read it as it is.
 */

export type PerpSide = 'long' | 'short';

export type PerpSay = Readonly<{
  side: PerpSide;
  /** The market's symbol as Phoenix spells it, upper case: «SOL», «BTC». */
  symbol: string;
  /** The leverage said, a whole number from 1; null — the ticket's own. */
  leverage: number | null;
  /** The dollars put in, as plain text («50», «12.5»); null — none said. */
  usd: string | null;
  /**
   * A stop and a take profit said as a move from the price, per cent: «стоп −5 %», «stop 5%», «тейк +10 %»,
   * «tp 10%». The ticket turns them into prices at the mark it stands at; the person reads them before signing.
   */
  stopPercent?: number | null;
  takePercent?: number | null;
}>;

/** The words a market goes by, in both languages; any other market by its ticker. */
const NAMES: Readonly<Record<string, string>> = {
  sol: 'SOL',
  solana: 'SOL',
  сол: 'SOL',
  сола: 'SOL',
  солу: 'SOL',
  солі: 'SOL',
  солана: 'SOL',
  солани: 'SOL',
  солану: 'SOL',
  btc: 'BTC',
  bitcoin: 'BTC',
  біткоїн: 'BTC',
  біткоїна: 'BTC',
  біткоїну: 'BTC',
  біткоін: 'BTC',
  біток: 'BTC',
  бітка: 'BTC',
  бітку: 'BTC',
  eth: 'ETH',
  ether: 'ETH',
  ethereum: 'ETH',
  ефір: 'ETH',
  ефіру: 'ETH',
  ефіріум: 'ETH',
  ефіріуму: 'ETH',
  етер: 'ETH',
};

/** Markets known well enough that the side and the name alone are a trade: «лонг SOL». Any other needs a number too. */
const KNOWN = new Set(['SOL', 'BTC', 'ETH', 'JUP', 'JTO', 'PYTH', 'RAY', 'BONK', 'WIF', 'TRUMP', 'PENGU', 'MET', 'HYPE', 'SUI', 'XRP', 'DOGE']);

/** Words that are never a market's name. */
const FILLER = new Set(
  [
    'на', 'за', 'з', 'із', 'зі', 'по', 'в', 'у', 'до', 'і', 'й', 'та', 'мені', 'мене', 'будь', 'ласка', 'відкрий', 'відкрити',
    'відкрию', 'зроби', 'постав', 'став', 'давай', 'позицію', 'позиція', 'позиції', 'ф’ючерс', "ф'ючерс", 'ф’ючерси', "ф'ючерси",
    'плечем', 'плече', 'плечі', 'плеча', 'плечо', 'доларів', 'долари', 'долар', 'долара', 'баксів', 'бакси', 'бакса', 'бакс',
    'usd', 'usdc', 'usdt', 'dollars', 'dollar', 'bucks', 'with', 'on', 'for', 'at', 'of', 'a', 'an', 'the', 'open', 'go', 'please',
    'me', 'my', 'position', 'perp', 'perps', 'perpetual', 'leverage', 'lev', 'x', 'х', 'and', 'margin', 'маржа', 'маржею',
    'buy', 'sell', 'купи', 'продай', 'market', 'ринок', 'by', 'to', 'in', 'into', 'size', 'розмір', 'it', 'now', 'зараз',
  ].map((word) => word.toLowerCase()),
);

/** Words before «long» that make it no trade: «how long», «so long», «too long». */
const NOT_SIDE_BEFORE = /(?:how|so|as|too|no|any|this|that|very|how's)\s*$/iu;

const SIDE = /(?<![\p{L}\p{N}])(long|лонг\p{L}*|short|шорт\p{L}*)(?![\p{L}\p{N}])/iu;

/** «5x», «x5», «×5», «5х» (Cyrillic), «з плечем 5», «плече 5», «leverage 5», «5 leverage», «at 5x». */
const LEVERAGE = [
  /(?<![\p{L}\p{N}.,])(\d{1,3})\s*[xх×](?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])[xх×]\s*(\d{1,3})(?!\p{N}|[.,]\p{N})/iu,
  /(?<![\p{L}\p{N}])(?:плеч\p{L}*|leverage|lev)\s*(?:of\s*|в\s*)?[xх×]?\s*(\d{1,3})(?!\p{N}|[.,]\p{N})/iu,
  /(?<![\p{L}\p{N}.,])(\d{1,3})\s*(?:плеч\p{L}*|leverage)(?![\p{L}])/iu,
];

const NUMBER = String.raw`(\d[\d\s  ]*(?:[.,]\d+)?)`;
/** «$50», «50$», «50 usd», «50 доларів», «на 50», «for 100», «with 100». */
const AMOUNT = [
  new RegExp(String.raw`\$\s*${NUMBER}`, 'iu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}.,])${NUMBER}\s*(?:\$|usd[ct]?|доларів|долари|долар\p{L}*|баксів|бакс\p{L}*|dollars?|bucks)(?![\p{L}])`, 'iu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:на|за|for|with|on|of)\s+${NUMBER}(?!\s*(?:[xх×]|плеч|leverage|%))(?![\p{L}\p{N}])`, 'iu'),
];

/** «стоп −5 %», «stop-loss 5%», «sl -3,5 %», «стоп-лос 5 відсотків»: the stop's distance from the price, per cent. */
const PERCENT = String.raw`(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:%|відсот\p{L}*|percent)`;
const STOP = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:стоп(?:[-\s]?лос\p{L}*)?|stop(?:[-\s]?loss)?|sl)\s*(?:на\s*|at\s*)?[−–-]?\s*${PERCENT}`, 'iu');
/** «тейк +10 %», «take profit 10%», «tp 8%», «тейк-профіт 10 відсотків». */
const TAKE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:тейк(?:[-\s]?профіт\p{L}*)?|take(?:[-\s]?profit)?|tp)\s*(?:на\s*|at\s*)?\+?\s*${PERCENT}`, 'iu');

/** A move per cent a stop or a take may stand at: above zero, under a hundred. */
function percentOf(text: string): number | null {
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value > 0 && value < 100 ? value : null;
}

/** A number as the ticket's field takes it: digits and one point, never zero; null for anything else. */
function plainNumber(text: string): string | null {
  const bare = text.replace(/[\s  ]/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(bare)) return null;
  const value = Number(bare);
  if (!Number.isFinite(value) || value <= 0) return null;
  return bare.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** What a perpetual's sentence says, or null when it is no perpetual's: a side and a market, at least. */
export function readPerp(sentence: string): PerpSay | null {
  let text = ` ${sentence.normalize('NFC').trim()} `;
  if (!text.trim() || /\?\s*$/u.test(text)) return null;
  const side = SIDE.exec(text);
  if (!side) return null;
  if (/^long$/iu.test(side[1]!) && NOT_SIDE_BEFORE.test(text.slice(0, side.index))) return null;
  const sideOf: PerpSide = /^(long|лонг)/iu.test(side[1]!) ? 'long' : 'short';
  text = `${text.slice(0, side.index)} ${text.slice(side.index + side[0].length)}`;

  // The stop and the take first: their per cent is never the money, the leverage or a market's name.
  let stopPercent: number | null = null;
  let takePercent: number | null = null;
  const stop = STOP.exec(text);
  if (stop) {
    stopPercent = percentOf(stop[1]!);
    text = `${text.slice(0, stop.index)} ${text.slice(stop.index + stop[0].length)}`;
  }
  const take = TAKE.exec(text);
  if (take) {
    takePercent = percentOf(take[1]!);
    text = `${text.slice(0, take.index)} ${text.slice(take.index + take[0].length)}`;
  }

  let leverage: number | null = null;
  for (const rule of LEVERAGE) {
    const hit = rule.exec(text);
    if (!hit) continue;
    const value = Number(hit[1]);
    if (Number.isInteger(value) && value >= 1 && value <= 1000) leverage = value;
    text = `${text.slice(0, hit.index)} ${text.slice(hit.index + hit[0].length)}`;
    break;
  }

  let usd: string | null = null;
  for (const rule of AMOUNT) {
    const hit = rule.exec(text);
    if (!hit) continue;
    usd = plainNumber(hit[1]!);
    text = `${text.slice(0, hit.index)} ${text.slice(hit.index + hit[0].length)}`;
    if (usd) break;
  }

  const words = text
    .split(/[^\p{L}\p{N}'’$]+/u)
    .map((word) => word.replace(/^\$+/u, ''))
    .filter(Boolean);
  let symbol: string | null = null;
  for (const word of words) {
    const lower = word.toLowerCase();
    if (FILLER.has(lower) || /^\d/u.test(word)) continue;
    const named = NAMES[lower];
    if (named) {
      symbol = named;
      break;
    }
    if (/^[A-Za-z][A-Za-z0-9]{1,9}$/u.test(word)) {
      symbol = word.toUpperCase();
      break;
    }
  }
  if (!symbol) return null;
  // A market the line does not know well is a trade only with a number said: «short story» is no position.
  if (!KNOWN.has(symbol) && leverage === null && usd === null) return null;
  return { side: sideOf, symbol, leverage, usd, ...(stopPercent !== null ? { stopPercent } : {}), ...(takePercent !== null ? { takePercent } : {}) };
}

/**
 * The stop and the take said as per cent, as prices at the mark the ticket stands at: a long's stop under it and its
 * take above, a short's the other way. Null legs where nothing was said or there is no mark.
 */
export function legsFor(said: Pick<PerpSay, 'side' | 'stopPercent' | 'takePercent'>, markUsd: number | null): Readonly<{ sl: number | null; tp: number | null }> {
  if (markUsd === null || !(markUsd > 0)) return { sl: null, tp: null };
  const long = said.side === 'long';
  const sl = said.stopPercent ? markUsd * (1 + ((long ? -1 : 1) * said.stopPercent) / 100) : null;
  const tp = said.takePercent ? markUsd * (1 + ((long ? 1 : -1) * said.takePercent) / 100) : null;
  return { sl: sl !== null && sl > 0 ? sl : null, tp: tp !== null && tp > 0 ? tp : null };
}

/**
 * The position's dollars the ticket's Size takes: the money put in times the leverage the ticket stands at (the market's
 * most may have lowered the one said), as plain text with at most two decimals; null without money said.
 */
export function sizeFor(said: Pick<PerpSay, 'usd'>, leverage: number): string | null {
  if (!said.usd || !Number.isFinite(leverage) || leverage < 1) return null;
  const cents = Math.floor(Number(said.usd) * leverage * 100 + 1e-6);
  if (!Number.isFinite(cents) || cents <= 0) return null;
  const whole = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}
