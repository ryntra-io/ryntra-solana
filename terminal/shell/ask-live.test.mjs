import assert from "node:assert/strict";
import test from "node:test";

import { bookOf } from "../../city/lib/command/parse.ts";
import { rowLabel } from "./ask-label.ts";
import { companyOf, dayUsd, liveIntent, privateSaid, solOfUsd, stockSentence, usdSaid } from "./ask-live.ts";
import { EVERY_GATE, answered, askHref, askRows, modelWanted, pricedRow, saidRow, withShelf } from "./ask-route.ts";

/* The agent's line understands live sentences. Each sentence below — said
   on ryntra.io on 29.11 and answered by the analyst, «Уточни», or the wrong screen — now leads to the screen where the
   person does it with one press, its fields filled from the sentence. No model is asked for any of them, and none goes
   to the analyst as a question. */

const SOL = "So11111111111111111111111111111111111111112";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const NVDA = "NVDAbackpack1111111111111111111111111111111";
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const AAPLX = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const METAX = "Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu";
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const tower = (id, symbol, mcap, name = symbol) => ({ id, symbol, name, icon: null, verified: true, mcap, liquidity: 1e6 });
const share = (id, symbol, name) => ({ id, symbol, name, kind: "stock", verified: true });
// The engine's shelf as ryntra.io answered it on 29.11: two NVIDIA tokens (xStock and Backpack), Tesla, Apple, Meta.
const SHELF = [share(NVDA, "NVDA", "Nvidia - Backpack Securities"), share(NVDAX, "NVDAx", "NVIDIA xStock"), share(TSLAX, "TSLAx", "Tesla xStock"), share(AAPLX, "AAPLx", "Apple xStock"), share(METAX, "METAx", "Meta xStock")];
const BOOK = withShelf(bookOf([tower(SOL, "SOL", 9e10, "Solana"), tower(JUP, "JUP", 9e8), tower(MET, "MET", 5e8)]), SHELF);
const NONE = { subject: null };
const ALL = () => true;
const ONLY = (...ids) => (id) => ids.includes(id);
const rows = (said, on = ALL, context = NONE) => askRows(said, BOOK, context, on, EVERY_GATE);
const first = (said, on = ALL, context = NONE) => rows(said, on, context)[0] ?? null;
const where = (row) => (row ? askHref(row.target, "live") : null);

/*
 * The table: each sentence, the address it opens and what it fills. `coin`, `amount`, `pay` — the coin's ticket; `intent`
 * — the live reading's fields. Thirty-plus sentences, English and Ukrainian.
 */
