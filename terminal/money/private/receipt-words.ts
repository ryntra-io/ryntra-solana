import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The page a receipt link opens: one payment — to whom, how much, in what, what for, when, and its
 * transaction. «Private», never «anonymous»; nothing here says the chain proves the sum.
 */
export const RECEIPT_WORDS = words(
  {
    title: 'Receipt',
    net: 'Test network',
    paid: 'Signed by the payer',
    to: 'To',
    from: 'From',
    forWhat: 'For',
    date: 'Date',
    tx: 'Transaction',
    openTx: 'See the transaction',
    details: 'Details',
    broken: 'This receipt link is not whole. Ask for it again.',
    otherNet: 'This receipt is from another network.',
    how: 'What this receipt is',
    how1: 'One payment, from the payer’s own record. Nothing of other payments, nor the payer’s balance.',
    how2: 'The payer signed what it says; the transaction shows that a transfer took place — on chain the amount is hidden.',
    how3: 'The payer’s wallet signed it, and this page checks the signature; the link holds the receipt itself and no server sees it.',
  },
  {
    title: 'Квитанція',
    net: 'Тестова мережа',
    paid: 'Підписав платник',
    to: 'Кому',
    from: 'Від',
    forWhat: 'За що',
    date: 'Дата',
    tx: 'Транзакція',
    openTx: 'Переглянути транзакцію',
    details: 'Деталі',
    broken: 'Посилання на квитанцію неповне. Попроси його ще раз.',
    otherNet: 'Ця квитанція з іншої мережі.',
    how: 'Що це за квитанція',
    how1: 'Один платіж із власного запису платника. Нічого про інші платежі й про баланс платника.',
    how2: 'Платник підписав те, що тут написано; транзакція показує, що переказ був, — у мережі суму сховано.',
    how3: 'Її підписав гаманець платника, і ця сторінка перевіряє підпис; посилання саме несе квитанцію, жоден сервер її не бачить.',
  },
);
