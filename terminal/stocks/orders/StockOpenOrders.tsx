'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Chip, Icon, Panel, QuietLink } from '@/terminal/ui';
import { useOpenOrders } from './useOpenOrders';
import { openOrderLine } from './view';
import { STOCK_ORDERS } from './words';
import s from './orders.module.css';

/**
 * A wallet's stock orders that are signed and not over: one line an order — what it holds, for which stock, and that
 * it fills or the money comes back — with the way to its transaction. Nothing while there is none: the screen it
 * stands on is as it was.
 */
export function StockOpenOrders({ address }: { address: string | null }) {
  const w = useWords(STOCK_ORDERS);
  const lang = useLang();
  const orders = useOpenOrders(address);
  if (orders.length === 0) return null;
  return (
    <Panel pad="none" edge label={w.label} className={s.orders}>
      {orders.map((order) => (
        <div key={order.key} className={s.order} role="status" data-stock-order={order.stage}>
          <Chip dot tone={order.stage === 'placed' ? 'ok' : 'plain'}>
            {order.stage === 'placed' ? w.stagePlaced : w.stageLanding}
          </Chip>
          <span className={s.line}>{openOrderLine(w, order, lang)}</span>
          <QuietLink href={`https://solscan.io/tx/${encodeURIComponent(order.signature)}`} external size="s" label={w.view}>
            <Icon name="arrow" size="s" />
          </QuietLink>
        </div>
      ))}
    </Panel>
  );
}
