import { priceOff, readCondition } from '../../city/lib/command/condition.ts';
import { fit, keyOf, ROWS_MAX, suggest, type Book, type Command, type Context, type Gates } from '../../city/lib/command/parse.ts';
import { planCommand } from '../../city/lib/command/plan.ts';
import { readDraft, type SentenceNeed } from '../../lib/sentence/plan.ts';
import { agentRow, crewOpen, planRecurring } from '../agents/read.ts';
import { futuresHref } from '../futures/market.ts';
import { TODAY_PATH } from '../futures/views.ts';
import { readPerp, type PerpSay } from '../futures/say.ts';
import { CALLS_PATH, callHref } from '../predict/calls/model.ts';
import { readCallSay, type CallSay } from '../predict/calls/say.ts';
import { futuresAgentHref, readFuturesAgent, type FuturesAgentSay } from '../agents/futures/say.ts';
import { CREATE_PATH } from '../predict/actions.ts';
import { readCreateMarket, type MarketSay } from '../predict/say.ts';
import { botDoors, botOpen } from '../bots/kinds.ts';
import { AI_TRADER_PATH, ANSWERED, BOTS_PATH, COPY_PATH, FUNDING_PATH, GRID_PATH, MARKET_CHECK_PATH, SCOUT_PATH, PRIVATE_OPEN, PRIVATE_SEND_PATH, STAKE_PATH, WATCH_PATH, dayUsd, keptSaid, liveIntent, privateSaid, solOfUsd, stockSentence, usdSaid, type AskIntent } from './ask-live.ts';
import { PRO_PATH, coinHref, shelfHref, type ShelfId, type View } from './shelves.ts';

/**
 * The agent's line in the terminal: the city's own reading of a sentence (`city/lib/command/parse.ts` — the same words,
 * coins and amounts, English and Ukrainian), and where in the terminal each reading opens. A window of the city is a
 * shelf here; a sentence never opens a shelf that is not on, and never signs anything — the screen it opens shows what
 * was said, and the person confirms there.
 *
 * Pure: the screens and the tests read it as it is.
 */

/**
 * Where a reading opens: a shelf, and for a coin's own screen its mint; `path` — a screen of the shelf at an address of
 * its own (a bot's page under «Bots»).
 */
export type AskTarget = Readonly<{ shelf: ShelfId; mint: string | null; path?: string }>;

const at = (shelf: ShelfId, mint: string | null = null): AskTarget => ({ shelf, mint });

/** A bot's own page on the Agents shelf: a rule a person sets is a bot's, not an agent's. */
const bot = (id: 'recurring' | 'autopilot'): AskTarget => ({ shelf: 'agents', mint: null, path: `/bots/${id}` });

/**
 * The AI trader's plan: a budget a day said to the agent — «Trade JUP every day» — opens the
 * agent's plan on the Agents shelf, the coin, the budget, the trade, the term and the fee, «Practice first» and
 * «Connect and give the budget» — never a bot's card. A regular purchase on a schedule stays the bot's (a rule).
 */
export const AI_TRADER: AskTarget = { shelf: 'agents', mint: null, path: '/agent?ai=trader' };

/**
 * The market's new coins — the Launch's «New» tab — where a sentence about new coins opens (QA 19.11:
 * «Find new coins for me» opened Recurring buys on JUP with «New launches that pass the check» over it). Until the
 * scout buys new coins by itself, no card is filled with a plan the terminal cannot run: the person sees the
 * new coins, as the sentence asked, and picks.
 */
export const NEW_COINS: AskTarget = { shelf: 'launch', mint: null, path: '/launch?tab=fresh' };

/** The row a ready sentence about new coins opens: the market's new coins, at once — no model asked for it. */
export function newCoinsRow(said: string): AskRow {
  return { key: 'new-coins', command: { kind: 'ask', question: said }, target: NEW_COINS };
}

/** The Scout — the agent that finds new coins by itself, on the Agents shelf. */
export const SCOUT_AGENT: AskTarget = { shelf: 'agents', mint: null, path: '/agent?ai=scout' };

/**
 * The row the first screen's «Find new coins» opens once the Scout's screen stands: the agent that does just
 * that — a day and a trade of the person's, one tap to start it — rather than a list to pick from.
 */
