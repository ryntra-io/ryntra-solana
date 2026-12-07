import { words } from '../../../city/lib/i18n/dict.ts';

/** A wallet's stock orders that are not over: one line an order, on the Portfolio at the head of its history. */
export const STOCK_ORDERS = words(
  {
    label: 'Open orders',
    stagePlaced: 'Placed',
    stageLanding: 'On its way',
    landing: (stock: string) => `${stock} order on its way`,
    placedFor: (amount: string, stock: string) => `${amount} USDC placed for ${stock}. It fills, or your money comes back.`,
    placed: (stock: string) => `${stock} order placed. It fills, or your money comes back.`,
    stock: 'Stock',
    view: 'View the order on Solscan',
  },
  {
    label: 'Відкриті ордери',
    stagePlaced: 'Відкрито',
    stageLanding: 'У дорозі',
    landing: (stock: string) => `Ордер ${stock} у дорозі`,
    placedFor: (amount: string, stock: string) => `${amount} USDC в ордері на ${stock}. Його виконають — або кошти повернуться.`,
    placed: (stock: string) => `Ордер ${stock} відкрито. Його виконають — або кошти повернуться.`,
    stock: 'Акція',
    view: 'Відкрити ордер на Solscan',
  },
);
