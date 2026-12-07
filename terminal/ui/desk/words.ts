import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * Words of the reusable configurable desk kit (`terminal/ui/desk/`), in English and Ukrainian with identical keys.
 * Panel names themselves are always supplied by each screen.
 */
export const DESK_UI = words(
  {
    fold: 'Fold',
    unfold: 'Unfold',
    reset: 'Reset layout',
    panel: 'Panel',
    resizeWidth: (label: string) => `Width of ${label}`,
    resizeHeight: (label: string) => `Height of ${label}`,
  },
  {
    fold: 'Згорнути',
    unfold: 'Розгорнути',
    reset: 'Повернути стандарт',
    panel: 'Панель',
    resizeWidth: (label: string) => `Ширина: ${label}`,
    resizeHeight: (label: string) => `Висота: ${label}`,
  },
);
