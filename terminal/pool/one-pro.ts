import { create } from 'zustand';
import type { ProPier } from '../../city/lib/earn/pro.ts';

/*
 * A DLMM Pro pier read one by one for its own page (`/api/v1/earn/pro/piers?pool=`): the list carries the
 * deepest 200, and a pool past them takes a position all the same. `none` —
 * new money does not go in there (a name barred, «any pool» closed by its emergency switch).
 */

export type OnePro = Readonly<{ status: 'loading' }> | Readonly<{ status: 'ready'; pier: ProPier }> | Readonly<{ status: 'none' }> | Readonly<{ status: 'error' }>;

type Store = {
  byAddress: Readonly<Record<string, OnePro>>;
  /** Reads the pier once; a read that failed is asked again the next time. */
  load: (address: string) => Promise<void>;
};

const READ_MS = 20_000;

/** The answer of the one-pier read as a state. */
export function oneProOf(address: string, status: number, json: unknown): OnePro {
  const piers = json && typeof json === 'object' && Array.isArray((json as { piers?: unknown }).piers) ? ((json as { piers: unknown[] }).piers as ProPier[]) : null;
  if (status >= 200 && status < 300 && piers) {
    const pier = piers.find((entry) => entry && entry.address === address);
    return pier ? { status: 'ready', pier } : { status: 'none' };
  }
  return { status: 'error' };
}

export const useOnePro = create<Store>((set, get) => ({
  byAddress: {},
  load: async (address) => {
    const known = get().byAddress[address];
    if (known && known.status !== 'error') return;
    set({ byAddress: { ...get().byAddress, [address]: { status: 'loading' } } });
    let next: OnePro;
    try {
      const response = await fetch(`/api/v1/earn/pro/piers?pool=${encodeURIComponent(address)}`, { headers: { accept: 'application/json', 'x-ryntra-api': '1' }, signal: AbortSignal.timeout(READ_MS) });
      next = oneProOf(address, response.status, await response.json().catch(() => null));
    } catch {
      next = { status: 'error' };
    }
    set({ byAddress: { ...get().byAddress, [address]: next } });
  },
}));

/** A pier read one by one, once it is there. */
export function onePro(address: string): ProPier | null {
  const read = useOnePro.getState().byAddress[address];
  return read?.status === 'ready' ? read.pier : null;
}
