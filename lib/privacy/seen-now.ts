/**
 * Whether the open private balance can be counted from the outside now (`seen-state.ts`), for the lines that
 * say what private hides: the header's «i», «Earn» from the private balance. A mirror the private balance
 * (`usePrivate.ts`) writes after every read of it, so a screen reads one small store and brings none of the private
 * balance's steps, SDK loader or vault with it. No secret here: one word.
 *
 * `counted` until a balance is open and read — the safe side: nothing is said to be hidden before it is known to be.
 */

import { create } from 'zustand';
import type { BalanceSeen } from './seen-state.ts';

export const useSeenNow = create<Readonly<{ balance: BalanceSeen }>>(() => ({ balance: 'counted' }));

/* Development only, as `window.__privateSeen` (beside `window.__private`): the shots set the word without a private
   balance read from the network. Never in a production bundle. */
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __privateSeen: useSeenNow });
