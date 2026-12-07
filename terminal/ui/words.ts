import { pl, words } from '../../city/lib/i18n/dict.ts';

/**
 * The kit's private parts: the header's one switch «Private» with its «i», the quiet «Public here»,
 * the band «others see» and the ring's counter behind its «i». «Private», never «anonymous»: on the current ring the parties are seen, and so are the way in and the
 * way out. Nothing here promises more than the band's facts (`lib/privacy/exposure.ts`).
 *
 * What private hides is said by the person's own state (`lib/privacy/seen-state.ts`): `hides` — nobody has
 * sent them money privately and they have sent none, so their balance is the sum of what went in less what came out,
 * and anyone counts it; `hidesMore` — a private transfer has blurred it. Neither says «balance hidden» outright.
 */
export const PRIVATE_KIT = words(
  {
    open: 'Public',
    private: 'Private',
    hides: 'A transfer hides its coin and amount. Money in and out is seen, so your balance can be counted.',
    hidesMore: 'A transfer hides its coin and amount — money in and out alone no longer adds up to your balance. Both are seen.',
    hidesLabel: 'What private hides',
    openHere: 'Public here',
    openHereLine: 'This screen works in public; private is coming.',
    band: 'Others see',
    who: 'Who',
    to: 'To',
    what: 'What',
    amount: 'Amount',
    seen: 'seen',
    hidden: 'hidden',
    whoElse: 'Who sees what',
    everyone: 'Everyone',
    viewers: 'Those with your view',
    prover: 'The proof server',
    infoLabel: 'How private this is',
    countTitle: 'In the ring now',
    countSol: (sol: string) => `${sol} SOL`,
    countPeople: (n: number) => `${n} private ${n === 1 ? 'balance' : 'balances'}`,
    countCoins: (n: number) => `${n} ${n === 1 ? 'coin' : 'coins'}`,
    countNone: '—',
    countTest: 'Test network',
    countHonest: 'The fewer people in the ring, the easier it is to guess whose money it is.',
    countEdge: 'Money going in and coming out is seen.',
    countProof: 'The proof is computed by a Helius server in a protected environment.',
    countProofHere: 'The proof is computed on your device.',
    keysWith: (wallet: string) => `Turn on private with ${wallet}`,
    keysNot: 'This wallet can’t go private yet',
    keysLabel: 'Why this wallet',
    keysWhy: 'Your private balance’s keys come from one signature of your wallet. This wallet doesn’t give it yet.',
    keysSoon: 'More wallets are coming. Your money stays where it is.',
  },
  {
    open: 'Відкрито',
    private: 'Приватно',
    hides: 'У переказі сховано монету й суму. Вхід і вихід видно — баланс можна порахувати.',
    hidesMore: 'У переказі сховано монету й суму — із самого входу й виходу баланс уже не скласти. Їх видно.',
    hidesLabel: 'Що ховає приватний режим',
    openHere: 'Тут відкрито',
    openHereLine: 'Цей екран працює відкрито; приватно — скоро.',
    band: 'Інші бачать',
    who: 'Хто',
    to: 'Кому',
    what: 'Що',
    amount: 'Скільки',
    seen: 'видно',
    hidden: 'сховано',
    whoElse: 'Хто що бачить',
    everyone: 'Усі',
    viewers: 'Кому даєш перегляд',
    prover: 'Сервер доказу',
    infoLabel: 'Наскільки це приватно',
    countTitle: 'У кільці зараз',
    countSol: (sol: string) => `${sol} SOL`,
    countPeople: (n: number) => `${n} ${pl(n, 'приватний баланс', 'приватні баланси', 'приватних балансів')}`,
    countCoins: (n: number) => `${n} ${pl(n, 'монета', 'монети', 'монет')}`,
    countNone: '—',
    countTest: 'Тестова мережа',
    countHonest: 'Що менше людей у кільці, то легше вгадати, чиї це гроші.',
    countEdge: 'Вхід у кільце й вихід із нього видно.',
    countProof: 'Доказ рахує сервер Helius у захищеному середовищі.',
    countProofHere: 'Доказ рахується на твоєму пристрої.',
    keysWith: (wallet: string) => `Увімкни приватно з ${wallet}`,
    keysNot: 'Цей гаманець поки не вміє приватно',
    keysLabel: 'Чому цей гаманець',
    keysWhy: 'Ключі приватного балансу — з одного підпису твого гаманця. Цей гаманець його поки не дає.',
    keysSoon: 'Інші гаманці — скоро. Твої гроші лишаються, де були.',
  },
);

