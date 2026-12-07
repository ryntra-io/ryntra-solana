import { words } from '../../city/lib/i18n/dict.ts';

/**
 * Bilingual dictionary for the Weekly Leagues screen (`terminal/leagues/**`).
 * English and Ukrainian share identical keys and function arities.
 */
export const LEAGUES = words(
  {
    title: 'Leagues',
    leagueTabs: 'League selection',
    divisionTabs: 'Division filter',
    seasonSelect: 'Season week',
    standingRegion: 'Your league standing and weekly pool',

    /* Three leagues */
    traders: 'Traders',
    predictors: 'Predictors',
    agents: 'Agents',

    /* Divisions */
    allDivisions: 'All',
    master: 'Master',
    gold: 'Gold',
    silver: 'Silver',
    bronze: 'Bronze',

    /* Season status & formatting */
    closedBadge: 'Closed',
    weekLabel: (n: string, span: string) => `W${n} · ${span}`,
    endsIn: (left: string) => `${left} left`,
    countdownDays: (d: string, h: string) => `${d}d ${h}h`,
    countdownHours: (h: string, m: string) => `${h}h ${m}m`,
    countdownMins: (m: string) => `${m}m`,
    seasonTile: 'Season',
    participantsTile: 'Qualified',
    poolTile: 'League pool',
    ladderTile: 'Weekly ladder',
    ladderRule: '↑20% · ↓20%',
    ofTotal: (q: string, total: string) => `${q} / ${total}`,

    /* Leaderboard table */
    standingsTitle: 'Standings',
    searchPlaceholder: 'Filter by wallet',
    colRank: '#',
    colWallet: 'Wallet',
    colDivision: 'Division',
    colScore: 'Score',
    colReturn: 'Return',
    colDrawdown: 'Drawdown',
    colDiscipline: 'Stop ≤1m',
    colHits: 'Accuracy',
    colMarkets: 'Markets',
    colPayout: 'Est. payout',
    colFinalPayout: 'Payout',
    youBadge: 'You',
    qualifyingBadge: 'Qualifying',
    moveUp: 'Promotion zone',
    moveDown: 'Relegation zone',
    moveStay: 'Holds division',
    tradesShort: (n: string, d: string) => `${n} trades · ${d}d`,
    marketsShort: (hits: string, total: string) => `${hits}/${total} calls`,

    /* Right side — Your standing (Panel tone="hi") */
    yourStanding: 'Your standing',
    howItWorks: 'How scoring and payouts work',
    connectLine: 'Sign one message to enter. Only trades after joining count.',
    connectAction: 'Connect wallet',
    joinLine: 'You start in Bronze. One message signature, no transaction.',
    joinAction: 'Join league',
    joiningAction: 'Joining…',
    loadingStanding: 'Checking your standing…',
    loadingAction: 'Loading…',
    joinedDivision: (div: string) => `Entered in ${div}`,
    closedHint: 'This weekly season is closed. Final payouts are prepared from public data.',
    currentWeekAction: 'Current week',
    actTraders: 'Trade perps',
    actPredictors: 'Open predictions',
    actAgents: 'Run an agent',
    tileRank: 'Rank',
    tilePayout: 'Est. payout',
    tileFinalPayout: 'Payout',
    tileThreshold: 'Threshold',
    tileDiscipline: 'Discipline',
    tileAccuracy: 'Hits',
    thresholdTraders: '3 · 3d',
    thresholdPredictors: '5',
    thresholdAgents: '3 · 3d',
    unitMarkets: 'mkts',
    progressTrades: (t: string, tr: string, d: string, dr: string) => `${t}/${tr} trades · ${d}/${dr} days`,
    progressMarkets: (m: string, mr: string) => `${m}/${mr} resolved markets`,
    qualifiedReady: 'Qualified for weekly standings',
    notJoinedClosed: 'Your wallet did not join this week.',
    joinFailed: 'Could not complete enrollment right now. Try again.',
    joinDeclined: 'Signature was cancelled.',

    /* Right side — Weekly pool & divisions */
    poolTitle: 'Weekly pool',
    poolInfoLabel: 'How the weekly pool is funded',
    poolInfoText:
      'Funded from the Ryntra fee fund. Larger share goes to top divisions (Master 50%, Gold 30%, Silver 15%, Bronze 5%). Within each division, payouts split proportionally to positive score with a 25% cap per wallet. Unclaimed share stays in the fund.',
    fundUnfunded: 'Fund pool is waiting for top-up',
    fundUnread: 'Fund balance is refreshing…',
    fundWalletShare: (bps: string) => `Cap per wallet: ${bps}% of division`,
    divShare: (pct: string) => `${pct}% of pool`,
    divMembers: (n: string) => `${n} wallets`,

    /* Scoring info popovers */
    rulesTitle: 'Scoring rules',
    rulesTraders:
      'Score = (net return on collateral ÷ max(drawdown, 2% × leverage)) × discipline (0.8×–1.2× for stop placed within 1 minute of entry). Volume and leverage add zero points. Requires at least 3 closed trades across 3 UTC days after joining.',
    rulesPredictors:
      'Score per public USDC market judged by Ryntra: +(1 − q) on hit, −q on miss, where q is launch crowd odds of your net side. Stake size adds zero points. Self-judged events and voided markets never count. Requires at least 5 resolved markets per week.',
    rulesAgents:
      'Score = (net return on signed agent budget ÷ max(drawdown, 2% × leverage)) × stop discipline (0.8×–1.2×). Volume and leverage add zero points. Requires at least 3 closed agent trades across 3 UTC days after joining.',

    /* Empty, loading, error states */
    emptyLeague: 'No wallets have joined this week yet. Join first to start in Bronze.',
    emptyClosed: 'No participants were recorded for this week.',
    emptyFilter: 'No wallets match this filter.',
    showAll: 'Show all',
    loadFailed: 'Could not read league standings right now.',
    tryAgain: 'Try again',
    partialNote: 'Funding history is still catching up for some rows.',
  },
  {
    title: 'Ліги',
    leagueTabs: 'Вибір ліги',
    divisionTabs: 'Фільтр дивізіону',
    seasonSelect: 'Тиждень сезону',
    standingRegion: 'Твоє місце в лізі та тижневий пул',

    /* Three leagues */
    traders: 'Трейдери',
    predictors: 'Прогнозисти',
    agents: 'Агенти',

    /* Divisions */
    allDivisions: 'Усі',
    master: 'Майстер',
    gold: 'Золото',
    silver: 'Срібло',
    bronze: 'Бронза',

    /* Season status & formatting */
    closedBadge: 'Завершено',
    weekLabel: (n: string, span: string) => `Т${n} · ${span}`,
    endsIn: (left: string) => `ще ${left}`,
    countdownDays: (d: string, h: string) => `${d} д ${h} г`,
    countdownHours: (h: string, m: string) => `${h} г ${m} хв`,
    countdownMins: (m: string) => `${m} хв`,
    seasonTile: 'Сезон',
    participantsTile: 'У відборі',
    poolTile: 'Пул ліги',
    ladderTile: 'Рух за тиждень',
    ladderRule: '↑20% · ↓20%',
    ofTotal: (q: string, total: string) => `${q} / ${total}`,

    /* Leaderboard table */
    standingsTitle: 'Таблиця ліги',
    searchPlaceholder: 'Пошук за гаманцем',
    colRank: '#',
    colWallet: 'Гаманець',
    colDivision: 'Дивізіон',
    colScore: 'Бал',
    colReturn: 'Результат',
    colDrawdown: 'Просадка',
    colDiscipline: 'Стоп ≤1 хв',
    colHits: 'Точність',
    colMarkets: 'Ринків',
    colPayout: 'Виплата',
    colFinalPayout: 'Виплата',
    youBadge: 'Ти',
    qualifyingBadge: 'Відбір',
    moveUp: 'Зона підйому',
    moveDown: 'Зона спуску',
    moveStay: 'Тримає дивізіон',
    tradesShort: (n: string, d: string) => `${n} угод · ${d} дн`,
    marketsShort: (hits: string, total: string) => `${hits}/${total} влучань`,

    /* Right side — Your standing (Panel tone="hi") */
    yourStanding: 'Моє місце',
    howItWorks: 'Як рахуються бали й виплати',
    connectLine: 'Один підпис повідомленням для вступу. Рахуються лише угоди після вступу.',
    connectAction: 'Підключити гаманець',
    joinLine: 'Старт у Бронзі. Один підпис повідомленням, без транзакції.',
    joinAction: 'Вступити в лігу',
    joiningAction: 'Вступаємо…',
    loadingStanding: 'Перевіряємо твоє місце…',
    loadingAction: 'Завантаження…',
    joinedDivision: (div: string) => `У дивізіоні ${div}`,
    closedHint: 'Тиждень завершено. Фінальний список виплат формується з публічних даних.',
    currentWeekAction: 'Поточний тиждень',
    actTraders: 'Торгувати перпи',
    actPredictors: 'До прогнозів',
    actAgents: 'Запустити агента',
    tileRank: 'Місце',
    tilePayout: 'Виплата',
    tileFinalPayout: 'Виплата',
    tileThreshold: 'Поріг',
    tileDiscipline: 'Дисципліна',
    tileAccuracy: 'Влучань',
    thresholdTraders: '3 · 3 д',
    thresholdPredictors: '5',
    thresholdAgents: '3 · 3 д',
    unitMarkets: 'ринків',
    progressTrades: (t: string, tr: string, d: string, dr: string) => `${t}/${tr} угод · ${d}/${dr} днів`,
    progressMarkets: (m: string, mr: string) => `${m}/${mr} ринків`,
    qualifiedReady: 'Умови тижня виконано',
    notJoinedClosed: 'Цей гаманець не вступав у лігу цього тижня.',
    joinFailed: 'Не вдалося записати вступ. Спробуй ще раз.',
    joinDeclined: 'Підпис скасовано.',

    /* Right side — Weekly pool & divisions */
    poolTitle: 'Пул тижня',
    poolInfoLabel: 'Звідки береться пул тижня',
    poolInfoText:
      'Пул формується з фонду комісій Ryntra. Більша частка йде верхнім дивізіонам (Майстер 50%, Золото 30%, Срібло 15%, Бронза 5%). Усередині дивізіону пул ділиться пропорційно позитивним балам зі стелею 25% на гаманець. Нерозподілена частка лишається у фонді.',
    fundUnfunded: 'Пул очікує поповнення фонду',
    fundUnread: 'Баланс фонду оновлюється…',
    fundWalletShare: (bps: string) => `Стеля на гаманець: ${bps}% дивізіону`,
    divShare: (pct: string) => `${pct}% пулу`,
    divMembers: (n: string) => `гаманців: ${n}`,

    /* Scoring info popovers */
    rulesTitle: 'Правила балів',
    rulesTraders:
      'Бал = (чистий результат на заставу ÷ max(просадка, 2% × плече)) × дисципліна (0,8×–1,2× за стоп у першу хвилину після входу). Обсяг і плече балів не дають. Поріг тижня: щонайменше 3 закриті угоди за 3 різні дні UTC після вступу.',
    rulesPredictors:
      'За кожен публічний ринок у USDC із суддею Ryntra за ціною: +(1 − q), якщо влучив, і −q, якщо ні, де q — шанс натовпу твоєї сторони на запуску. Розмір ставки балів не додає. Власні події й скасовані ринки не рахуються. Поріг: 5 ринків за тиждень.',
    rulesAgents:
      'Бал = (чистий результат на бюджет агента ÷ max(просадка, 2% × плече)) × дисципліна стопа (0,8×–1,2×). Обсяг і плече балів не дають. Поріг тижня: щонайменше 3 закриті угоди агента за 3 дні UTC після вступу.',

    /* Empty, loading, error states */
    emptyLeague: 'Цього тижня ще ніхто не вступив. Вступай першим — старт із Бронзи.',
    emptyClosed: 'За цей тиждень учасників не зафіксовано.',
    emptyFilter: 'За цим фільтром гаманців немає.',
    showAll: 'Показати всіх',
    loadFailed: 'Не вдалося прочитати таблицю ліги.',
    tryAgain: 'Ще раз',
    partialNote: 'Для частини рядків історія фандингу ще дочитується.',
  },
);