export function scoutRow(said: string): AskRow {
  return { key: 'scout', command: { kind: 'ask', question: said }, target: SCOUT_AGENT };
}

/** The shelf a reading of the sentence opens, or null when the terminal has no place for it. */
export function targetOf(command: Command): AskTarget | null {
  switch (command.kind) {
    case 'buy':
    case 'sell':
      // The plain swap is the Swap shelf; a coin's trade with its chart is the coin's own screen.
      return command.view === 'swap' ? at('swap') : at('market', command.coin.mint);
    case 'order':
    case 'chart':
    case 'coin':
      return at('market', command.coin.mint);
    case 'ladder':
      return at('market', command.ask.coin.mint);
    // «Hold my KITE above ×2»: the coin's own screen, where «Hold & believe» stands.
    case 'hold':
      return at('market', command.coin.mint);
    // «Put 1 SOL into SOL-USDC on DLMM Pro»: Earn's DLMM Pro tab, at its own address; any other pool of the pair on Earn.
    case 'pool':
      return command.pro ? { shelf: 'earn', mint: null, path: PRO_PATH } : at('earn');
    case 'mint':
      return at('market', command.mint);
    case 'money':
      if (command.place === 'portfolio' || command.place === 'activity') return at('portfolio');
      // Top up, send and the bridge stand on the Swap shelf; a pay link has no place in the terminal yet.
      return command.place === 'paylink' ? null : at('swap');
    case 'earn':
    case 'dollar':
      return at('earn');
    case 'launch':
      return at('launch');
    // A budget a day is the AI trader's plan; one plan for the whole budget is the money autopilot: bots, each on its
    // page. New launches bought early («купуй нові запуски», the model's scout) are the Scout's: the agent that
    // finds new coins by itself.
    case 'autopilot':
      return command.ask.kind === 'trade' && command.ask.plan?.id === 'early' ? SCOUT_AGENT : AI_TRADER;
    case 'pilot':
      return bot('autopilot');
    // A hire names its worker: the bots on their pages, the pool keeper on Earn, the launcher on Launch; a hire of no
    // one, a question and an instruction are the Agents screen's.
    case 'hire':
      if (command.ask.role === 'trader') return AI_TRADER;
      if (command.ask.role === 'pilot') return bot('autopilot');
      if (command.ask.role === 'keeper') return at('earn');
      if (command.ask.role === 'launcher') return at('launch');
      return at('agents');
    // A regular purchase is Recurring buys.
    case 'instruct':
      return command.instruction.kind === 'recurring' ? bot('recurring') : at('agents');
    case 'instructions':
    case 'ask':
      return at('agents');
    case 'learn':
      return null;
  }
}

/** A reading's address in this view: the kit page has one preview a shelf. */
export function askHref(target: AskTarget, view: View): string {
  if (target.path && view === 'live') return target.path;
  return target.mint ? coinHref(target.mint, view) : shelfHref(target.shelf, view);
}

/** Every gate open: the kit page, where every shelf shows its preview. */
export const EVERY_GATE: Gates = {
  trade: true,
  spot: true,
  money: true,
  earn: true,
  launch: true,
  instruct: true,
  agentTrade: true,
  agentLaunch: true,
  dollar: true,
  pilot: true,
  ladder: true,
  hold: true,
};

/**
 * The city's command gates as the terminal opens them: each window's gate is its shelf being on, over the engine's own
 * switch. A limit where the coin's screen is off reads as the coin itself (the city's `fit`), which then is not offered.
 */
export function gatesFor(on: (id: ShelfId) => boolean, engine: Gates): Gates {
  return {
    trade: engine.trade && (on('market') || on('swap')),
    spot: engine.spot && on('market'),
    money: engine.money && (on('portfolio') || on('swap')),
    earn: engine.earn && on('earn'),
    launch: engine.launch && on('launch'),
    instruct: engine.instruct && on('agents'),
    agentTrade: engine.agentTrade === true && on('agents'),
    agentLaunch: engine.agentLaunch === true && on('agents'),
    dollar: engine.dollar === true && on('earn'),
    pilot: engine.pilot === true && on('agents'),
    ladder: engine.ladder === true && on('market'),
    hold: engine.hold === true && on('market') && on('launch'),
  };
}

