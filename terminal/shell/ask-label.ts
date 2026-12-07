import { lockOf } from '../../city/lib/command/hold.ts';
import type { Command } from '../../city/lib/command/parse.ts';
import { digits, type Same } from '../../city/lib/i18n/dict.ts';
import type { Lang } from '../../city/lib/i18n/langs.ts';
import { shortAddress } from '../../city/lib/trade/format.ts';
import type { PerpSay } from '../futures/say.ts';
import { SAY_FLOOR } from '../futures/hedge/link-words.ts';
import type { FuturesAgentSay } from '../agents/futures/say.ts';
import type { AskRow } from './ask-route.ts';
import { ASK } from './words.ts';

type AskWords = Same<(typeof ASK)['en']>;

/** A ticker as the rows write it: no leading $. */
const sym = (symbol: string) => symbol.replace(/^\$+/u, '');

/** What a buy pays: «$50» when no coin was said (a bare number is dollars), else «0.5 SOL». */
function paid(amount: string | null, pay: 'SOL' | 'USDC' | null, share: number | null): string {
  if (amount) return pay ? `${amount} ${pay}` : `$${amount}`;
  return share !== null ? `${share}%` : '';
}

/** What a row under the agent's line says, in the language given: the action and its numbers, nothing technical. */
export function askLabel(command: Command, lang: Lang, now: Date = new Date()): string {
  const w: AskWords = ASK[lang];
  const n = (text: string) => digits(text, lang);
  switch (command.kind) {
    case 'buy':
      return w.buy(sym(command.coin.symbol), n(paid(command.amount, command.pay, command.share)));
    case 'sell':
      return w.sell(sym(command.coin.symbol), n(command.amount ? `${command.amount} ${sym(command.coin.symbol)}` : command.share !== null ? `${command.share}%` : ''));
    case 'order': {
      const coin = sym(command.coin.symbol);
      // A conditional order says its per cent: «Buy ANT 5% lower».
      if (command.off !== undefined) {
        const pct = n(String(Math.abs(command.off) / 100));
        return command.mode === 'stop' ? w.stopOff(coin, pct) : w.limitOff(coin, command.side === 'buy', pct);
      }
      return command.mode === 'stop' ? w.stop(coin) : w.limit(coin, command.side === 'buy');
    }
    case 'ladder':
      return w.ladder(sym(command.ask.coin.symbol), command.ask.action === 'buy');
    case 'chart':
    case 'coin':
      return w.coin(sym(command.coin.symbol));
    case 'mint':
      return w.mint(shortAddress(command.mint));
    case 'money':
      return command.place === 'portfolio' ? w.portfolio : command.place === 'activity' ? w.activity : command.place === 'topup' ? w.topup : command.place === 'send' ? w.send : command.place === 'bridge' ? w.bridge : w.topup;
    case 'earn':
      return w.earn;
    case 'dollar':
      return w.dollar;
    case 'launch': {
      const launch = w.launch(command.symbol ? `$${sym(command.symbol)}` : '');
      // The multiple and the lock taken — the nearest of the engine's to what was said — are said in the row.
      return command.hold ? `${launch} · ${n(w.holdAbove(String(command.hold.x), String(lockOf(command.hold.term, now))))}` : launch;
    }
    case 'hold':
    {
      const coin = sym(command.coin.symbol) || shortAddress(command.coin.mint);
      const what = command.amount ? `${command.amount} ${coin}` : command.share !== null ? `${command.share}% ${coin}` : coin;
      return n(w.hold(what, String(command.ask.x), String(lockOf(command.ask.term, now))));
    }
    case 'pool':
      return n(w.pool(`${sym(command.pair[0].symbol)}-${sym(command.pair[1].symbol)}`, command.amount ?? '', command.pro));
    // A regular purchase opens Recurring buys: the row says the coin and the sum with its rhythm, as said.
    case 'instruct': {
      const order = command.instruction;
      if (order.kind !== 'recurring') return w.instruct;
      const every = order.cadence === 'daily' ? w.everyDay : order.cadence === 'weekly' ? w.everyWeek : order.cadence === 'monthly' ? w.everyMonth : '';
      const sum = order.usd ? `${n(`$${order.usd}`)}${every ? ` ${every}` : ''}` : every;
      return w.recurring([order.coin ? sym(order.coin.symbol) : '', sum].filter(Boolean).join(' · '));
    }
    case 'instructions':
      return w.instructions;
    // New launches bought early open the Scout (`targetOf`), not a budget: the row says where it leads.
    case 'autopilot':
      return command.ask.kind !== 'trade' ? w.agentLaunch : command.ask.plan?.id === 'early' ? w.scout : w.agentTrade;
    case 'pilot':
      return w.pilot;
    case 'hire':
      return w.hire;
    case 'learn':
      return w.learn;
    case 'ask':
      return w.ask(command.question);
  }
}

