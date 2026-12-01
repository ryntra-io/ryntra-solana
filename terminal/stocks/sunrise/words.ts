import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The words of a stock's company data on its coin's page, where Sunrise's key gives it: the market cap, the
 * last report and the next one, the newest dividend. Short, no machinery: what the company is worth and when it reports.
 */
export const STOCK_COMPANY = words(
  {
    label: 'Company',
    cap: 'Market cap',
    lastReport: 'Last report',
    eps: (eps: string, surprise: string | null) => (surprise ? `EPS ${eps} · ${surprise} vs est.` : `EPS ${eps}`),
    nextReport: 'Next report',
    preMarket: 'before the open',
    postMarket: 'after the close',
    duringMarket: 'during the session',
    dividend: 'Dividend',
    exDate: (date: string) => `ex ${date}`,
  },
  {
    label: 'Компанія',
    cap: 'Капіталізація',
    lastReport: 'Останній звіт',
    eps: (eps: string, surprise: string | null) => (surprise ? `EPS ${eps} · ${surprise} до прогнозу` : `EPS ${eps}`),
    nextReport: 'Наступний звіт',
    preMarket: 'до відкриття',
    postMarket: 'після закриття',
    duringMarket: 'під час торгів',
    dividend: 'Дивіденди',
    exDate: (date: string) => `ex ${date}`,
  },
);