/**
 * A row under the line. `perp` — a perpetual said: the market's Futures screen, its ticket filled from the
 * sentence there (`terminal/futures/say.ts`); its command is the sentence itself, as for any screen that reads it.
 */
export type AskRow = Readonly<{ key: string; command: Command; target: AskTarget; perp?: PerpSay; perpAgent?: FuturesAgentSay; newMarket?: MarketSay; call?: CallSay; intent?: AskIntent; usd?: string; today?: true }>;

/**
 * A prediction market's row: «створи ринок: … до 31 грудня» opens the creation's form with the question and the end
 * filled; the person sets the rest and signs there. Null when the sentence asks for no market or the shelf is off.
 */
export function newMarketRow(input: string, on: (id: ShelfId) => boolean, now: Date = new Date()): AskRow | null {
  if (!on('predict')) return null;
  const said = readCreateMarket(input, now);
  if (!said) return null;
  return { key: 'predict:create', command: { kind: 'ask', question: input.trim() }, target: { shelf: 'predict', mint: null, path: CREATE_PATH }, newMarket: said };
}

/**
 * «Analyse the market», «розбери ринок», «what to trade today»: the Futures shelf's day analysis, which opens running.
 * A sentence that names a side or an amount is a trade, not this.
 */
const ANALYSE = [
  /(?<![\p{L}\p{N}])(?:analy[sz]e|review|scan|break\s+down)\s+(?:me\s+|for\s+me\s+)?(?:the\s+|today['’]s\s+)?(?:markets?|futures|perps?)(?:\s+(?:for\s+)?today)?(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:розбер(?:и|іть)|проаналізуй(?:те)?|проскануй|переглянь)\s+(?:мені\s+)?(?:сьогодні\s+)?(?:ринок|ринки|ринку|ф['’]ючерси|перпи)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:розбір|аналіз)\s+(?:ринку|ринків|ф['’]ючерсів|перпів)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])what\s+(?:should\s+i\s+|to\s+|can\s+i\s+)?trade\s+today(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])що\s+(?:мені\s+)?(?:торгувати|торгуватиму|взяти|брати)\s+сьогодні(?![\p{L}\p{N}])/iu,
];

/** Whether a sentence asks for the day's analysis of the market. */
export function analyseSaid(input: string): boolean {
  const said = input.normalize('NFC').trim();
  return said.length > 0 && said.length <= 80 && ANALYSE.some((pattern) => pattern.test(said));
}

/** The day analysis's row: the Futures shelf's «Today», opened running. Null when not asked or the shelf is off. */
export function todayRow(input: string, on: (id: ShelfId) => boolean): AskRow | null {
  if (!on('futures') || !analyseSaid(input)) return null;
  return { key: 'futures-today', command: { kind: 'ask', question: input.trim() }, target: { shelf: 'futures', mint: null, path: TODAY_PATH }, today: true };
}

/**
 * The perpetual's row: «лонг SOL 5x на 50» opens that market's Futures with the ticket filled —
 * the side, the leverage and the money put in; the person presses Long or Short. Null when the sentence is no
 * perpetual's or the Futures shelf is off.
 */
export function perpRow(input: string, on: (id: ShelfId) => boolean): AskRow | null {
  if (!on('futures')) return null;
  const perp = readPerp(input);
  if (!perp) return null;
  // «… з підлогою» opens the same ticket with «With a floor» on (the screen reads the sentence again): its own row.
  return { key: `perp:${perp.symbol}:${perp.side}${perp.floor ? ':floor' : ''}`, command: { kind: 'ask', question: input.trim() }, target: { shelf: 'futures', mint: null, path: futuresHref(perp.symbol) }, perp };
}

/**
 * The agent's call row: «стань за виклик на 20», «back the call with 20», «стань проти виклику №42 на 10» opens the call's
 * page on the «Predictions» shelf with its ticket filled — the side and the stake; the person presses the one action
 * there. Null when the sentence is no call's or the shelf is off.
 */
export function callRow(input: string, on: (id: ShelfId) => boolean): AskRow | null {
  if (!on('predict')) return null;
  const call = readCallSay(input);
  if (!call) return null;
  const path = call.n === null ? CALLS_PATH : callHref(call.n);
  return { key: `call:${call.n ?? 'today'}:${call.side ?? call.stance ?? ''}`, command: { kind: 'ask', question: input.trim() }, target: { shelf: 'predict', mint: null, path }, call };
}

/**
 * The futures agent's row: «торгуй SOL-PERP на 50 USDC з плечем 3» hands the trading to the agent — its budget ticket on
 * the Agents shelf with these numbers; her one approval there turns it on. Null when the sentence is no such job or the
 * Agents shelf is off.
 */
export function futuresAgentRow(input: string, on: (id: ShelfId) => boolean): AskRow | null {
  if (!on('agents')) return null;
  const said = readFuturesAgent(input);
  if (!said) return null;
  return { key: `agent-perp:${said.symbol}`, command: { kind: 'ask', question: input.trim() }, target: { shelf: 'agents', mint: null, path: futuresAgentHref(input) }, perpAgent: said };
}

/**
 * The rows under the agent's line: the city's list for the sentence, each row a shelf that is on. A job for an agent —
 * a budget a day, one plan for the money, a hire — stands first, as in the city's own line (`../agents/read.ts`): the
 * Agents shelf takes it.
 */
export function askRows(input: string, book: Book, context: Context, on: (id: ShelfId) => boolean, engine: Gates, fundingOpen: boolean = botOpen('funding', botDoors())): AskRow[] {
  // The trading of a perpetual handed to the agent is its budget's, first and alone: «торгуй SOL-PERP на 50 з плечем 3».
  const agentPerp = futuresAgentRow(input, on);
  if (agentPerp) return [agentPerp];
  // A stake on the agent's call is the call's ticket, first and alone: «стань за виклик на 20» is never a buy of a coin.
  const call = callRow(input, on);
  if (call) return [call];
  // A perpetual said is the Futures ticket's, first and alone: «long SOL 5x» is never a spot buy of SOL.
  const perp = perpRow(input, on);
  if (perp) return [perp];
  // A prediction market asked for is its form's, first and alone: «create a market: …» is never a question for Ryntra.
  const newMarket = newMarketRow(input, on);
  if (newMarket) return [newMarket];
  // «Analyse the market»: the day's analysis on the Futures shelf, opened running — never a question for the analyst.
  const today = todayRow(input, on);
  if (today) return [today];
  // A live sentence the city's reader does not take — stop, exit everything, a grid, a wallet to copy, new coins,
  // staking, «what can you do» — first and alone: it never reaches the analyst as a question.
  const live = liveRow(input, book, context, on, fundingOpen);
  if (live) return [live];
  // «Everything except X» the line did not open: the city's reader would take X for the coin sold («sell everything
  // except SOL» → «Sell SOL · 100 %») — never its reading; Ryntra is asked in the person's own words.
  if (keptSaid(input)) {
    const command: Command = { kind: 'ask', question: input.trim() };
    const target = targetOf(command);
    return target && on(target.shelf) ? [{ key: keyOf(command), command, target }] : [];
  }
  // A company's name and «акції»: the stock's token from the shelf, as if its ticker were said.
  const said = stockSentence(input, book);
  const gates = gatesFor(on, engine);
  const listed = suggest(said, book, context, gates);
  // «Buy ANT if it drops 5%»: one order that rests on the coin's screen, before any job — never a budget a day for it.
  const condition = readCondition(said, book, context);
  const ordered = condition?.kind === 'order' ? fit(condition.command, gates) : null;
  const job = ordered ? { key: keyOf(ordered), command: ordered } : on('agents') ? agentRow(said, book, context, gates, on('earn')) : null;
  const rows = job ? [job, ...listed.filter((row) => row.key !== job.key)].slice(0, ROWS_MAX) : listed;
  return rows.flatMap((row) => {
    const target = targetOf(row.command);
    // A question is asked in the person's own words, never in the line's reading of a company's name.
    const command: Command = row.command.kind === 'ask' && said !== input ? { kind: 'ask', question: input.trim() } : row.command;
    return target && on(target.shelf) ? [saidRow({ key: row.key, command, target }, input, on)] : [];
  });
}

/**
 * The live sentence's row: the screen where the person does what was said with one press, or — for «what can
 * you do» and «earn on SOL» — the answer the line gives itself (`ANSWERED`). Null when the city's reader is to read it,
 * or the screen's shelf is off.
 */
export function liveRow(input: string, book: Book, context: Context, on: (id: ShelfId) => boolean, fundingOpen: boolean = botOpen('funding', botDoors())): AskRow | null {
  const intent = liveIntent(input, book, context);
  if (!intent) return null;
  const target = liveTarget(intent, on, fundingOpen);
  if (!target || !on(target.shelf)) return null;
  const command: Command = intent.kind === 'stake' || intent.kind === 'earnHow' ? { kind: 'earn' } : { kind: 'ask', question: input.trim() };
  return { key: `live:${intent.kind}`, command, target, intent };
}

/** Where a live sentence opens. */
function liveTarget(intent: AskIntent, on: (id: ShelfId) => boolean, fundingOpen: boolean): AskTarget | null {
  switch (intent.kind) {
    case 'help':
      return at(on('agents') ? 'agents' : 'market');
    // Where its «Stop» stands: the AI trader's agents at work, the Scout, the bot named, or all the bots.
    case 'stop':
      if (intent.who === 'funding' && !fundingOpen) return null;
      return { shelf: 'agents', mint: null, path: { agent: AI_TRADER_PATH, scout: SCOUT_PATH, grid: GRID_PATH, funding: FUNDING_PATH, copy: COPY_PATH, bots: BOTS_PATH }[intent.who] };
    case 'exit':
      return at('portfolio');
    case 'grid':
      return { shelf: 'agents', mint: null, path: GRID_PATH };
    case 'funding': {
      if (!fundingOpen) return null;
      const qs = new URLSearchParams();
      if (intent.symbol) qs.set('symbol', intent.symbol);
      if (intent.usd) qs.set('amount', intent.usd);
      if (intent.shadow) qs.set('mode', 'shadow');
      return { shelf: 'agents', mint: null, path: qs.size ? `${FUNDING_PATH}?${qs.toString()}` : FUNDING_PATH };
    }
    case 'copy':
      return { shelf: 'agents', mint: null, path: COPY_PATH };
    case 'scout':
      return on('agents') ? SCOUT_AGENT : NEW_COINS;
    case 'stake':
      return { shelf: 'earn', mint: null, path: STAKE_PATH };
    case 'earnHow':
      return at('earn');
    case 'launchIdea':
      return at('launch');
    case 'marketCheck':
      return { shelf: 'agents', mint: null, path: MARKET_CHECK_PATH };
    case 'whatChanged':
      return { shelf: 'agents', mint: null, path: WATCH_PATH };
    case 'watchTask': {
      const qs = new URLSearchParams({ ai: 'watch', every: intent.every });
      if (intent.time) qs.set('time', intent.time);
      if (intent.coin) qs.set('coin', intent.coin.symbol);
      if (intent.text) qs.set('ask', intent.text);
      return { shelf: 'agents', mint: null, path: `/agent?${qs.toString()}` };
    }
    case 'private':
      return null;
  }
}

/** Whether a row answers in the line itself instead of opening a screen. */
export function answered(row: AskRow | null | undefined): boolean {
  return Boolean(row?.intent && ANSWERED.has(row.intent.kind));
}

/**
 * The city's row with what the sentence said beyond it: a transfer said «privately» opens «Money» in the
 * private mode, where this build has it; dollars said for a pool, whose ticket takes SOL, ride along for the line to
 * turn into SOL at the price now (`pricedRow`) — the row says so.
 */
export function saidRow(row: AskRow, input: string, on: (id: ShelfId) => boolean, privateOpen: boolean = PRIVATE_OPEN): AskRow {
  const command = row.command;
  if (command.kind === 'money' && command.place === 'send' && privateOpen && on('portfolio') && privateSaid(input)) {
    return { ...row, target: { shelf: 'portfolio', mint: null, path: PRIVATE_SEND_PATH }, intent: { kind: 'private' } };
  }
  if (command.kind === 'pool' && command.amount === null) {
    const usd = usdSaid(input);
    if (usd) return { ...row, usd };
  }
  return row;
}

/**
 * The rows as the screen in front takes them: a plain buy or sell said on the Swap screen fills that screen's form, and
 * the person stays on it (QA 19.11: «купи SOL на 10 USDC» on «Обмін» led to the Spot). A limit, a chart or a coin's own
 * screen still opens the coin's.
 */
export function stayOn(rows: readonly AskRow[], here: ShelfId | null, on: (id: ShelfId) => boolean): AskRow[] {
  if (here !== 'swap' || !on('swap')) return [...rows];
  return rows.map((row) => ((row.command.kind === 'buy' || row.command.kind === 'sell') && row.target.shelf === 'market' ? { ...row, target: at('swap') } : row));
}

/**
 * Whether the sentence asks for a buy or a sale on a condition the terminal cannot rest — a buy on a rise, a condition
 * with no level, on another coin: the line then asks which action, and no model is asked to guess a screen for it.
 */
export function conditionUnsure(input: string, book: Book, context: Context): boolean {
  return readCondition(input, book, context)?.kind === 'unsure';
}

/** A coin's price now as the line knows it, in dollars; null when it knows none. */
export type PriceOf = (mint: string) => number | null;

/**
 * A conditional order as its screen takes it: the price from the price now and the per cent said (`off`), in what the
 * pair is priced in — dollars, or SOL. A price the line does not know is left for the person to write: the order still
 * opens on its coin, with the amount said.
 */
export function pricedRow(row: AskRow, priceOf: PriceOf, solMint: string): AskRow {
  const command = row.command;
  // Dollars said where the ticket takes SOL — a pool, staking — are SOL at the price now; no price, no amount.
  if (row.usd && command.kind === 'pool' && command.amount === null) {
    const amount = solOfUsd(row.usd, priceOf(solMint));
    return amount ? { ...row, command: { ...command, amount } } : row;
  }
  if (row.intent?.kind === 'stake' && row.intent.amount === null && row.intent.usd) {
    const amount = solOfUsd(row.intent.usd, priceOf(solMint));
    return amount ? { ...row, intent: { ...row.intent, amount } } : row;
  }
  if (command.kind !== 'order' || command.off === undefined || command.price !== null) return row;
  const unit = command.pay === 'SOL' ? priceOf(solMint) : 1;
  const price = unit === null ? null : priceOff(priceOf(command.coin.mint), command.off, unit);
  return { ...row, command: { ...command, price } };
}

/* ------------------------------------------------------------------------------------------------ The model */

/** Words that hand the work over or put it on a schedule: a plain trade read with one of them is the agent's job. */
const HANDED = /(?<![\p{L}\p{N}])(за мене|замість мене|для мене|сам|сама|самостійно|автоматично|щодня|щотижня|щомісяця|кожен|кожного|кожну|щоранку|for me|on my behalf|instead of me|by itself|automatically|daily|weekly|monthly|every|each|агент\p{L}*|бот\p{L}*|agent|agents|bot|bots|доглядай|look after|знаходь|шукай|find|scout)(?![\p{L}\p{N}])/iu;

/**
 * Whether the line asks the model for a sentence (registry: the rules first and free, the model when they did
 * not understand): nothing read, or only a question for Ryntra that is not asked as a question; an agent's job read
 * without the digits the sentence typed, or without the agent it names; a plain trade said with words that hand it over
 * or put it on a schedule («купуй SOL щодня»). A sentence that ends with «?» is a question: Ryntra answers it.
 */
export function modelWanted(sentence: string, first: AskRow | null): boolean {
  const said = sentence.trim();
  if (!said || /\?\s*$/u.test(said)) return false;
  // A perpetual the line read itself, a live sentence: the screen takes it as said, no model is asked.
  if (first?.perp || first?.perpAgent || first?.call || first?.intent || first?.newMarket || first?.today) return false;
  if (!first || first.command.kind === 'ask') return true;
  const command = first.command;
  // Dollars a day («торгуй JUP на $20 на день»): the AI trader's card turns them into SOL at the price now.
  if (command.kind === 'autopilot' && command.ask.kind === 'trade') return command.ask.perDaySol === null && /\d/u.test(said) && dayUsd(said) === null;
  if (command.kind === 'hire') return command.ask.role === null;
  if (command.kind === 'buy' || command.kind === 'sell' || command.kind === 'coin' || command.kind === 'earn') return HANDED.test(said);
  return false;
}

/** What the model's draft gives the line: the row of the shelf that fills the card, a question back, or nothing it can open. */
export type PlanAnswer = Readonly<{ kind: 'row'; row: AskRow }> | Readonly<{ kind: 'clarify'; need: SentenceNeed; word?: string }> | null;

/**
 * The model's draft for a sentence, checked by the engine against the person's words and the book (`readDraft`), as the
 * row of the shelf whose card it fills — on the shelves that are on, by the gates the line itself opens. Null when the
 * plan has no shelf here: the line then reads the sentence by its own rules.
 */
export function planAnswer(draft: unknown, sentence: string, book: Book, on: (id: ShelfId) => boolean, engine: Gates): PlanAnswer {
  const reading = readDraft(draft, sentence, book.coins);
  if (reading.kind === 'clarify') return reading.word ? { kind: 'clarify', need: reading.need, word: reading.word } : { kind: 'clarify', need: reading.need };
  const gates = gatesFor(on, engine);
  const command = planRecurring(reading.plan, gates) ?? planCommand(reading.plan, gates, crewOpen(gates, on('earn')));
  const target = command ? targetOf(command) : null;
  return command && target && on(target.shelf) ? { kind: 'row', row: { key: `plan:${keyOf(command)}`, command, target } } : null;
}

/* ------------------------------------------------------------------------------------- coins beyond the market's top */

/** A coin of the engine's own lists as the line needs it: the market-depth answer's fields it reads. */
export type ShelfCoin = Readonly<{ id: string; symbol: string; name: string; kind: string; verified: boolean; copyOf?: string | null }>;

/** A coin of a token search as the line needs it (`city/lib/search/rank.ts` `CatalogRow`, with its own-ticker check). */
export type FoundCoin = Readonly<{ mint: string; symbol: string | null; name: string | null; isVerified: boolean | null; isSuspicious: boolean; ownTicker: boolean }>;

const plainTicker = (symbol: string) => symbol.replace(/^\$+/u, '').trim();

/**
 * The book with the coins the market's top does not hold (release 20.11: «buy ANT for 1 SOL» — the Anthropic share fell
 * out of the city's top at night and the line said «ANT is not on the market»): the engine's own shelf of verified
 * stocks and private companies, by their real addresses. The market's coins come first and keep their tickers: a shelf
 * coin never takes a ticker the book already names, a coin the engine does not verify or marks as a copy never joins.
 * Pure: a book and the shelf's coins in, a book out.
 */
export function withShelf(book: Book, shelf: readonly ShelfCoin[]): Book {
  const mints = new Set(book.coins.map((coin) => coin.mint));
  const tickers = new Set(book.coins.map((coin) => coin.symbol.toUpperCase()));
  const added: Book['coins'][number][] = [];
  for (const coin of shelf) {
    const symbol = plainTicker(coin.symbol);
    if ((coin.kind !== 'stock' && coin.kind !== 'preipo') || !coin.verified || coin.copyOf || !symbol) continue;
    if (mints.has(coin.id) || tickers.has(symbol.toUpperCase())) continue;
    mints.add(coin.id);
    tickers.add(symbol.toUpperCase());
    added.push({ mint: coin.id, symbol, name: coin.name, icon: `/api/icon/${coin.id}`, tower: true });
  }
  return added.length ? { coins: [...book.coins, ...added] } : book;
}

/**
 * The one coin a token search names by this ticker exactly: verified, not called suspicious, wearing its own ticker
 * (not a known coin's on another address). Two such coins, or none — null: the line asks which coin.
 */
export function foundCoin(word: string, rows: readonly FoundCoin[]): Book['coins'][number] | null {
  const wanted = plainTicker(word).toUpperCase();
  if (!wanted) return null;
  const hits = rows.filter((row) => row.symbol && plainTicker(row.symbol).toUpperCase() === wanted && row.isVerified === true && !row.isSuspicious && row.ownTicker);
  const mints = new Set(hits.map((row) => row.mint));
  if (mints.size !== 1) return null;
  const row = hits[0]!;
  return { mint: row.mint, symbol: plainTicker(row.symbol!), name: row.name ?? row.symbol!, icon: `/api/icon/${row.mint}`, tower: true };
}
