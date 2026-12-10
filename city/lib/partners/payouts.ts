import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * Where partner payouts stand, as the server says — never typed in a screen. `open` only where the weekly payouts run on
 * this deployment: `GET /api/rewards/partner-facts` answers `payouts.paidAs: 'OPEN'` (`lib/rewards/partner-facts.ts` —
 * the payouts' switch on and the partners' treasury named). Anything else — `COUNTED`, a store that did not answer, a
 * read that failed — is `counting`: shares are counted and kept, and nothing promises a payout the server does not run.
 * Nothing here turns payouts on: they are the partners' treasury's money.
 */
export type PayoutsState = 'counting' | 'open';

export const PARTNER_FACTS_PATH = '/api/rewards/partner-facts';

/** The server's facts as a screen reads them: `open` only for `payouts.paidAs === 'OPEN'`. */
export function payoutsOf(facts: unknown): PayoutsState {
  if (!facts || typeof facts !== 'object') return 'counting';
  const payouts = (facts as { payouts?: unknown }).payouts;
  if (!payouts || typeof payouts !== 'object') return 'counting';
  return (payouts as { paidAs?: unknown }).paidAs === 'OPEN' ? 'open' : 'counting';
}

type Answer = Readonly<{ ok: boolean; json: () => Promise<unknown> }>;
export type PayoutsFetch = (url: string, init?: RequestInit) => Promise<Answer>;

/** `null` while the server's word is not read yet: nothing about payouts is drawn as open meanwhile. */
const usePayoutsRead = create<{ state: PayoutsState | null }>(() => ({ state: null }));

let asked: Promise<PayoutsState> | null = null;

/** Ask the server once for the page; what it does not answer is `counting`. */
export function readPayouts(fetcher: PayoutsFetch = (url, init) => fetch(url, init)): Promise<PayoutsState> {
  asked ??= fetcher(PARTNER_FACTS_PATH, { headers: { accept: 'application/json' } })
    .then(async (answer): Promise<PayoutsState> => (answer.ok ? payoutsOf(await answer.json()) : 'counting'))
    .catch((): PayoutsState => 'counting')
    .then((state) => {
      usePayoutsRead.setState({ state });
      return state;
    });
  return asked;
}

/** The server's word on payouts now; null — not read yet. */
export const payoutsNow = (): PayoutsState | null => usePayoutsRead.getState().state;

/** The server's word on payouts, asked once for the page: null until it answers. */
export function usePayouts(): PayoutsState | null {
  useEffect(() => {
    void readPayouts();
  }, []);
  return usePayoutsRead((st) => st.state);
}
