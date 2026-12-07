'use client';

import { useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { QuietLink } from '@/terminal/ui';
import { FuturesAgentCards } from './FuturesAgentCards';
import { futuresAgentHref } from './say';
import { FUT_AGENT } from './words';
import f from './futures-agent.module.css';

/**
 * The Futures shelf's «Agent» view (the desk's bottom panel): her futures agents at work, each with its position, her
 * result and her stop, and one quiet door to the agent's budget ticket on the market open here.
 */
export function FuturesAgentUnder() {
  const w = useWords(FUT_AGENT);
  const symbol = useExchange((st) => st.symbol);
  return (
    <div className={f.under} data-futures-agent-under="">
      <FuturesAgentCards limit={3} />
      <div className={f.row}>
        <span />
        <QuietLink href={futuresAgentHref(`trade ${symbol}-PERP`)} size="s">
          {w.give}
        </QuietLink>
      </div>
    </div>
  );
}