const TABLE = [
  // 1. Stocks by the company's name and «акції / stock»: the stock's page, its ticket filled.
  { said: "купи акції NVIDIA на 50 доларів", href: `/coin/${NVDAX}`, coin: "NVDAx", amount: "50", pay: "USDC" },
  { said: "купи акцію Apple на 20 доларів", href: `/coin/${AAPLX}`, coin: "AAPLx", amount: "20", pay: "USDC" },
  { said: "купи Tesla на 100 доларів", href: `/coin/${TSLAX}`, coin: "TSLAx", amount: "100", pay: "USDC" },
  { said: "купи Теслу на $100", href: `/coin/${TSLAX}`, coin: "TSLAx", amount: "100", pay: "USDC" },
  { said: "buy Tesla stock for $100", href: `/coin/${TSLAX}`, coin: "TSLAx", amount: "100", pay: "USDC" },
  { said: "buy $50 of Nvidia shares", href: `/coin/${NVDAX}`, coin: "NVDAx" },
  { said: "купи акції Meta на 30 USDC", href: `/coin/${METAX}`, coin: "METAx", amount: "30", pay: "USDC" },
  { said: "купи NVDAx на 50 USDC", href: `/coin/${NVDAX}`, coin: "NVDAx", amount: "50", pay: "USDC" },
  // 2. Stop and exit: the screen where the person presses «Stop» or «Exit everything».
  { said: "зупини агента", href: "/agent?ai=trader", intent: { kind: "stop", who: "agent" } },
  { said: "stop my agent", href: "/agent?ai=trader", intent: { kind: "stop", who: "agent" } },
  { said: "стоп", href: "/agent?ai=trader", intent: { kind: "stop", who: "agent" } },
  { said: "постав ботів на паузу", href: "/bots", intent: { kind: "stop", who: "bots" } },
  { said: "stop all my bots", href: "/bots", intent: { kind: "stop", who: "bots" } },
  { said: "продай усе", href: "/portfolio", intent: { kind: "exit" } },
  { said: "вийди з усього", href: "/portfolio", intent: { kind: "exit" } },
  { said: "sell everything", href: "/portfolio", intent: { kind: "exit" } },
  { said: "exit all positions", href: "/portfolio", intent: { kind: "exit" } },
  // 3. The Grid bot with the coin and the band; Funding bot; a wallet to copy.
  { said: "постав сітку на SOL", href: "/bots/grid", intent: { kind: "grid", coin: SOL, low: null, high: null } },
  { said: "постав сітку на SOL від 120 до 180", href: "/bots/grid", intent: { kind: "grid", coin: SOL, low: "120", high: "180" } },
  { said: "grid bot on JUP between 0.5 and 0.9", href: "/bots/grid", intent: { kind: "grid", coin: JUP, low: "0.5", high: "0.9" } },
  { said: "бот фандинг", href: "/bots/funding", intent: { kind: "funding", symbol: null, usd: null, shadow: false } },
  { said: "фандинг на SOL на $500", href: "/bots/funding?symbol=SOL&amount=500", intent: { kind: "funding", symbol: "SOL", usd: "500", shadow: false } },
  { said: "funding bot BTC $200 in shadow", href: "/bots/funding?symbol=BTC&amount=200&mode=shadow", intent: { kind: "funding", symbol: "BTC", usd: "200", shadow: true } },
  { said: "зупини фандинг", href: "/bots/funding", intent: { kind: "stop", who: "funding" } },
  { said: "закрий фандинг", href: "/bots/funding", intent: { kind: "stop", who: "funding" } },
  { said: `повторюй за ${WALLET}`, href: "/bots/copy", intent: { kind: "copy", wallet: WALLET } },
  { said: `copy wallet ${WALLET}`, href: "/bots/copy", intent: { kind: "copy", wallet: WALLET } },
  // 4. Dollars a day fill the AI trader's budget; the amount and the coin of a pool and of staking stay.
  { said: "торгуй JUP на $20 на день", href: "/agent?ai=trader", kind: "autopilot", dayUsd: "20" },
  { said: "trade MET with 20 dollars a day", href: "/agent?ai=trader", kind: "autopilot", dayUsd: "20" },
  { said: "поклади 100 USDC в пул SOL-USDC", href: "/earn", kind: "pool", usd: "100" },
  { said: "поклади 1 SOL у стейкінг", href: "/earn?tab=staking", intent: { kind: "stake", amount: "1", usd: null } },
  { said: "stake 2.5 SOL", href: "/earn?tab=staking", intent: { kind: "stake", amount: "2.5", usd: null } },
  { said: "застейкай SOL на $50", href: "/earn?tab=staking", intent: { kind: "stake", amount: null, usd: "50" } },
  // 5. New coins: the Scout.
  { said: "знайди нові монети", href: "/agent?ai=scout", intent: { kind: "scout" } },
  { said: "знаходь нові монети й торгуй за мене", href: "/agent?ai=scout", intent: { kind: "scout" } },
  { said: "find new coins for me", href: "/agent?ai=scout", intent: { kind: "scout" } },
  // 7–8. The line's own answers: what the agent does; the simplest way to earn on SOL.
  { said: "привіт, що ти вмієш?", answer: "help" },
  { said: "що ти можеш", answer: "help" },
  { said: "hi, what can you do?", answer: "help" },
  { said: "help", answer: "help" },
  { said: "заробляй на SOL", answer: "earnHow" },
  { said: "earn on SOL", answer: "earnHow" },
  { said: "заробляй на 2 SOL", href: "/earn?tab=staking", intent: { kind: "stake", amount: "2", usd: null } },
];

