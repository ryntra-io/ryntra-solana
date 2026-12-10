import { OFFER, type Offer } from '../../city/lib/partners/facts.ts';
import type { PayoutsState } from '../../city/lib/partners/payouts.ts';
import { PARTNER_TERMS } from '../../city/lib/partners/terms.ts';

/**
 * «For partners» (the partner programme: the operator's terms, `city/lib/partners/terms.ts`): a tab of «Rewards» and an item
 * of the menu only while the programme is open — its terms set and, as the server says (`city/lib/partners/payouts.ts`),
 * its payouts running. Until then the city's «Partners» and the site's `/partners` say it is counting; the terminal shows
 * nothing of it, never a «soon». The day the payouts run, the tab and the item stand with them, with no change here.
 */
export const PARTNERS_OFFER: Offer | null = OFFER;

/** Whether «For partners» stands: the terms set, and the server's word that payouts run; null — not read yet. */
export function partnersOpen(payouts: PayoutsState | null, offer: Offer | null = PARTNERS_OFFER): boolean {
  return offer !== null && payouts === 'open';
}

/** The partner page of the site, where a partner reads the whole programme and its calculator. */
export const PARTNERS_PAGE = '/partners';

/** How often a partner is paid, by the same terms. */
export const PARTNERS_CADENCE: 'weekly' | 'monthly' | null = PARTNER_TERMS.cadence;
