import { words } from '../../city/lib/i18n/dict.ts';

/**
 * The words of the ladder the agent puts in by itself, in English and Ukrainian: one line a ladder, «Stop», and what the
 * «i» keeps — the one signature, the stop, the keys. Nothing here promises a result.
 */
export const LADDER_WORDS = words(
  {
    title: 'Your agent holds',
    watching: (symbol: string) => `Your agent puts the ladder in when $${symbol} reaches its pool`,
    standing: (symbol: string) => `Your agent put the ladder in for $${symbol}`,
    partial: (symbol: string) => `Finish the approval so your agent can hold $${symbol}`,
    stopped: (symbol: string) => `Your agent no longer holds $${symbol}`,
    checking: 'Checking the chain',
    terms: (x: string, months: string) => `above ×${x} · ${months} mo`,
    stop: 'Stop',
    resume: 'Continue',
    wallet: 'Sign in your wallet',
    how: 'How it works',
    howOnce: 'You signed once: your coins wait in your own smart account. When the coin reaches its pool, the agent puts the ladder in and locks it — no signature of yours.',
    howStop: '«Stop» brings everything back to your wallet — the ladder with its lock, and any coins and SOL left. The keys stay yours.',
  },
  {
    title: 'Ваш агент тримає',
    watching: (symbol: string) => `Агент поставить драбину, щойно $${symbol} вийде на пул`,
    standing: (symbol: string) => `Агент поставив драбину для $${symbol}`,
    partial: (symbol: string) => `Завершіть схвалення, щоб агент тримав $${symbol}`,
    stopped: (symbol: string) => `Агент більше не тримає $${symbol}`,
    checking: 'Перевіряємо ланцюг',
    terms: (x: string, months: string) => `вище ×${x} · ${months} міс.`,
    stop: 'Стоп',
    resume: 'Продовжити',
    wallet: 'Підпишіть у гаманці',
    how: 'Як це працює',
    howOnce: 'Ви підписали раз: монети чекають у вашому смарт-рахунку. Щойно монета вийде на пул, агент сам поставить драбину й замкне її — без вашого підпису.',
    howStop: '«Стоп» повертає все у ваш гаманець — драбину з замком і залишок монет та SOL. Ключі лишаються вашими.',
  },
);
