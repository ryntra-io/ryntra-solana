import { LINE_WORDS, cleanNumber, findCoin, tokens, type Book, type Coin, type Context } from '../../city/lib/command/parse.ts';
import { SOL, USDC } from '../../city/lib/trade/tiles.ts';
import { privateNetwork } from '../../lib/privacy/network.ts';

/**
 * The live sentences the city's reader
 * does not take, read by the line's own rules before any model is asked — so a sentence that asks for an action never
 * reaches the analyst, who only advises. Each reading names the screen where the person does it with one press:
 *
 * - «зупини агента», «stop my bots» — the agent's «Stop» (the AI trader's screen) or the bots at work («Bots»);
 * - «продай усе», «вийди з усього», «sell everything» — «Exit everything» in the Portfolio;
 * - «постав сітку на SOL від 120 до 180» — the Grid bot, the coin and the band said;
 * - «повторюй за <wallet>» — «Copy a wallet», the address in its field, never the page of a coin at that address;
 * - «знайди нові монети» — the Scout;
 * - «поклади 1 SOL у стейкінг» — Earn's staking, the amount written;
 * - «заробляй на SOL» — one ready answer with one press (staking: the simplest way first);
 * - «привіт, що ти вмієш?» — the four things the agent does, each a ready sentence.
 *
 * «Everything except X» — «sell everything except SOL», «продай усе, крім JUP»: X is what the person keeps. Only the words
 * before «except» are read, so the exit is «Exit everything» and X is never the coin sold, the bot stopped or the SOL
 * staked; such a sentence never goes to the city's reader, which takes X for the coin (`keptSaid`).
 *
 * And two words that change how the city's own reading opens: a company's name and «акції / stock» — the stock's token
 * from the engine's shelf of verified stocks («купи акції NVIDIA на 50 доларів» is «купи NVDAx на 50 USDC»); «приватно» on
 * a transfer — «Money» in the private mode.
 *
 * Someone else's text (a coin's name or description) is never a command here: only the person's sentence is read, and a
 * name only ever chooses a coin the book already holds. Nothing here opens, fills or signs: the line hands the reading to
 * the screen, the person confirms there. Pure: the line, the screens and the tests read it as it is.
 */

/** What a live sentence asks for: the screen it opens and the fields it fills there. */
export type AskIntent =
  | Readonly<{ kind: 'stop'; who: 'agent' | 'scout' | 'grid' | 'copy' | 'funding' | 'bots' }>
  | Readonly<{ kind: 'exit' }>
  | Readonly<{ kind: 'grid'; coin: Coin | null; low: string | null; high: string | null }>
  | Readonly<{ kind: 'funding'; symbol: string | null; usd: string | null; shadow: boolean }>
  | Readonly<{ kind: 'copy'; wallet: string }>
  | Readonly<{ kind: 'scout' }>
  /** `amount` — SOL as said; `usd` — dollars said, turned into SOL at the price now by the line (`pricedRow`). */
  | Readonly<{ kind: 'stake'; amount: string | null; usd: string | null }>
  | Readonly<{ kind: 'earnHow' }>
  | Readonly<{ kind: 'help' }>
  /** A transfer said «privately»: the city's own reading of it, opened in «Money» with the private mode on. */
  | Readonly<{ kind: 'private' }>
  /** A conceptual coin launch. */
  | Readonly<{ kind: 'launchIdea'; idea: string }>
  /** Full 3-block market check (Perps · Coins · Predictions). */
  | Readonly<{ kind: 'marketCheck' }>
  /** What changed since last visit. */
  | Readonly<{ kind: 'whatChanged' }>
  /** Prefilled Dozor scheduled task («watch SOL every 5 minutes», «give me a brief at 9»). */
  | Readonly<{ kind: 'watchTask'; coin: Coin | null; every: '5m' | '10m' | '30m' | '1h' | '1d'; time: string | null; text: string }>;

/** The two intents that answer in the line itself — a line and ready presses — instead of opening a screen. */
export const ANSWERED: ReadonlySet<AskIntent['kind']> = new Set(['help', 'earnHow']);

/** Where each intent opens: the screens' own addresses. */
export const AI_TRADER_PATH = '/agent?ai=trader';
export const SCOUT_PATH = '/agent?ai=scout';
export const WATCH_PATH = '/agent?ai=watch';
export const MARKET_CHECK_PATH = '/agent?ai=watch&tab=check';
export const BOTS_PATH = '/bots';
export const GRID_PATH = '/bots/grid';
export const FUNDING_PATH = '/bots/funding';
export const COPY_PATH = '/bots/copy';
export const STAKE_PATH = '/earn?tab=staking';
export const PRIVATE_SEND_PATH = '/money?tab=send';

const SOL_MINT = SOL.mint;
const USDC_MINT = USDC.mint;

/** Whether the private mode exists in this build (`NEXT_PUBLIC_RYNTRA_PRIVATE`), as the header's switch reads it. */
export const PRIVATE_OPEN: boolean = privateNetwork() !== null;

