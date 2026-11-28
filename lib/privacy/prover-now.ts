/**
 * Where the page's private proofs are computed now, for the «i» of the band «others see»: `device` once the
 * device prover holds an everyday key and has not failed here, `enclave` otherwise. Written by `prover.client.ts`; the
 * kit's band reads this one small store and loads none of the prover. No secret here: one word.
 */

import { create } from 'zustand';
import type { ProverPath } from './prover-route.ts';

export const useProverNow = create<Readonly<{ path: ProverPath }>>(() => ({ path: 'enclave' }));
