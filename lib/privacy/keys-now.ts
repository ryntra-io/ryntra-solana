/**
 * What the band «others see» needs of the private balance: whether the connected wallet cannot give the
 * keys, and which wallet it is. A mirror the private balance (`usePrivate.ts`) writes on every change of its state, so
 * the kit's band (`terminal/ui/PrivacyBand.tsx`) reads one small store and brings none of the private balance's steps,
 * SDK loader or vault into every screen. No secret here: a reason word and a wallet's name.
 */

import { create } from 'zustand';
import type { KeysCannot } from './check.ts';

/** `cannot` — set only while the private balance's state is «cannot»; `owner` — the address it was said for. */
export type KeysNow = Readonly<{ cannot: KeysCannot | null; wallet: string | null; owner: string | null }>;

export const useKeysNow = create<KeysNow>(() => ({ cannot: null, wallet: null, owner: null }));