/* ------------------------------------------------------------------------------------------------ The words */

const W = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu');

/** A sentence as the rules read it: lower case, one kind of apostrophe, single spaces, no closing punctuation. */
function plain(input: string): string {
  return input
    .toLowerCase()
    .replace(/[’`ʼ]/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[.!?…]+$/u, '')
    .trim();
}

const GREETING = /^(?:привіт|привет|вітаю|добрий день|доброго дня|добрий вечір|hi|hello|hey|hola|yo|gm)[\s,!.]*/u;
const HELP = /^(?:що ти (?:вмієш|можеш|робиш|вмiєш)(?: робити)?|що (?:вмієш|можеш)|що вміє (?:агент|ryntra)|чим (?:ти )?(?:можеш )?(?:допомогти|допоможеш)|як ти (?:можеш )?допомогти|допоможи|допомога|хто ти|що тут робити|what can you do|what do you do|what can i do here|how can you help(?: me)?|who are you|help(?: me)?)$/u;

/**
 * A question: a sentence that ends with «?» or opens with a question word. Ryntra answers questions — «should I sell
 * everything?», «how does staking work?» — so no live reading ever takes one for an action.
 */
const QUESTION_WORD = /^(?:what|whats|what's|why|how|which|who|when|where|is|are|should|does|did|explain|tell\s+me|що|чому|як|який|яка|яке|які|хто|коли|де|чи|навіщо|скільки|поясни|розкажи|розкажіть|что|почему|какой|сколько|стоит|варто)(?![\p{L}\p{N}])/u;

const STOP = W('зупини|зупиніть|зупинити|зупинись|зупиняй|стоп|stop|pause|пауза|паузу|вимкни|вимкнути|відключи|halt|turn off|switch off');
/** Whom a stop names — an agent (the AI), the Scout, a bot by its kind, or all the bots. */
const SCOUT_WORD = W('скаут\\p{L}*|scout');
const AGENT_WORD = W('агент\\p{L}*|agent|agents|ai|трейдер\\p{L}*|trader');
const GRID_WORD = W('сітк\\p{L}*|grid|грід\\p{L}*');
const FUNDING_WORD = W('фандинг\\p{L}*|фандінг\\p{L}*|funding(?:\\s+carry)?|carry\\s+trade|дельта[-\\s]?нейтрал\\p{L}*|delta[-\\s]?neutral');
const SHADOW_WORD = W('тін[ьію]\\p{L}*|в тіні|у тіні|shadow|папер\\p{L}*|paper|без грошей|no money');
const COPY_WORD = W('копі\\p{L}*|copy|copies|copying|повтор\\p{L}*');
const BOT_WORD = W('бот\\p{L}*|bot|bots|автопілот\\p{L}*|autopilot|торгівл\\p{L}*|trading');
const ALL_WORD = W('все|усе|всіх|усіх|everything|all');
/** A stop-loss («стоп-лос 10 % на всі монети», «stop loss on all») is an order's, never the agent's stop. */
const STOP_LOSS = /стоп[\s-]?лос\p{L}*|стоплос\p{L}*|stop[\s-]?loss|%|відсот\p{L}*|percent/iu;
/** The verb alone, or with «everything» and nothing else: «зупини все» — never «вимкни все сповіщення». */
const STOP_ALONE = /^(?:стоп|stop|пауза|pause|зупини|зупинись|зупиніть|зупинити|halt)(?: (?:все|усе|усіх|всіх|everything|all))?$/u;

/** Sell everything: a sale of everything; leave everything; close every position. */
const SELL_VERB = W('продай|продати|продайте|sell|cash out|забери гроші');
const SELL_ALL = W('усе|все|всё|everything|all|усі монети|всі монети|all (?:my )?coins|усі токени|всі токени|all (?:my )?tokens');
const LEAVE_VERB = W('вийди|вийти|вийдіть|exit');
const LEAVE_ALL = W('з усього|з всього|з усіх позицій|з всіх позицій|everything|all|all positions');
const CLOSE_VERB = W('закрий|закрити|закрийте|close');
const POSITIONS = W('позиції|позицій|positions');
/** A perpetual's position is the Futures' own, never the wallet's «Exit everything». */
const PERP_WORD = W("perp\\p{L}*|перп\\p{L}*|ф'ючерс\\p{L}*|фючерс\\p{L}*|futures|лонг\\p{L}*|шорт\\p{L}*|long|short|плеч\\p{L}*|leverage");
/** What a sale is paid in: «sell everything into SOL», «продай усе в USDC». */
const PAID_IN = /^(?:into|to|for|in|в|у|на|за)$/u;

/**
 * «Except» and «keep»: what follows names what the person keeps — «sell everything except SOL», «sell all but JUP»,
 * «продай усе, крім акцій», «продай усе, залиш SOL». Taken only after «everything» (`EVERY`): «keep buying SOL» is a buy.
 */
const EXCEPT = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:except|excluding|other than|apart from|aside from|save for|but|keep|don['’]t touch|do not touch|крім|окрім|кроме|за винятком|без|тільки не|лише не|только не|не чіпай\\p{L}*|залиш\\p{L}*|лиши\\p{L}*|лишай\\p{L}*|оставь\\p{L}*|оставляй)(?![\\p{L}\\p{N}])`,
  'giu',
);
const EVERY = W('все|усе|всё|всі|усі|всіх|усіх|всього|усього|everything|all');

const DAILY = W('на день|в день|у день|за день|щодня|щоденно|a day|per day|daily|each day|every day|/day');

const COPY_VERB = W('повторюй|повторювати|повтори|повторяй|копіюй|копіювати|скопіюй|копируй|copy|mirror|follow|слідуй');
const WALLET = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/gu;

const FIND = W('знайди|знаходь|знайдіть|шукай|пошукай|найди|find|discover|hunt|scout|скаут\\p{L}*');
const NEW_COINS = W('нов\\p{L}* (?:монет\\p{L}*|токен\\p{L}*|запуск\\p{L}*|мемкоїн\\p{L}*)|new (?:coins?|tokens?|launches|gems?|memecoins?)|gems?|скаут\\p{L}*|scout');

const STAKE = W('стейк\\p{L}*|застейк\\p{L}*|stake|staking');
/** A way to earn asked for — the verb, never the shelf's name: «заробіток», «my earn positions» open Earn as before. */
const EARN_VERB = W('заробляй|заробляти|заробляйте|заробити|зароби|зарабатывай|заработать|earn|make money');
/** One's own figures asked for — the shelf, not a way to earn: «покажи мій заробіток», «my earn positions». */
const MINE = W('покажи|show|відкрий|open|позиції|positions|скільки|how much|my earn\\p{L}*|мій заробіток|мої заробітки|мій стейкінг|my staking');
const POOL = W('пул\\p{L}*|pool|pools|pair|пара|ліквідн\\p{L}*|liquidity|lp');
/** Dollars as a coin of their own: staking takes SOL, never USDC — «stake 50 USDC» is not SOL's staking. */
const STABLE = W('usdc|usdt|стейбл\\p{L}*|stable\\p{L}*');

/** «Privately» — the adverb, never the adjective: «to my private wallet» is a wallet, not the mode. */
const PRIVATELY = W('приватно|анонімно|непомітно|privately|in private|anonymously|приватним переказом');

/* ------------------------------------------------------------------------------------------------ Numbers and coins */

const { SOLS, DOLLARS, NUMBER, NUMBER_UNIT } = LINE_WORDS;
const SOLANA = /^(?:solana|солана)$/u;

/** Thousands written with a space («1 000») are not read: the person writes the number again, nothing is guessed. */
const SPACED_THOUSANDS = /\d\s\d{3}(?!\d)/u;

/** An amount said in a unit: SOL, or dollars (`$`, «доларів», «USD», and — where `stables` — USDC). */
function amountIn(input: string, unit: 'sol' | 'usd', stables = true): string | null {
  if (SPACED_THOUSANDS.test(input)) return null;
  const list = tokens(input);
  for (const [at, token] of list.entries()) {
    const joined = NUMBER_UNIT.exec(token.text);
    if (joined) {
      const said = joined[2] === 'sol' ? 'sol' : stables || joined[2] === 'usd' ? 'usd' : null;
      if (said === unit) return cleanNumber(joined[1]!);
      continue;
    }
    const number = NUMBER.exec(token.text);
    if (!number || number[2] === '%') continue;
    const dollar = token.text.startsWith('$') || number[2] === '$';
    const next = list[at + 1]?.text ?? '';
    const said = dollar ? 'usd' : SOLS.test(next) || SOLANA.test(next) ? 'sol' : DOLLARS.test(next) && (stables || next !== 'usdc') ? 'usd' : null;
    if (said === unit) return cleanNumber(number[1]!);
  }
  return null;
}

/** Dollars said: «$20», «20$», «20 доларів», «20 USDC», «20 usd». «1,000» and «1 000» are refused, never read as 1. */
export function usdSaid(input: string): string | null {
  return amountIn(input, 'usd');
}

/** «Trade JUP for $20 a day»: the dollars a day said, or null. The AI trader's card turns them into SOL at the price now. */
export function dayUsd(input: string): string | null {
  return DAILY.test(plain(input)) ? usdSaid(input) : null;
}

/** The coins the sentence names, as the city's reader finds them: a ticker, a `$` word, SOL — never a word of the line. */
function coinsIn(input: string, book: Book): { coin: Coin; after: string | null }[] {
  const list = tokens(input);
  const out: { coin: Coin; after: string | null }[] = [];
  for (const [at, token] of list.entries()) {
    const coin = findCoin(token, book);
    if (coin && !out.some((one) => one.coin.mint === coin.mint)) out.push({ coin, after: list[at - 1]?.text ?? null });
  }
  return out;
}

/** A band said for a grid: «від 120 до 180», «from 120 to 180», «between $120 and $180», «$120-$180». */
function bandOf(text: string): Readonly<{ low: string; high: string }> | null {
  const NUM = '(\\d+(?:[.,]\\d+)?)';
  const said =
    new RegExp(`(?:від|з|from|between)\\s\\$?${NUM}\\$?\\s(?:до|по|to|and|і|та)\\s\\$?${NUM}`, 'u').exec(text) ??
    new RegExp(`\\$${NUM}\\s?[-–—]\\s?\\$${NUM}(?![\\p{L}\\p{N}])`, 'u').exec(text);
  if (!said) return null;
  const low = cleanNumber(said[1]!);
  const high = cleanNumber(said[2]!);
  if (!low || !high || Number(low) === Number(high)) return null;
  return Number(low) < Number(high) ? { low, high } : { low: high, high: low };
}

/* ------------------------------------------------------------------------------------------------ The intents */

/** Whether the sentence is a question: Ryntra answers it — no live reading takes it for an action. */
function questionOf(input: string, asked: string): boolean {
  return /\?\s*$/u.test(input.trim()) || QUESTION_WORD.test(asked);
}

/** The words the rules read: without a greeting, the punctuation and the spaces between words. */
function askedOf(text: string): string {
  return text.replace(GREETING, '').replace(/[,!.?]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/**
 * The sentence up to «except» when «everything» is said before it — «sell everything except SOL» → «sell everything»:
 * what follows is what the person keeps, never read. The sentence as it is when it keeps nothing.
 */
export function beforeExcept(said: string): string {
  for (const one of said.matchAll(EXCEPT)) {
    const head = said.slice(0, one.index);
    if (EVERY.test(head)) return head.replace(/[\s,;:—–-]+$/u, '');
  }
  return said;
}

/** Whether the sentence keeps something out of «everything»: the city's reader would take what is kept for the coin. */
export function keptSaid(input: string): boolean {
  return beforeExcept(input) !== input;
}

/** Whom a stop names: the Scout, a bot by its kind, the bots, or — by default — the agent (the AI trader). */
function stopWho(text: string): Extract<AskIntent, { kind: 'stop' }>['who'] {
  if (SCOUT_WORD.test(text)) return 'scout';
  if (GRID_WORD.test(text)) return 'grid';
  if (FUNDING_WORD.test(text)) return 'funding';
  if (COPY_WORD.test(text)) return 'copy';
  if (AGENT_WORD.test(text)) return 'agent';
  if (BOT_WORD.test(text) || ALL_WORD.test(text)) return 'bots';
  return 'agent';
}

const LAUNCH_VERB = W('запусти|запустити|запустіть|створи|створити|зроби|зробити|launch|create|make|deploy');
const LAUNCH_NOUN = W('токен\\p{L}*|монет\\p{L}*|мемко[їи]н\\p{L}*|мем\\p{L}*|tokens?|coins?|memecoins?|memes?');
const LAUNCH_CONCEPT = /(?:(?<![\p{L}\p{N}])(?:токен\p{L}*|монет\p{L}*|мемко[їи]н\p{L}*|мем\p{L}*|tokens?|coins?|memecoins?|memes?)(?![\p{L}\p{N}]))\s+(?:про|на\s+тему|для|із|зі|з|about|for|with|featuring|inspired\s+by|based\s+on|of)\s+(.+)$/iu;
const LAUNCH_EXPLICIT_TICKER = /\$[A-Za-z][A-Za-z0-9]{1,9}(?![A-Za-z0-9])/u;
const LAUNCH_MODIFIER_TAIL = /\s+(?:(?:і|та|and)\s+(?:тримай|hold)(?![\p{L}\p{N}]).*|(?:одразу\s+)?(?:в|у|into|straight\s+to)\s+(?:a\s+)?(?:пул|pool)(?![\p{L}\p{N}]).*)$/iu;
const utf8Len = (value: string) => new TextEncoder().encode(value).length;

const LAUNCH_NAMED_EXPLICIT = /(?<![\p{L}\p{N}])(?:called|named|під\s+назвою|з\s+назвою|назвою|назва)(?![\p{L}\p{N}])/iu;

/**
 * Detects a conceptual launch prompt («Запусти токен про кота-космонавта», «Launch a token about a space cat»)
 * so Launch drafts a real name, ticker, description and picture instead of copying the phrase verbatim as the coin's name.
 * Explicit named/tickered launches («launch $MOON», «launch Kite», «запусти токен з назвою Космонавт») stay instant non-AI commands.
 */
export function launchIdeaOf(input: string): string | null {
  const clean = input.replace(/\s+/gu, ' ').trim().replace(/[.!?…]+$/u, '').trim();
  if (!clean || LAUNCH_EXPLICIT_TICKER.test(clean) || LAUNCH_NAMED_EXPLICIT.test(clean)) return null;
  if (!LAUNCH_VERB.test(clean) || !LAUNCH_NOUN.test(clean)) return null;
  const concept = LAUNCH_CONCEPT.exec(clean);
  if (concept) {
    const idea = concept[1]!.replace(LAUNCH_MODIFIER_TAIL, '').trim();
    return idea.length >= 2 ? idea.slice(0, 140) : null;
  }
  // Long descriptive phrase without «about/про» («launch a cute pixel frog drinking coffee») — still an idea, not a literal name.
  const stripped = clean
    .replace(LAUNCH_MODIFIER_TAIL, '')
    .replace(/^(?:будь ласка\s+|please\s+)?(?:запусти|запустити|запустіть|створи|створити|зроби|зробити|launch|create|make|deploy)\s+(?:мені\s+|нам\s+|me\s+|us\s+)?(?:a\s+|an\s+|new\s+|новий\s+|нову\s+)?(?:токен\p{L}*|монет\p{L}*|мемко[їи]н\p{L}*|мем\p{L}*|tokens?|coins?|memecoins?|memes?)\s+/iu, '')
    .trim();
  if (!stripped || stripped === clean) return null;
  const words = stripped.split(/\s+/u).filter(Boolean);
  if (words.length >= 4 || utf8Len(stripped) > 32) return stripped.slice(0, 140);
  return null;
}

const MARKET_CHECK_PHRASE = /^(?:перевір(?:ити|те)?\s+ринок|перевірка\s+ринку|check\s+(?:the\s+)?market|market\s+check|scan\s+the\s+whole\s+market)$/u;
const WHAT_CHANGED_PHRASE = /^(?:що\s+змінил(?:ося|ось|ися|ись)(?:\s+(?:за\s+день|сьогодні|поки\s+мене\s+не\s+було))?|що\s+нового(?:\s+на\s+ринку)?|what['’]?s?\s+(?:changed|new)(?:\s+(?:today|on\s+the\s+market|since\s+yesterday))?)$/u;
const WATCH_TASK_VERB = W("стеж|стежити|слідкуй|слідкувати|наглядай|watch|monitor|track|дай\\s+огляд|огляд|brief|summary|звіт");
const DAILY_AT_WORDS: Readonly<Record<string, string>> = {
  "дев'ятій": '09:00',
  'девятій': '09:00',
  'восьмій': '08:00',
  'десятій': '10:00',
  'сьомій': '07:00',
  'дванадцятій': '12:00',
  'шостій': '18:00',
};

function parseWatchTask(input: string, text: string, book: Book): Extract<AskIntent, { kind: 'watchTask' }> | null {
  if (!WATCH_TASK_VERB.test(text)) return null;
  const every5 = /(?:кожні|кожних|every)\s*5\s*(?:хв|хвилин\p{L}*|min(?:ute)?s?)(?![\p{L}\p{N}])/iu.test(text);
  const every10 = /(?:кожні|кожних|every)\s*10\s*(?:хв|хвилин\p{L}*|min(?:ute)?s?)(?![\p{L}\p{N}])/iu.test(text);
  const every30 = /(?:кожні|кожних|every)\s*30\s*(?:хв|хвилин\p{L}*|min(?:ute)?s?)(?![\p{L}\p{N}])/iu.test(text);
  const every1h = /(?:щогодини|кожн\p{L}*\s+годин\p{L}*|every\s+hour|hourly)(?![\p{L}\p{N}])/iu.test(text);

  let time: string | null = null;
  /* Require explicit clock notation (:mm or am/pm) or Ukrainian «о/об» or a daily keyword so «watch SOL at 15» is never parsed as 15:00. */
  const explicitClock = /(?:^|\s)(?:(?:о|об|в|at)\s*)?([01]?\d|2[0-3]):([0-5]\d)(?:\s*(am|pm))?(?![\p{L}\p{N}])/iu.exec(text);
  const amPmClock = !explicitClock ? /(?:^|\s)(?:at\s+)?(1[0-2]|0?[1-9])\s*(am|pm)(?![\p{L}\p{N}])/iu.exec(text) : null;
  const ukAtHour = !explicitClock && !amPmClock ? /(?:^|\s)(?:о|об)\s*([01]?\d|2[0-3])(?![\p{L}\p{N}])/iu.exec(text) : null;
  const enDailyHour = !explicitClock && !amPmClock && !ukAtHour && DAILY.test(text) ? /(?:^|\s)at\s+([01]?\d|2[0-3])(?![\p{L}\p{N}])/iu.exec(text) : null;
  const clockMatch = explicitClock ?? amPmClock ?? ukAtHour ?? enDailyHour;
  if (clockMatch) {
    let hour = Number(clockMatch[1]);
    const min = explicitClock ? Number(explicitClock[2]) : 0;
    const ampm = (explicitClock ? explicitClock[3] : amPmClock ? amPmClock[2] : undefined)?.toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && min >= 0 && min <= 59) {
      time = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  } else {
    for (const [word, hhmm] of Object.entries(DAILY_AT_WORDS)) {
      if (text.includes(word)) {
        time = hhmm;
        break;
      }
    }
  }

  const every: '5m' | '10m' | '30m' | '1h' | '1d' | null = every5
    ? '5m'
    : every10
      ? '10m'
      : every30
        ? '30m'
        : every1h
          ? '1h'
          : time !== null || DAILY.test(text)
            ? '1d'
            : null;
  if (!every) return null;

  const coins = coinsIn(input, book);
  const coin = coins[0]?.coin ?? null;
  return { kind: 'watchTask', coin, every, time: every === '1d' ? (time ?? '09:00') : null, text: input.trim().slice(0, 200) };
}

/**
 * The live sentence's intent, or null when the city's own reader is to read it. Read on the sentence with a company's
 * name already put as its stock's ticker (`stockSentence`), so «sell all my Tesla shares» names a coin. `context.subject`
 * — the coin on screen: «продай усе» over a coin's screen is that coin's sale, the city's reading.
 */
export function liveIntent(input: string, book: Book, context: Context): AskIntent | null {
  const whole = stockSentence(input, book);
  const full = plain(whole);
  if (!full) return null;
  const question = askedOf(full);
  if (!question || HELP.test(question)) return { kind: 'help' };
  if (MARKET_CHECK_PHRASE.test(question)) return { kind: 'marketCheck' };
  if (WHAT_CHANGED_PHRASE.test(question)) return { kind: 'whatChanged' };
  // A question is Ryntra's to answer: «should I sell everything?» is never «Exit everything».
  if (questionOf(input, question)) return null;

  // One-sentence conceptual coin launch («Запусти токен про кота-космонавта»).
  const idea = launchIdeaOf(input);
  if (idea) return { kind: 'launchIdea', idea };

  // «Everything except X»: X is kept — only the words before «except» are read, never X as the coin sold, the bot stopped
  // or the SOL staked. `kept` — the words from «except» on, or null.
  const said = beforeExcept(whole);
  const kept = said === whole ? null : whole.slice(said.length);
  const text = plain(said);
  const asked = askedOf(text);
  if (!asked) return null;

  const coins = coinsIn(said, book);
  const base = (coin: Coin) => coin.mint === SOL_MINT || coin.mint === USDC_MINT;
  // A coin named other than SOL and USDC; SOL or USDC named as what is sold, not what it is paid in.
  const named = coins.find((one) => !base(one.coin)) ?? null;
  const sold = coins.find((one) => base(one.coin) && !(one.after && PAID_IN.test(one.after))) ?? null;
  const number = /\d/u.test(text);

  // Stop: the verb and whom, or the verb alone. A coin or a number said makes it an order's («стоп на JUP», «stop at 0.5»).
  const whom = SCOUT_WORD.test(text) || AGENT_WORD.test(text) || GRID_WORD.test(text) || FUNDING_WORD.test(text) || COPY_WORD.test(text) || BOT_WORD.test(text);
  if (STOP.test(text) && !STOP_LOSS.test(text) && !number && (whom || (!named && !sold && STOP_ALONE.test(asked)))) {
    return { kind: 'stop', who: stopWho(text) };
  }

  // Scheduled Dozor watch task («стеж за SOL кожні 5 хвилин», «о дев'ятій дай огляд») — checked after STOP so «stop monitor ...» never creates a task.
  if (!STOP.test(text)) {
    const watchTask = parseWatchTask(whole, full, book);
    if (watchTask) return watchTask;
  }

  // Sell everything: no coin named (SOL or USDC only as what it is paid in), no coin on screen, no perpetual. Over a
  // coin's screen a coin kept («продай усе, крім SOL») still says the wallet; an amount kept («крім 100») is the coin's.
  const everything = (SELL_VERB.test(text) && SELL_ALL.test(text)) || (LEAVE_VERB.test(text) && LEAVE_ALL.test(text)) || (CLOSE_VERB.test(text) && POSITIONS.test(text));
  const walletWide = !context.subject || (kept !== null && (!/\d/u.test(kept) || coinsIn(kept, book).length > 0));
  if (everything && !named && !sold && walletWide && !PERP_WORD.test(full)) return { kind: 'exit' };

  // A wallet to copy: the copy word and an address the book does not hold as a coin. An address alone stays the city's.
  if (COPY_VERB.test(text)) {
    const wallet = [...beforeExcept(input).matchAll(WALLET)].map((one) => one[0]).find((address) => !book.coins.some((coin) => coin.mint === address));
    if (wallet) return { kind: 'copy', wallet };
  }

  // The Grid bot, unless a budget a day is said: that is the AI trader's grid strategy, the city's reading.
  if (GRID_WORD.test(text) && !DAILY.test(text)) {
    const band = bandOf(text);
    const coin = named?.coin ?? coins.find((one) => one.coin.mint !== USDC_MINT)?.coin ?? null;
    return { kind: 'grid', coin, low: band?.low ?? null, high: band?.high ?? null };
  }

  // The Funding bot (two-leg perp short + spot buy, or shadow mode): opens with optional market & notional filled.
  if (FUNDING_WORD.test(text)) {
    if (CLOSE_VERB.test(text) && !number) {
      return { kind: 'stop', who: 'funding' };
    }
    const coin = named?.coin ?? coins.find((one) => one.coin.mint !== USDC_MINT)?.coin ?? null;
    const explicitTicker = /\$([A-Za-z][A-Za-z0-9]{1,9})(?![A-Za-z0-9])/u.exec(said)?.[1]?.toUpperCase() ?? null;
    const knownPerpAnyCase =
      /(?<![\p{L}\p{N}])(BTC|ETH|SOL|JUP|ORCA|SUI|AVAX|DOGE|XRP|kBONK|BONK|WIF|JTO|PYTH|HNT|ZEC|AAPL|TSLA|NVDA|MSFT|AMZN|GOOGL|QQQ|PLTR|MSTR|AMD)(?![\p{L}\p{N}])/iu.exec(said)?.[1]?.toUpperCase() ??
      null;
    // Tickers that double as ordinary English words require uppercase unless prefixed with `$`.
    const knownPerpUpper =
      /(?<![\p{L}\p{N}])(COIN|META|SPY|HYPE|HOOD|RENDER|RAY)(?![\p{L}\p{N}])/u.exec(said)?.[1] ?? null;
    const knownPerp = knownPerpAnyCase ?? knownPerpUpper;
    const symbol = coin ? coin.symbol.replace(/^\$+/u, '').toUpperCase() : (explicitTicker ?? knownPerp);
    const bareUsd = !SPACED_THOUSANDS.test(said)
      ? (/(?<![\p{L}\p{N}])(?:на|for|with)\s+\$?(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}%xх×]|[.,]\d)(?!\s*(?:%|×|₴|€|£|¥|\$[A-Za-z]|(?:дн\p{L}*|days?|год\p{L}*|hours?|хв\p{L}*|min\p{L}*|тиж\p{L}*|weeks?|міс\p{L}*|months?|x|х|sol|сол\p{L}*|btc|cbbtc|eth|weth|jup|orca|sui|avax|doge|xrp|kbonk|bonk|wif|jto|pyth|hnt|zec|(?:aapl|tsla|nvda|msft|amzn|googl|qqq|pltr|mstr|amd|coin|meta|spy|hood)x?|hype|render|ray|usdt|грн|грив\p{L}*|uah|eur\p{L}*|євро|евро|gbp|rub|руб\p{L}*)(?![\p{L}\p{N}])))/iu.exec(said)?.[1] ?? null)
      : null;
    const usd = usdSaid(said) ?? (bareUsd ? cleanNumber(bareUsd) : null);
    return { kind: 'funding', symbol, usd, shadow: SHADOW_WORD.test(text) };
  }

  if (FIND.test(text) && NEW_COINS.test(text)) return { kind: 'scout' };

  // Staking is SOL's: another coin named («stake JUP»), dollars as a coin («stake 50 USDC») or a pool — the city's.
  if (STAKE.test(text) && !MINE.test(text) && !named && !POOL.test(text) && !STABLE.test(text)) {
    const amount = amountIn(said, 'sol');
    return { kind: 'stake', amount, usd: amount ? null : amountIn(said, 'usd', false) };
  }

  // «Earn on SOL», «заробляй на моїх SOL»: one ready answer; with an amount of SOL — straight to staking it. The shelf's
  // own name or one's own positions («заробіток», «my earn») open Earn, as before.
  if (EARN_VERB.test(text) && !MINE.test(text) && !named && !POOL.test(text) && !STABLE.test(text) && !/\$|долар|dollar/u.test(text)) {
    const amount = amountIn(said, 'sol');
    if (amount) return { kind: 'stake', amount, usd: null };
    const sol = coins.some((one) => one.coin.mint === SOL_MINT);
    if (!number && (sol || /money|гроші/u.test(text))) return { kind: 'earnHow' };
  }
  return null;
}

/** Whether a transfer said asks for the private mode: «privately», «приватно» — never «to my private wallet». */
export function privateSaid(input: string): boolean {
  return PRIVATELY.test(plain(input));
}

/* ------------------------------------------------------------------------------------------------ Stocks by name */

/** A stock's company as its token's name says it: «NVIDIA xStock», «Nvidia - Backpack Securities» — «nvidia». */
const STOCK_NAME = /^(.+?)\s*(?:x\s?stock|-\s*[\p{L}\s.&]*securities)\s*$/iu;

export function companyOf(name: string): string | null {
  const said = STOCK_NAME.exec(name.trim());
  const company = said?.[1]?.trim().toLowerCase().replace(/[’`ʼ]/gu, "'");
  return company && company.length >= 2 ? company : null;
}

/**
 * Names a person types for a company, in Ukrainian and English, each to the company's name on the shelf. A name only
 * chooses a stock the shelf holds: a company not on it stays a word.
 */
const ALIASES: readonly (readonly [RegExp, string])[] = [
  [/^тесл\p{L}*$/u, 'tesla'],
  [/^(?:еппл|епл|эппл|эпл)\p{L}*$/u, 'apple'],
  [/^(?:нвіді\p{L}*|нвидиа\p{L}*|нвідія\p{L}*|енвіді\p{L}*|nvidia's)$/u, 'nvidia'],
  [/^амазон\p{L}*$/u, 'amazon'],
  [/^майкрософт\p{L}*$/u, 'microsoft'],
  [/^(?:гугл\p{L}*|google|алфабет\p{L}*)$/u, 'alphabet'],
  [/^(?:фейсбук\p{L}*|facebook)$/u, 'meta'],
  [/^(?:спейсікс\p{L}*|спейсекс\p{L}*)$/u, 'spacex'],
  [/^антропік\p{L}*$/u, 'anthropic'],
  [/^коінбейс\p{L}*$/u, 'coinbase'],
  [/^паланті?и?р\p{L}*$/u, 'palantir'],
  [/^робінгуд\p{L}*$/u, 'robinhood'],
  [/^макдональдс\p{L}*$/u, "mcdonald's"],
  [/^геймстоп\p{L}*$/u, 'gamestop'],
  [/^мікростратеджі$/u, 'microstrategy'],
  [/^мікрон\p{L}*$/u, 'micron'],
];

const ticker = (symbol: string) => symbol.replace(/^\$+/u, '').toUpperCase();

/** Company names that are plain words too: taken only beside «акції / stock». */
const COMMON = new Set(['meta', 'circle', 'gold', 'strategy', 'micron', 'nasdaq', 'target', 'block', 'visa', 'oracle', 'bank', 'home', 'shell', 'ford', 'snap', 'square', 'coin']);

const STOCK_WORD = W('акці\\p{L}*|акцію|stocks?|shares?|equity');
const STOCK_WORDS = /(?<![\p{L}\p{N}])(?:(?:акці\p{L}*|акцію)(?:\s+компані\p{L}*)?|(?:stocks?|shares?)(?:\s+(?:of|in))?)(?![\p{L}\p{N}])\s*/giu;

/**
 * The sentence with a company's name put as its stock's ticker and «акції / stock» taken out: «купи акції NVIDIA на 50
 * доларів» → «купи NVDAx на 50 доларів» — the city's reader then takes it as any coin's buy. The shelf's token in the
 * xStock form goes first where two tokens carry one company. Unchanged when no name of a stock the book holds is said.
 */
export function stockSentence(input: string, book: Book): string {
  const keyed = new Map<string, Coin[]>();
  // The first word of a longer name («home» of «Home Depot», «take-two» of «Take-Two Interactive Software»): a company
  // only beside «акції / stock» — alone it is a word.
  const whole = new Set<string>();
  for (const coin of book.coins) {
    const company = companyOf(coin.name);
    if (!company) continue;
    whole.add(company);
    const keys = new Set([company, company.split(/\s+/u)[0]!]);
    for (const key of keys) {
      if (key.length < 3) continue;
      keyed.set(key, [...(keyed.get(key) ?? []), coin]);
    }
  }
  if (!keyed.size) return input;
  const stockWord = STOCK_WORD.test(input);
  const pick = (key: string): Coin | null => {
    if ((COMMON.has(key) || !whole.has(key)) && !stockWord) return null;
    const coins = keyed.get(key);
    if (!coins?.length) return null;
    return [...coins].sort((a, b) => Number(/xstock/iu.test(b.name)) - Number(/xstock/iu.test(a.name)))[0]!;
  };
  let changed = false;
  // Two-word names first («sk hynix», «take-two interactive software»), as typed in any case.
  let out = input;
  for (const key of [...keyed.keys()].filter((key) => key.includes(' ')).sort((a, b) => b.length - a.length)) {
    const at = new RegExp(`(?<![\\p{L}\\p{N}])${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
    const coin = pick(key);
    if (coin && at.test(out)) {
      out = out.replace(at, coin.symbol);
      changed = true;
    }
  }
  out = out.replace(/[\p{L}][\p{L}\p{N}'’.&-]*/gu, (word) => {
    const low = word.toLowerCase().replace(/[’]/gu, "'");
    const key = keyed.has(low) ? low : (ALIASES.find(([form]) => form.test(low))?.[1] ?? null);
    const coin = key ? pick(key) : null;
    if (!coin || ticker(word) === ticker(coin.symbol)) return word;
    changed = true;
    return coin.symbol;
  });
  if (!changed) return input;
  return out.replace(STOCK_WORDS, '').replace(/\s+/gu, ' ').trim();
}

/** Dollars into SOL at the price now, as a field takes them («0.4228»); null without a price or a sum. */
export function solOfUsd(usd: string, solUsd: number | null): string | null {
  const dollars = Number(usd);
  if (solUsd === null || !Number.isFinite(solUsd) || solUsd <= 0 || !(dollars > 0)) return null;
  const sol = Math.floor((dollars / solUsd) * 10_000) / 10_000;
  return sol > 0 ? String(sol) : null;
}
