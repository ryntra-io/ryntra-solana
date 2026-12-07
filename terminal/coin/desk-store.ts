import {
  DESK_EMPTY,
  LEGACY_COIN_DESK_KEY,
  TRADING_FOLDABLE,
  deskKey,
  type DeskMemory,
  type DeskPart,
} from '../ui/desk/rules.ts';
import {
  hydrateDesk as hydrateScreenDesk,
  resetDesk as resetScreenDesk,
  setDeskFolded as setScreenDeskFolded,
  setDeskMeasure as setScreenDeskMeasure,
  useDeskStore,
} from '../ui/desk/store.ts';

/** Per-screen storage key for the coin desk; falls back once to the legacy key on read. */
export const COIN_DESK_SCREEN = 'coin';
export const DESK_KEY = deskKey(COIN_DESK_SCREEN);

type CoinDeskSlice = Readonly<{ memory: DeskMemory; read: boolean }>;

let cachedSlice: CoinDeskSlice = { memory: DESK_EMPTY, read: false };

function sliceOf(byScreen: Readonly<Record<string, DeskMemory>>, readMap: Readonly<Record<string, boolean>>): CoinDeskSlice {
  const memory = byScreen[COIN_DESK_SCREEN] ?? DESK_EMPTY;
  const read = Boolean(readMap[COIN_DESK_SCREEN]);
  if (cachedSlice.memory !== memory || cachedSlice.read !== read) {
    cachedSlice = { memory, read };
  }
  return cachedSlice;
}

export function useDesk<T>(selector: (state: CoinDeskSlice) => T): T {
  return useDeskStore((st) => selector(sliceOf(st.byScreen, st.read)));
}

useDesk.getState = (): CoinDeskSlice => {
  const st = useDeskStore.getState();
  return sliceOf(st.byScreen, st.read);
};

export function hydrateDesk(): void {
  hydrateScreenDesk(COIN_DESK_SCREEN, { fallbackKey: LEGACY_COIN_DESK_KEY, foldable: TRADING_FOLDABLE });
}

export function setDeskMeasure(part: DeskPart, value: number | null): void {
  setScreenDeskMeasure(COIN_DESK_SCREEN, part, value);
}

export function setDeskFolded(part: DeskPart, folded: boolean): void {
  setScreenDeskFolded(COIN_DESK_SCREEN, part, folded);
}

export function resetDesk(): void {
  resetScreenDesk(COIN_DESK_SCREEN);
}
