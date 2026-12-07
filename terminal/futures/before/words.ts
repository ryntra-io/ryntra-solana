import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The line before an entry, next to the futures ticket's action: why I enter, where I am wrong, how much I risk — the
 * size counted from that risk — and one fact from the person's own trades. A fact, never advice; nothing here holds an
 * order back.
 */

/** «угода» counted the Ukrainian way: 1 угода, 2 угоди, 5 угод. */
const ugod = (count: string): string => {
  const n = Math.abs(Math.trunc(Number(count.replace(/\D/g, '')) || 0));
  if (n % 10 === 1 && n % 100 !== 11) return 'угода';
  if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return 'угоди';
  return 'угод';
};

export const BEFORE = words(
  {
    title: 'Before entry',
    open: 'Open the line before entry',
    prompt: 'why · where wrong · risk',
    about: 'What the line before entry does',
    info: 'Say why you enter, where the idea is wrong and how much you risk: the size counts itself from that risk to your stop. Under it stands one fact from your own trades. Nothing here holds an order back, and the safety stop stays as it is.',
    why: 'Why I enter',
    whyHint: 'One reason',
    wrong: 'Where I am wrong',
    risk: 'How much I risk',
    riskLine: (usd: string) => `Risk ${usd} to the stop`,
    sizeFrom: (usd: string) => `Size ${usd} from the risk`,
    stopSide: 'The stop stands on the wrong side of the entry',
    rule: 'Rule of the day',
    fact: 'From your trades',
    streak: (losses: string, lost: string, count: string) => `After ${Number(losses) === 3 ? 'three' : 'two'} losses in a row: ${lost} of the next ${count} at a loss`,
    noStop: (trades: string, net: string) => `Without a stop: ${trades} trades, ${net}`,
    marketSide: (symbol: string, side: string, wins: string, trades: string, net: string) => `${symbol} ${side}: ${wins} of ${trades} in profit, ${net}`,
    market: (symbol: string, wins: string, trades: string, net: string) => `${symbol}: ${wins} of ${trades} in profit, ${net}`,
    long: 'long',
    short: 'short',
  },
  {
    title: 'Перед входом',
    open: 'Відкрити рядок перед входом',
    prompt: 'чому · де неправий · ризик',
    about: 'Що робить рядок перед входом',
    info: 'Скажи, чому входиш, де ідея неправа і скільки ризикуєш: розмір рахується сам від цього ризику до твого стопа. Під ним — один факт із твоїх угод. Тут ніщо не тримає ордер, а захисний стоп лишається як є.',
    why: 'Чому входжу',
    whyHint: 'Одна причина',
    wrong: 'Де я неправий',
    risk: 'Скільки ризикую',
    riskLine: (usd: string) => `Ризик ${usd} до стопа`,
    sizeFrom: (usd: string) => `Розмір ${usd} від ризику`,
    stopSide: 'Стоп стоїть не з того боку від входу',
    rule: 'Правило дня',
    fact: 'З твоїх угод',
    streak: (losses: string, lost: string, count: string) => `Після ${Number(losses) === 3 ? 'трьох' : 'двох'} мінусів поспіль: ${lost} з ${count} наступних — у мінусі`,
    noStop: (trades: string, net: string) => `Без стопа: ${trades} ${ugod(trades)}, ${net}`,
    marketSide: (symbol: string, side: string, wins: string, trades: string, net: string) => `${symbol} ${side}: ${wins} з ${trades} у плюсі, ${net}`,
    market: (symbol: string, wins: string, trades: string, net: string) => `${symbol}: ${wins} з ${trades} у плюсі, ${net}`,
    long: 'лонг',
    short: 'шорт',
  },
);
