import { useEffect, useState } from 'react';
import { OPEN_ORDERS_AGAIN_MS, OPEN_ORDERS_IDLE_MS, OPEN_ORDERS_READ, openOrdersOf, type OpenOrder } from './view';

/**
 * A wallet's stock orders that are not over, read while the screen is in front: every few seconds while one stands
 * (it ends within about a minute), once a minute while none does. A read that fails keeps what stood.
 */
export function useOpenOrders(address: string | null): readonly OpenOrder[] {
  const [kept, setKept] = useState<Readonly<{ address: string; orders: readonly OpenOrder[] }> | null>(null);
  useEffect(() => {
    if (!address) return;
    const control = new AbortController();
    let timer: number | undefined;
    const read = async () => {
      let next: readonly OpenOrder[] | null = null;
      if (document.visibilityState === 'visible') {
        try {
          const answer = await fetch(`${OPEN_ORDERS_READ}?wallet=${address}`, { cache: 'no-store', headers: { accept: 'application/json' }, signal: control.signal });
          if (answer.ok) next = openOrdersOf(await answer.json());
        } catch {
          next = null;
        }
      }
      if (control.signal.aborted) return;
      if (next) setKept({ address, orders: next });
      timer = window.setTimeout(read, next && next.length > 0 ? OPEN_ORDERS_AGAIN_MS : OPEN_ORDERS_IDLE_MS);
    };
    void read();
    return () => {
      control.abort();
      window.clearTimeout(timer);
    };
  }, [address]);
  return kept && kept.address === address ? kept.orders : [];
}