test("the table: every live sentence leads to its screen with its fields — never the analyst, never the model", () => {
  assert.ok(TABLE.length >= 30, "thirty sentences at least");
  for (const row of TABLE) {
    const got = first(row.said);
    assert.ok(got, `${row.said}: a row`);
    assert.equal(modelWanted(row.said, got), false, `${row.said}: no model asked`);
    // Never a question for the analyst: an `ask` row stands only with a live reading.
    assert.ok(got.command.kind !== "ask" || got.intent, `${row.said}: not the analyst`);
    if (row.answer) {
      assert.equal(got.intent?.kind, row.answer, row.said);
      assert.ok(answered(got), `${row.said}: answered in the line`);
      continue;
    }
    assert.equal(answered(got), false, row.said);
    assert.equal(where(got), row.href, row.said);
    if (row.coin) assert.equal(got.command.coin.symbol, row.coin, row.said);
    if (row.amount) assert.equal(got.command.amount, row.amount, row.said);
    if (row.pay) assert.equal(got.command.pay, row.pay, row.said);
    if (row.kind) assert.equal(got.command.kind, row.kind, row.said);
    if (row.dayUsd) assert.equal(dayUsd(row.said), row.dayUsd, row.said);
    if (row.usd) assert.equal(got.usd, row.usd, row.said);
    if (row.intent) {
      const want = row.intent.kind === "grid" ? { ...row.intent, coin: undefined } : row.intent;
      const have = got.intent?.kind === "grid" ? { ...got.intent, coin: undefined } : got.intent;
      assert.deepEqual(have, want, row.said);
      if (row.intent.kind === "grid") assert.equal(got.intent.coin?.mint, row.intent.coin, row.said);
    }
  }
});

test("what the city's reader already took stays as it was: a stop-loss, a sale of one coin, a coin's own screen", () => {
  assert.equal(first("стоп на JUP")?.command.kind, "order", "a stop-loss, not the agent's stop");
  assert.notEqual(first("постав стоп-лос 10% на всі монети")?.intent?.kind, "stop", "a stop-loss on all coins is no bot's stop");
  assert.notEqual(first("stop loss on all my coins")?.intent?.kind, "stop");
  assert.equal(first("sell all JUP")?.command.kind, "sell", "one coin's sale, not «Exit everything»");
  assert.equal(first("buy JUP for 50")?.command.kind, "buy");
  assert.equal(first("торгуй JUP на 1 SOL на день")?.command.ask.perDaySol, "1");
  // Over a coin's own screen «sell everything» is that coin's: the city's reading, never the exit of the whole wallet.
  const jup = BOOK.coins.find((coin) => coin.mint === JUP);
  assert.notEqual(first("продай усе", ALL, { subject: jup })?.intent?.kind, "exit");
  // A grid with a budget a day is the AI trader's grid strategy.
  assert.equal(first("торгуй JUP сіткою на 1 SOL на день")?.target.path, "/agent?ai=trader");
  // Staking is SOL's: «stake JUP» is not SOL's staking.
  assert.notEqual(first("stake JUP")?.intent?.kind, "stake");
  // «How much did I earn» is a question, not a way to earn.
  assert.notEqual(first("скільки я заробив")?.intent?.kind, "earnHow");
  // An address alone is a coin's page; only with «copy» is it a wallet to copy.
  assert.notEqual(first(WALLET)?.intent?.kind, "copy");
});

