/**
 * The device prover's proving keys from Ryntra's own address, so the page's policy keeps `connect-src 'self'`:
 * `next.config.ts` passes `/privacy/keys/<set>/<file>` to the host of the key set the prover pins (its `KEY_BASE_URL`).
 * Only that set and the confidential-transfer keys pass — the keys a device proof uses (`prover-route.ts`); the prover
 * checks each key's size and sha256 against its own pins before it uses it. The host serves byte ranges, which the
 * prover asks for in 8 MB parts, and the rewrite passes them through.
 */

import { PRIVATE_PROVER_KEY_SET, PRIVATE_PROVER_KEYS } from './network.ts';

/** Where the pinned key set lives: the prover's `KEY_BASE_URL` without its set folder. */
export const PROVER_KEY_HOST = 'https://d3gbdb0egjwcw9.cloudfront.net/proving-keys';

export function proverKeyRewrites(): { source: string; destination: string }[] {
  return [
    {
      source: `${PRIVATE_PROVER_KEYS}/:file(transfer_confidential_[0-9]+_[0-9]+\\.zopro)`,
      destination: `${PROVER_KEY_HOST}/${PRIVATE_PROVER_KEY_SET}/:file`,
    },
  ];
}
