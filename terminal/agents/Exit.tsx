'use client';

import { MANDATE_EXIT } from '@/city/lib/bots/mandate';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { TRADER_EXIT, type ExitRules } from '@/lib/mandate/exit';
import { KNOWN_STOCKS } from '@/lib/stocks/known-stocks';
import { Info } from '@/terminal/ui';
import { AGENTS } from './words';
import a from './agents.module.css';

/** Basis points as the person reads them: 1 500 → «15», 20 000 of the cost → «2». */
const pct = (bps: number) => String(bps / 100);
const times = (bps: number) => String(bps / 10_000);

const STOCKS: ReadonlySet<string> = new Set(KNOWN_STOCKS.map((one) => one.mint));

/**
 * Whether this ticket carries the agent's own exit: where the deployment lets the agent sell, and not where the
 * card says otherwise (`chosen` false). What it says here is what she signs (`signTrade`'s `exit`). Whatever
 * the coin — a stock's regular buys carry it too, by the stock's own rules (`stockTicket`), so the agent sells the stock
 * on her stop by itself and no longer only buys it.
 */
export function sellsOnItsOwn(chosen?: boolean): boolean {
  return MANDATE_EXIT && chosen !== false;
}

/**
 * Whether the ticket's coin is a tokenized stock: the book of known stocks, or the card's own shelf of
 * companies (`shelf`, the stocks the bot offers). A stock is signed with the stock's rules — the stop alone
 * (`lib/bots/money/gates.ts` `exitRulesOf`) — never the Trader's half at 2x or its fade.
 */
export function stockTicket(coin: string | null, shelf?: ReadonlySet<string>): boolean {
  return coin !== null && (STOCKS.has(coin) || shelf?.has(coin) === true);
}

/**
 * Before the budget's signature, in one line: when the agent sells on its own; the rules in full behind the
 * «i» at the line's end, so its details open inside the panel. The very rules the engine runs (`lib/mandate/exit.ts`),
 * shown only where the deployment lets the agent sell.
 *
 * `stock`: the ticket is a stock's. Its line names the stop alone — the rules handed in hold nothing else —
 * and, for a stock bought only in its exchange's hours (`hours`), that the stop is sold in those hours; behind the «i»,
 * why it waits while the exchange is closed, that her own «Stop» does not, and what the issuer's pause does to a sale.
 */
export function ExitLine({ rules = TRADER_EXIT, stock }: { rules?: ExitRules; stock?: Readonly<{ hours: boolean }> | null }) {
  const w = useWords(AGENTS);
  const lang = useLang();
  if (!MANDATE_EXIT) return null;
  const n = (text: string) => digits(text, lang);
  const parts = [
    w.exitStop(n(pct(rules.stopBps))),
    ...(rules.halfAtBps !== null ? [w.exitHalf(n(times(rules.halfAtBps)))] : []),
    ...(rules.fadeBps !== null ? [w.exitFade] : []),
    ...(rules.holdH !== null ? [w.exitTime(n(String(rules.holdH)))] : []),
    ...(stock?.hours ? [w.exitHours] : []),
  ];
  return (
    <div className={a.exit} data-agent-exit="" data-agent-exit-stock={stock ? (stock.hours ? 'hours' : 'any') : undefined}>
      <span className={a.cap}>{w.exitLine(parts.join(' · '))}</span>
      <Info label={w.exitHow}>
        <span className={a.facts}>
          <span>{w.exitHowStop(n(pct(rules.stopBps)))}</span>
          {rules.halfAtBps !== null ? <span>{w.exitHowHalf(n(times(rules.halfAtBps)))}</span> : null}
          {rules.fadeBps !== null ? <span>{w.exitHowFade(n(pct(rules.fadeBps)))}</span> : null}
          {rules.holdH !== null ? <span>{w.exitHowTime(n(String(rules.holdH)))}</span> : null}
          {stock?.hours ? <span>{w.exitHowHours}</span> : null}
          <span>{w.exitHowBlind}</span>
          {stock ? <span>{w.exitHowIssuer}</span> : null}
          <span>{w.exitHowWallet}</span>
        </span>
      </Info>
    </div>
  );
}