/* The independent review of the change: sentences that must stay what they were. */
test("a question is Ryntra's to answer: no live reading takes it for an action", () => {
  for (const said of ["should I sell everything?", "чи варто продати все?", "which coins should I sell?", "how does staking work?", "що таке стейкінг?", "скільки я застейкав?", "what is a grid bot?", "як працює сітка"]) {
    assert.equal(liveIntent(said, BOOK, NONE), null, said);
  }
});

test("one coin's sale stays that coin's: SOL, USDC or a stock named is never «Exit everything»", () => {
  for (const said of ["sell all my SOL", "продай усі SOL", "sell all USDC", "продай усі акції Tesla", "sell all my Nvidia shares"]) {
    assert.notEqual(liveIntent(said, BOOK, NONE)?.kind, "exit", said);
  }
  // What the exit is paid in is not a coin sold.
  assert.equal(liveIntent("sell everything into SOL", BOOK, NONE)?.kind, "exit");
  assert.equal(liveIntent("продай усе в USDC", BOOK, NONE)?.kind, "exit");
  // Closing windows, perpetuals: not the wallet's exit.
  assert.equal(liveIntent("закрий усі вікна", BOOK, NONE), null);
  assert.notEqual(liveIntent("close all positions on SOL perp", BOOK, NONE)?.kind, "exit");
});

test("a stop with a coin or a number is an order's; a stop names its screen", () => {
  assert.notEqual(liveIntent("sell all JUP with a stop at 0.5", BOOK, NONE)?.kind, "stop");
  assert.notEqual(liveIntent("стоп на всі JUP", BOOK, NONE)?.kind, "stop");
  assert.equal(where(first("зупини скаута")), "/agent?ai=scout");
  assert.equal(where(first("stop the grid on SOL")), "/bots/grid");
  assert.equal(where(first("зупини повтор")), "/bots/copy");
});

test("ordinary words are not tickers: a book with ME (Magic Eden) never turns «for me» into a coin", () => {
  const ME = "MEFNBXixkEbait3xn9bkm8WsJzXtVsaJEn4c8Sam21u";
  const book = withShelf(bookOf([tower(SOL, "SOL", 9e10, "Solana"), tower(JUP, "JUP", 9e8), tower(ME, "ME", 4e8)]), SHELF);
  assert.equal(liveIntent("set up a grid bot for me on JUP", book, NONE)?.coin?.symbol, "JUP");
  assert.equal(liveIntent("sell everything for me", book, NONE)?.kind, "exit");
});

test("thousands are refused, never read as one", () => {
  assert.equal(usdSaid("stake $1,000"), null);
  assert.equal(usdSaid("add $1,500 to the SOL-USDC pool"), null);
  assert.equal(usdSaid("1 000 доларів"), null);
  assert.equal(dayUsd("торгуй JUP на $1,000 на день"), null);
  assert.equal(liveIntent("stake 1,000 SOL", BOOK, NONE)?.amount ?? null, null);
  assert.equal(usdSaid("$1000 a day"), "1000");
  assert.equal(usdSaid("20,5 доларів"), "20.5");
});

test("only «privately» turns the private mode on — a private wallet is a wallet", () => {
  assert.equal(privateSaid("send 5 USDC to my private wallet"), false);
  assert.equal(privateSaid("надішли 5 USDC на мій приватний гаманець"), false);
  assert.equal(privateSaid("send 5 USDC privately"), true);
  assert.equal(privateSaid("надішли 5 USDC приватно"), true);
});

test("the shelf's own name opens Earn, as before: only a way to earn asked for is the line's answer", () => {
  for (const said of ["earn", "заробіток", "відкрий заробіток", "покажи мій заробіток", "my earn positions"]) {
    assert.notEqual(liveIntent(said, BOOK, NONE)?.kind, "earnHow", said);
  }
  assert.equal(first("earn")?.target.shelf, "earn");
  // Staking takes SOL: dollars as a coin are not SOL's staking; «solana» is SOL.
  assert.notEqual(liveIntent("stake 50 USDC", BOOK, NONE)?.kind, "stake");
  assert.equal(liveIntent("stake 1 solana", BOOK, NONE)?.amount, "1");
});