/** The private kit's own stand (`/terminal/kit/private`, a stand only): its title and the names of what it shows. */
export const PRIVATE_KIT_STAND = words(
  {
    title: 'Private mode',
    toggle: 'Header switch',
    off: 'Public',
    on: 'Private',
    here: 'On a public screen',
    band: 'Before a signature',
    hide: 'Hide',
    return: 'Return',
    send: 'Send',
    payout: 'Payout',
    invoice: 'Invoice',
    swap: 'Swap',
    routeSwap: 'Swap · by market route',
    publicSend: 'Send · public',
    count: 'Counter',
    countReading: 'Reading',
    countLive: 'Live read',
    countRead: 'Read',
    countDevice: 'Proof on the device',
    countEmpty: 'Not read',
    action: 'Send privately',
    page: 'Money',
    keys: 'Wallet without private keys',
    keysOther: 'Another wallet',
    keysSame: 'The wallet it would name',
  },
  {
    title: 'Приватний режим',
    toggle: 'Перемикач у шапці',
    off: 'Відкрито',
    on: 'Приватно',
    here: 'На відкритому екрані',
    band: 'Перед підписом',
    hide: 'Сховати',
    return: 'Повернути',
    send: 'Переказ',
    payout: 'Виплата',
    invoice: 'Рахунок',
    swap: 'Обмін',
    routeSwap: 'Обмін · маршрутом ринку',
    publicSend: 'Переказ · відкрито',
    count: 'Лічильник',
    countReading: 'Читаємо',
    countLive: 'Живе читання',
    countRead: 'Прочитано',
    countDevice: 'Доказ на пристрої',
    countEmpty: 'Не прочитано',
    action: 'Надіслати приватно',
    page: 'Гроші',
    keys: 'Гаманець без приватних ключів',
    keysOther: 'Інший гаманець',
    keysSame: 'Той, що радимо',
  },
);

/**
 * Ryntra's fee in one phrasing on every screen before a signature: the swap, a coin's ticket
 * and its quick buy, a limit, the agent's and the bots' cards, the portfolio's exit and clean-up. The rate is always the
 * engine's — the quote's own basis points, or its fee policy (`lib/core/fee-policy.ts`, `lib/mandate/fee-rates.ts`) —
 * and «No Ryntra fee» stands only where the quote or the engine's rule says zero: for a big pair the engine weighs a
 * route with its 0.1 % against one without, and the line then says what this quote takes, in the same calm words.
 */
export const FEE = words(
  {
    ryntra: (rate: string) => `Ryntra fee ${rate}`,
    none: 'No Ryntra fee',
    perTrade: (low: string, high: string) => `Ryntra fee ${low}–${high}% a trade`,
  },
  {
    ryntra: (rate: string) => `Комісія Ryntra ${rate}`,
    none: 'Без комісії Ryntra',
    perTrade: (low: string, high: string) => `Комісія Ryntra ${low}–${high}% з угоди`,
  },
);

/**
 * The credit of a data source where its numbers are shown. The provider's terms give the wording — «Data by
 * CoinGecko API» — and it stands word for word: «CoinGecko API» is the provider's own name for what it gave, the same
 * in both languages. The terminal's words otherwise never say «API»; the words guard lets through these credit lines
 * and nothing else (`PROVIDER_CREDITS` in `terminal/shell/words.test.mjs`).
 */
export const SOURCE_CREDIT = words(
  {
    coingecko: 'Data by CoinGecko API',
    coingeckoLabel: 'Data by CoinGecko API — opens coingecko.com',
  },
  {
    coingecko: 'Дані: CoinGecko API',
    coingeckoLabel: 'Дані: CoinGecko API — відкриває coingecko.com',
  },
);
