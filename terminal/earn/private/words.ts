import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The words of «Earn» from the private balance, in English and Ukrainian with the same keys. «Private», never
 * more: the pool and the position are public on Meteora, the way out of the private balance and the way back in are
 * seen — the band says it, the line under it says it once, the steps are behind «i».
 *
 * The line under the band follows the person's own state (`lib/privacy/seen-state.ts`): `addSeen` and
 * `backSeen` promise nothing hidden — a balance that only went in and came out is counted by anyone; `addSeenRest` and
 * `backSeenRest` add «the rest isn't seen» only once a private transfer has blurred it.
 */
export const PRIVATE_EARN = words(
  {
    // Add
    addSeen: 'The pool, your position and the amount going out are seen, as always.',
    addSeenRest: 'The pool and your position are seen. The rest no longer adds up from money in and out.',
    addLabel: 'How it goes',
    addHow1: 'The amount leaves your private balance for your own wallet and goes straight into the pool.',
    addHow2: 'Seen: the amount on its way out and your position, as in the open mode. What else your private balance holds is hidden only after private transfers.',
    addHow3: 'Your wallet pays the network fee. If it lacks SOL for the pool’s costs, that comes out of your private balance too.',
    balance: (amount: string) => `Private ${amount} SOL`,
    fromPrivate: (amount: string) => `From your private balance: ${amount} SOL`,
    short: (amount: string) => `This needs ${amount} SOL from your private balance — it holds less.`,
    fees: 'Your wallet needs a little SOL for the network fee.',
    elsewhere: 'This pool runs on another network than your private balance.',
    offLine: 'Turn on your private balance to add from it.',
    opening: 'Opening your private balance…',
    adding: 'Adding to the pool…',
    addDone: 'Added from your private balance.',
    addSigns: 'Your wallet asks for a signature for each step: the way out, the pool.',
    // Fees and leave
    backSeen: 'The pool, your position and the amount going in are seen, as always.',
    backSeenRest: 'The pool and your position are seen. What is left no longer adds up from money in and out.',
    backLabel: 'Where it goes',
    backHow1: 'What the pool pays comes to your wallet and goes straight into your private balance — SOL and every coin it takes.',
    backHow2: 'Seen: the pool paying you and the amount going in. A coin your private balance doesn’t take stays in your wallet.',
    backOffLine: 'Turn on your private balance to keep what the pool pays there.',
    backSigns: 'Your wallet asks for a signature for the pool, and one for each coin going in.',
    hiding: 'Keeping it private…',
    backDone: (list: string) => `In your private balance: ${list}.`,
    nothingNew: 'Nothing new reached your wallet — nothing to keep private.',
    notYet: 'Nothing new shows in your wallet yet. Once it does — back to your private balance in one tap.',
    staysWrapped: (amount: string) => `${amount} SOL came wrapped and stays in your wallet — your private balance holds SOL as SOL.`,
    stays: (amount: string, coin: string) => `${amount} ${coin} stays in your wallet — your private balance doesn’t take this coin yet.`,
    // Breaks
    onWallet: (list: string) => `${list} is in your wallet.`,
    hideAgain: 'Back to private balance',
    hiddenAgain: 'Back in your private balance.',
    nothing: 'Nothing moved — your private balance is as it was.',
    unsure: 'The network hasn’t shown that step yet. Nothing more goes out — check your private balance before trying again.',
    unread: 'Your wallet could not be read just now. What the pool paid stays in your wallet until it can.',
    moved: 'Something else is in front now — nothing was signed.',
    readFirst: 'Your wallet could not be read — nothing was signed. Try again.',
  },
  {
    addSeen: 'Пул, позицію й суму на виході видно, як завжди.',
    addSeenRest: 'Пул і позицію видно. Решту із самого входу й виходу вже не скласти.',
    addLabel: 'Як це йде',
    addHow1: 'Сума виходить із приватного балансу на твій гаманець і одразу йде в пул.',
    addHow2: 'Видно: суму на виході й твою позицію, як у відкритому режимі. Що ще є в приватному балансі, сховано лише після приватних переказів.',
    addHow3: 'Комісію мережі платить гаманець. Якщо на ньому замало SOL на витрати пулу, бракує — теж виходить із приватного балансу.',
    balance: (amount: string) => `Приватно ${amount} SOL`,
    fromPrivate: (amount: string) => `З приватного балансу: ${amount} SOL`,
    short: (amount: string) => `Потрібно ${amount} SOL з приватного балансу — там менше.`,
    fees: 'На гаманці потрібно трохи SOL на комісію мережі.',
    elsewhere: 'Цей пул — в іншій мережі, ніж приватний баланс.',
    offLine: 'Щоб додавати з приватного балансу, увімкни його.',
    opening: 'Відкриваємо приватний баланс…',
    adding: 'Додаємо в пул…',
    addDone: 'Додано з приватного балансу.',
    addSigns: 'Гаманець просить підпис на кожен крок: вихід і пул.',
    backSeen: 'Пул, позицію й суму на вході видно, як завжди.',
    backSeenRest: 'Пул і позицію видно. Що лишилось, із самого входу й виходу вже не скласти.',
    backLabel: 'Куди це йде',
    backHow1: 'Що платить пул, приходить на твій гаманець і одразу йде в приватний баланс — SOL і кожна монета, яку він бере.',
    backHow2: 'Видно: виплату пулу й суму, що йде всередину. Монета, якої приватний баланс не бере, лишається на гаманці.',
    backOffLine: 'Щоб тримати виплати пулу приватно, увімкни приватний баланс.',
    backSigns: 'Гаманець просить підпис на пул і по одному на кожну монету, що йде всередину.',
    hiding: 'Ховаємо приватно…',
    backDone: (list: string) => `У приватному балансі: ${list}.`,
    nothingNew: 'На гаманець нічого нового не прийшло — ховати нічого.',
    notYet: 'На гаманці поки нічого нового. Щойно з’явиться — назад у приватний баланс одним дотиком.',
    staysWrapped: (amount: string) => `${amount} SOL прийшло загорнутим і лишається на гаманці — приватний баланс тримає SOL лише як SOL.`,
    stays: (amount: string, coin: string) => `${amount} ${coin} лишається на гаманці — цієї монети приватний баланс поки не бере.`,
    onWallet: (list: string) => `${list} — на твоєму гаманці.`,
    hideAgain: 'Назад у приватний баланс',
    hiddenAgain: 'Знову в приватному балансі.',
    nothing: 'Нічого не рушило — приватний баланс як був.',
    unsure: 'Мережа ще не показала цей крок. Більше нічого не виходить — перевір приватний баланс перед новою спробою.',
    unread: 'Гаманець зараз не прочитався. Що заплатив пул, лишається на гаманці, доки не прочитається.',
    moved: 'Попереду тепер інше — нічого не підписано.',
    readFirst: 'Гаманець не прочитався — нічого не підписано. Спробуй ще раз.',
  },
);

/** The stand's own headings (`/terminal/kit/private-earn`): for the eyes on a stand only, people never see them. */
export const PRIVATE_EARN_STAND = words(
  {
    title: 'Earn privately',
    add: 'Add to pool — from the private balance',
    short: 'Not enough in the private balance',
    addBreak: 'The pool did not take it — the SOL is in the wallet',
    back: 'Take fees — back to the private balance',
    backDone: 'Done — a coin the private balance does not take',
    backBreak: 'A coin did not go back',
  },
  {
    title: 'Заробіток приватно',
    add: 'Додати в пул — з приватного балансу',
    short: 'У приватному балансі замало',
    addBreak: 'Пул не взяв — SOL на гаманці',
    back: 'Забрати комісії — назад у приватний баланс',
    backDone: 'Готово — монета, якої приватний баланс не бере',
    backBreak: 'Монета не повернулась',
  },
);