test("a token's address with «copy» is the token's, not a wallet to copy; a grid's band is never a term", () => {
  assert.notEqual(liveIntent(`copy trade ${JUP}`, BOOK, NONE)?.kind, "copy");
  const grid = liveIntent("grid on SOL for 7-14 days", BOOK, NONE);
  assert.equal(grid?.low, null);
  assert.equal(grid?.high, null);
  // A long company name's first word is a company only beside «акції / stock».
  const depot = withShelf(BOOK, [share("HDxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "HDx", "Home Depot xStock")]);
  assert.equal(stockSentence("go home", depot), "go home");
  assert.equal(stockSentence("buy Home Depot stock for $10", depot), "buy HDx for $10");
});

test("a shelf that is off takes nothing: the live row stands only where its screen does", () => {
  assert.equal(first("зупини агента", ONLY("market", "swap"))?.intent?.kind, undefined);
  assert.equal(first("продай усе", ONLY("market", "agents"))?.intent?.kind, undefined);
  // New coins without the Agents shelf: the market's new coins on Launch.
  assert.equal(where(first("знайди нові монети", ONLY("launch", "market"))), "/launch?tab=fresh");
  // «What can you do» answers wherever the line stands.
  assert.equal(first("що ти вмієш", ONLY("market"))?.intent?.kind, "help");
});

test("stocks by name: only a stock the shelf holds, the xStock first; a coin named like a company is never one", () => {
  assert.equal(companyOf("NVIDIA xStock"), "nvidia");
  assert.equal(companyOf("Nvidia - Backpack Securities"), "nvidia");
  assert.equal(companyOf("Take-Two Interactive Software - Backpack Securities"), "take-two interactive software");
  assert.equal(companyOf("Tesla"), null, "a coin's name without the stock's form is no company");
  assert.equal(stockSentence("купи акції NVIDIA на 50 доларів", BOOK), "купи NVDAx на 50 доларів");
  assert.equal(stockSentence("buy shares of Apple for $20", BOOK), "buy AAPLx for $20");
  // A meme named «Tesla» in the market's top is not the stock: no xStock form in its name.
  const meme = bookOf([tower("TeSLAmeme111111111111111111111111111111111", "TSLA", 1e6, "Tesla")]);
  assert.equal(stockSentence("купи Tesla на 100 доларів", meme), "купи Tesla на 100 доларів");
  // A company the shelf does not hold stays a word: the line asks which coin, as before.
  assert.equal(stockSentence("купи акції Netflix на 50 доларів", BOOK), "купи акції Netflix на 50 доларів");
  // «Meta» is also a plain word («мета» — a goal): taken only beside «акції / stock».
  assert.equal(stockSentence("my meta is to buy SOL", BOOK), "my meta is to buy SOL");
  assert.equal(stockSentence("buy Meta stock for $30", BOOK), "buy METAx for $30");
});

test("a transfer said «privately» opens «Money» in the private mode — where the build has it", () => {
  const plain = first("надішли 5 USDC приватно");
  assert.equal(plain.command.kind, "money");
  const open = saidRow(plain, "надішли 5 USDC приватно", ALL, true);
  assert.equal(where(open), "/money?tab=send");
  assert.deepEqual(open.intent, { kind: "private" });
  assert.equal(open.command.send.amount, "5");
  assert.equal(open.command.send.asset.symbol, "USDC");
  assert.equal(where(saidRow(plain, "send 5 USDC privately", ALL, true)), "/money?tab=send");
  // Without the private mode in the build, or without «privately», the transfer is the plain one.
  assert.equal(saidRow(plain, "надішли 5 USDC приватно", ALL, false).intent, undefined);
  assert.equal(saidRow(plain, "надішли 5 USDC", ALL, true).intent, undefined);
  assert.equal(rowLabel(open, "uk"), "Надіслати · приватно");
  assert.equal(rowLabel(open, "en"), "Send · privately");
});

test("dollars where the ticket takes SOL become SOL at the price now — and the row says so", () => {
  const pool = first("поклади 100 USDC в пул SOL-USDC");
  assert.equal(pool.command.amount, null);
  const priced = pricedRow(pool, (mint) => (mint === SOL ? 250 : null), SOL);
  assert.equal(priced.command.amount, "0.4");
  // No price known: nothing guessed, the person writes it.
  assert.equal(pricedRow(pool, () => null, SOL).command.amount, null);
  assert.equal(rowLabel(pool, "uk"), "Покласти $100 у SOL-USDC · у SOL за ціною зараз");
  assert.equal(rowLabel(pool, "en"), "Add $100 to SOL-USDC · in SOL at today's price");
  const stake = first("застейкай SOL на $50");
  assert.equal(pricedRow(stake, () => 200, SOL).intent.amount, "0.25");
  assert.equal(solOfUsd("10", 3), "3.3333");
  assert.equal(usdSaid("$20 a day"), "20");
  assert.equal(usdSaid("20 доларів на день"), "20");
  assert.equal(dayUsd("торгуй JUP на $20"), null, "dollars without a day are not a day's budget");
});

test("every live row says what it does, in both languages, with no technical word", () => {
  const said = ["зупини агента", "stop all my bots", "продай усе", "постав сітку на SOL від 120 до 180", `повторюй за ${WALLET}`, "знайди нові монети", "поклади 1 SOL у стейкінг", "заробляй на SOL", "що ти вмієш"];
  const uk = said.map((one) => rowLabel(first(one), "uk"));
  const en = said.map((one) => rowLabel(first(one), "en"));
  assert.deepEqual(uk, ["Зупинити агента", "Зупинити ботів", "Вийти з усього", "Сітка на SOL · 120–180", "Повторювати за 7xKX…gAsU", "Скаут · знаходить нові монети", "Застейкати 1 SOL", "Заробіток на SOL · найпростіше", "Що вміє агент"]);
  assert.deepEqual(en, ["Stop the agent", "Stop my bots", "Exit everything", "Grid bot on SOL · 120–180", "Copy wallet 7xKX…gAsU", "Scout · finds new coins", "Stake 1 SOL", "Earn on SOL · the simplest way", "What your agent does"]);
  for (const label of [...uk, ...en]) assert.doesNotMatch(label, /review|ryntra не виконує|перегляд|api|engine/iu);
});

test("someone else's text is never a command: a coin's name only chooses a coin, it never stops or sells", () => {
  // A coin named «stop everything» in the book: its name is not read as the person's words.
  const book = bookOf([tower("St0p1111111111111111111111111111111111111111", "STOP", 1e6, "stop everything sell all")]);
  assert.equal(liveIntent("купи STOP на 10 USDC", book, NONE), null);
});

test("the second review: one's own staking is a look, a stop needs whom, a command is not a question", () => {
  assert.notEqual(liveIntent("покажи мій стейкінг", BOOK, NONE)?.kind, "stake");
  assert.notEqual(liveIntent("show my staking", BOOK, NONE)?.kind, "stake");
  assert.equal(liveIntent("вимкни все сповіщення", BOOK, NONE), null);
  assert.equal(liveIntent("зупини все", BOOK, NONE)?.kind, "stop");
  assert.equal(liveIntent("do a grid on SOL", BOOK, NONE)?.kind, "grid");
  assert.equal(liveIntent("stop copying wallets", BOOK, NONE)?.who, "copy");
  assert.equal(liveIntent("earn on my SOL", BOOK, NONE)?.kind, "earnHow");
  assert.equal(liveIntent("заробляй на моїх SOL", BOOK, NONE)?.kind, "earnHow");
  assert.equal(liveIntent("make money with my SOL", BOOK, NONE)?.kind, "earnHow");
});

/* «Everything except X»: X is what the person keeps. Before the fix the city's reader took X for the coin — «sell
   everything except SOL» filled «Sell SOL · 100 %», «продай усе крім JUP» filled «Sell JUP». */
const sells = (list, mint) => list.some((row) => (row.command.kind === "sell" || row.command.kind === "buy") && row.command.coin?.mint === mint);
const JUP_SCREEN = () => ({ subject: BOOK.coins.find((coin) => coin.mint === JUP) });

test("everything except X is «Exit everything» — X is kept, never the coin sold", () => {
  for (const [said, kept] of [
    ["sell everything except SOL", SOL],
    ["продай усе крім JUP", JUP],
    ["продай усе, крім JUP", JUP],
    ["sell everything but SOL", SOL],
    ["sell all except JUP", JUP],
    ["вийди з усього, крім SOL", SOL],
    ["продай усе окрім SOL і JUP", SOL],
    ["продай усе, але залиш SOL", SOL],
    ["sell everything except Tesla", TSLAX],
    ["продай усе, крім акцій Tesla", TSLAX],
  ]) {
    assert.equal(liveIntent(said, BOOK, NONE)?.kind, "exit", said);
    const list = rows(said);
    assert.equal(where(list[0]), "/portfolio", said);
    assert.equal(rowLabel(list[0], "uk"), "Вийти з усього", said);
    assert.equal(sells(list, kept), false, `${said}: no row sells what is kept`);
    // Over another coin's screen the coin kept still says the wallet.
    assert.equal(liveIntent(said, BOOK, JUP_SCREEN())?.kind, "exit", `${said} on a coin's screen`);
    assert.equal(sells(rows(said, ALL, JUP_SCREEN()), kept), false, `${said} on a coin's screen`);
  }
  // Stocks kept, no company named: the exit, no stock sold.
  assert.equal(liveIntent("продай усе, крім акцій", BOOK, NONE)?.kind, "exit");
  assert.equal(where(first("продай усе, крім акцій")), "/portfolio");
  assert.equal(liveIntent("продай усе, крім акцій", BOOK, JUP_SCREEN())?.kind, "exit");
});

test("everything except X with the Portfolio off: Ryntra is asked — never the city's sale of X", () => {
  for (const [said, kept] of [["sell everything except SOL", SOL], ["продай усе крім JUP", JUP]]) {
    const list = rows(said, ONLY("market", "swap", "agents", "earn"));
    assert.equal(sells(list, kept), false, said);
    assert.equal(list[0]?.command.kind, "ask", said);
    assert.equal(list[0]?.command.question, said, `${said}: in the person's own words`);
  }
  // An amount kept over a coin's screen is that coin's own sale with a remainder: not read as a sale of the whole.
  const remainder = rows("продай усе, крім 100", ALL, JUP_SCREEN());
  assert.equal(remainder.some((row) => row.command.kind === "sell"), false);
  assert.equal(rows("sell all my JUP except 100").some((row) => row.command.kind === "sell"), false);
});

test("what is kept is never what is stopped or staked; a sentence without «except» reads as before", () => {
  assert.deepEqual(liveIntent("зупини все, крім сітки", BOOK, NONE), { kind: "stop", who: "bots" });
  assert.deepEqual(liveIntent("stop everything except the grid", BOOK, NONE), { kind: "stop", who: "bots" });
  assert.deepEqual(liveIntent("stake everything except 1 SOL", BOOK, NONE), { kind: "stake", amount: null, usd: null });
  // One coin's sale stays that coin's.
  const all = first("sell all JUP");
  assert.equal(all.command.kind, "sell");
  assert.equal(all.command.coin.mint, JUP);
  assert.equal(first("продай усі JUP")?.command.coin?.mint, JUP);
  // «Keep» before «everything» is no exception: «keep buying SOL» is a buy of SOL.
  assert.equal(first("keep buying SOL every day")?.command.kind, "buy");
  // A question stays Ryntra's.
  assert.equal(liveIntent("sell everything except SOL?", BOOK, NONE), null);
  assert.equal(first("sell everything except SOL?")?.command.kind, "ask");
});

test("a question beside a stock's row is asked in the person's own words", () => {
  const ask = rows("купи Tesla на 100 доларів").find((row) => row.command.kind === "ask");
  if (ask) assert.equal(ask.command.question, "купи Tesla на 100 доларів");
});

test("funding bot intents skip questions, bare carry, and respect the funding door", () => {
  assert.equal(liveIntent("розкажи про фандинг", BOOK, NONE), null);
  assert.equal(liveIntent("tell me about funding", BOOK, NONE), null);
  assert.equal(liveIntent("carry my bags", BOOK, NONE), null);
  assert.deepEqual(liveIntent("funding carry SOL $100", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: "100", shadow: false });
  assert.deepEqual(liveIntent("close funding", BOOK, NONE), { kind: "stop", who: "funding" });
  // Ordinary English words like "coin" or "meta" must NOT false-positive as tokenized stock tickers unless uppercase or prefixed with `$`.
  assert.deepEqual(liveIntent("funding bot for any coin", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding meta", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot COIN $200", BOOK, NONE), { kind: "funding", symbol: "COIN", usd: "200", shadow: false });
  // Positive bareUsd prompts (including Ukrainian words starting with "х" like "хочу").
  assert.deepEqual(liveIntent("funding bot for 500", BOOK, NONE), { kind: "funding", symbol: null, usd: "500", shadow: false });
  assert.deepEqual(liveIntent("фандинг на 250.5", BOOK, NONE), { kind: "funding", symbol: null, usd: "250.5", shadow: false });
  assert.deepEqual(liveIntent("фандинг на 250,5", BOOK, NONE), { kind: "funding", symbol: null, usd: "250.5", shadow: false });
  assert.deepEqual(liveIntent("фандинг на 500 хочу в тіні", BOOK, NONE), { kind: "funding", symbol: null, usd: "500", shadow: true });
  // Non-USD amounts (all recognized perp/stock token counts, fiat currencies, leverage, days) and words ending in "-на" ("ціна 150") must NOT be misread as USD notional.
  assert.deepEqual(liveIntent("funding bot with 1 SOL", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 1.5 SOL", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 1,000 SOL", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 10 NVDA", BOOK, NONE), { kind: "funding", symbol: "NVDA", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 10 NVDAx", BOOK, NONE), { kind: "funding", symbol: "NVDAX", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 10 Tesla", BOOK, NONE), { kind: "funding", symbol: "TSLAX", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 10 $SOL", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 10 cbBTC", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 2 WETH", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 100 DOGE", BOOK, NONE), { kind: "funding", symbol: "DOGE", usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot with 20 HYPE", BOOK, NONE), { kind: "funding", symbol: "HYPE", usd: null, shadow: false });
  assert.deepEqual(liveIntent("фандинг на 500 грн", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("фандинг на 2,5 грн", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 200 EUR", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 500.25 EUR", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 1.5x", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("funding bot for 14.5 days", BOOK, NONE), { kind: "funding", symbol: null, usd: null, shadow: false });
  assert.deepEqual(liveIntent("фандинг SOL ціна 150", BOOK, NONE), { kind: "funding", symbol: "SOL", usd: null, shadow: false });
  const closedRows = askRows("бот фандинг", BOOK, NONE, ALL, EVERY_GATE, false);
  assert.equal(closedRows.some((row) => row.target.path === "/bots/funding"), false);
  const closedStop = askRows("зупини фандинг", BOOK, NONE, ALL, EVERY_GATE, false);
  assert.equal(closedStop.some((row) => row.target.path === "/bots/funding"), false);
});