/** What a perpetual's row says: «Long SOL · ×5 · $50» — the money put in, as the ticket's Margin shows it. */
export function perpLabel(perp: PerpSay, lang: Lang): string {
  const w: AskWords = ASK[lang];
  // A stop and a take said as a move from the price: «SL −5 %», «TP +10 %» after the money.
  const legs = [perp.stopPercent ? `SL −${perp.stopPercent}%` : '', perp.takePercent ? `TP +${perp.takePercent}%` : ''].filter(Boolean).join(' · ');
  const scaleMeta = perp.scale
    ? w.perpScale(
        perp.scale.reduceOnly,
        perp.scale.count ? String(perp.scale.count) : '',
        perp.scale.from && perp.scale.to ? `$${perp.scale.from}–$${perp.scale.to}` : '',
      )
    : '';
  // A floor said: «· with a floor», or its line when one was named — «· floor $58».
  const floor = perp.floor ? (perp.floor.line ? SAY_FLOOR[lang].tagAt(`$${perp.floor.line}`) : SAY_FLOOR[lang].tag) : '';
  return digits(w.perp(perp.side === 'long', perp.symbol, perp.leverage ? `×${perp.leverage}` : '', [scaleMeta, perp.usd ? `$${perp.usd}` : '', legs, floor].filter(Boolean).join(' · ')), lang);
}

/** The futures agent's row: «Agent trades SOL-PERP · $50 · ×3 · SL −5%» — her numbers as the ticket will show them. */
export function perpAgentLabel(said: FuturesAgentSay, lang: Lang): string {
  const w: AskWords = ASK[lang];
  const twapStep =
    said.twap?.intervalSeconds != null
      ? said.twap.intervalSeconds >= 3_600 && said.twap.intervalSeconds % 3_600 === 0
        ? w.perpStepH(String(said.twap.intervalSeconds / 3_600))
        : w.perpStepM(String(Math.max(1, Math.round(said.twap.intervalSeconds / 60))))
      : '';
  const twapMeta = said.twap ? w.perpTwap(said.twap.slices ? String(said.twap.slices) : '', twapStep) : '';
  const parts = [twapMeta, said.usd ? `$${said.usd}` : '', said.leverage ? `×${said.leverage}` : '', said.stopPercent ? `SL −${said.stopPercent}%` : '', said.takePercent ? `TP +${said.takePercent}%` : ''].filter(Boolean).join(' · ');
  return digits(w.perpAgent(said.symbol, parts), lang);
}

/**
 * What a row under the agent's line says, whatever reads it: a perpetual's, a live sentence's, or the city's
 * reading — with what the sentence said beyond it (dollars for a pool, «privately»).
 */
export function rowLabel(row: AskRow, lang: Lang, now: Date = new Date()): string {
  const w: AskWords = ASK[lang];
  const n = (text: string) => digits(text, lang);
  if (row.perpAgent) return perpAgentLabel(row.perpAgent, lang);
  if (row.perp) return perpLabel(row.perp, lang);
  if (row.newMarket) return w.newMarket(row.newMarket.question);
  if (row.call) {
    const call = row.call;
    const side = call.side === 'yes' ? w.callYes : call.side === 'no' ? w.callNo : call.stance === 'against' ? w.callAgainst : w.callFor;
    return n(w.callStake(call.n === null ? '' : String(call.n), side, call.amount ? `${call.amount} USDC` : ''));
  }
  if (row.today) return w.analyseMarket;
  const command = row.command;
  if (row.usd && command.kind === 'pool') return n(w.poolUsd(`${sym(command.pair[0].symbol)}-${sym(command.pair[1].symbol)}`, row.usd, command.pro));
  const intent = row.intent;
  switch (intent?.kind) {
    case 'stop':
      return { agent: w.stopAgent, scout: w.stopScout, grid: w.stopGrid, funding: w.stopFunding, copy: w.stopCopy, bots: w.stopBots }[intent.who];
    case 'exit':
      return w.exitAll;
    case 'grid':
      return n(w.grid(intent.coin ? sym(intent.coin.symbol) : '', intent.low && intent.high ? `${intent.low}–${intent.high}` : ''));
    case 'funding': {
      const parts = [intent.usd ? `$${intent.usd}` : '', intent.shadow ? w.fundingShadow : ''].filter(Boolean).join(' · ');
      return n(w.funding(intent.symbol ?? '', parts));
    }
    case 'copy':
      return w.copy(shortAddress(intent.wallet));
    case 'scout':
      return w.scout;
    case 'stake':
      return n(intent.amount || !intent.usd ? w.stake(intent.amount ?? '') : w.stakeUsd(intent.usd));
    case 'earnHow':
      return w.earnHow;
    case 'help':
      return w.help;
    case 'launchIdea':
      return w.launchIdea(intent.idea);
    case 'marketCheck':
      return w.marketCheck;
    case 'whatChanged':
      return w.whatChanged;
    case 'watchTask': {
      const rhythm = intent.every === '1d' && intent.time ? w.watchAt(intent.time) : w.watchEvery(intent.every);
      return n(w.watchTask(intent.coin ? sym(intent.coin.symbol) : '', rhythm));
    }
    case 'private':
      return `${askLabel(command, lang, now)} · ${w.privately}`;
    default:
      return askLabel(command, lang, now);
  }
}
