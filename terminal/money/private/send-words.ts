import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * «Money → Send» and «Receive» in the private mode, in English and Ukrainian. «Private», never «anonymous»:
 * who sends and who gets it are seen; the coin and the amount are not.
 */
export const PRIVATE_SEND = words(
  {
    title: 'Send privately',
    offLine: 'Turn on the private balance — then a transfer hides its coin and amount.',
    lockedLine: 'Your private balance is on. Open it with one signature to send from it.',
    emptyLine: 'Nothing in the private balance yet. Hide a coin in «Portfolio» first.',
    toPortfolio: 'To «Portfolio»',
    coin: 'Coin',
    inPrivate: (amount: string) => `Private ${amount}`,
    over: 'More than in the private balance',
    fee: (amount: string, rate: string) => `Ryntra fee ${amount} · ${rate}%`,
    noName: 'No such name',
    request: 'A payment request — pay it in the open mode: it names its own coin and amount.',
    self: 'This is your own address.',
    nameMoved: 'The name now points to another address — check it again.',
    receivePrivate: 'Private transfers to this address land in your private balance — the coin and amount are hidden.',
    receiveOff: 'Turn on the private balance, and private transfers to this address land in it.',
    receiveOn: 'Turn on the private balance',
  },
  {
    title: 'Надіслати приватно',
    offLine: 'Увімкни приватний баланс — тоді в переказі сховано монету й суму.',
    lockedLine: 'Приватний баланс увімкнено. Відкрий його одним підписом, щоб надсилати з нього.',
    emptyLine: 'У приватному балансі ще нічого. Спершу сховай монету в «Портфелі».',
    toPortfolio: 'До «Портфеля»',
    coin: 'Монета',
    inPrivate: (amount: string) => `Приватно ${amount}`,
    over: 'Більше, ніж у приватному балансі',
    fee: (amount: string, rate: string) => `Комісія Ryntra ${amount} · ${rate}%`,
    noName: 'Такого імені немає',
    request: 'Запит на оплату — заплати його у відкритому режимі: він сам називає монету й суму.',
    self: 'Це твоя адреса.',
    nameMoved: 'Ім’я тепер веде на іншу адресу — перевір ще раз.',
    receivePrivate: 'Приватні перекази на цю адресу лягають у твій приватний баланс — монету й суму сховано.',
    receiveOff: 'Увімкни приватний баланс — і приватні перекази на цю адресу ляжуть у нього.',
    receiveOn: 'Увімкнути приватний баланс',
  },
);
