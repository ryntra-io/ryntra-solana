# Ryntra, screen by screen

Every screen of the terminal at [ryntra.io](https://ryntra.io): what it does in plain words, what is live today and
what is coming, and — under each — the code that does it. Every picture is a frame of the live site with no wallet
connected.

**Screens:** [Your agent](#your-agent) · [Market](#market) · [Spot](#spot) · [Swap and Bridge](#swap-and-bridge) ·
[Futures](#futures) · [Earn](#earn) · [Bots](#bots) · [Launch](#launch) · [Portfolio](#portfolio) ·
[Money and Rewards](#money-and-rewards) · [Private](#private) · [On your phone](#on-your-phone) ·
[Under the hood](#under-the-hood) · [Honest notes](#honest-notes)

## Your agent

![Above, the sentence “Trade JUP with 1 SOL a day” in the agent's line; below, the AI trader's plan it filled, ready for one signature](public/showcase/screen-say.jpg)

Type what you want in the line at the top of every screen — *“trade JUP every day”*, *“launch me a token”* — or press
**Ctrl K**. A model reads the sentence and the engine checks what it read; the
answer is one card with the coin, the amount a day and the limits filled in. What the card asks for, you fill; one
signature in your own wallet starts it.

- A trade becomes the **AI trader's** plan: a day's amount, a cap on each trade, a term, how it buys — steady buys,
  buys on dips, a grid — and when it sells on its own: your stop, half at 2x, when trading fades, after a set time. You
  see these rules before you sign. The coins it holds wait in an account of your own; the money from every sale lands
  only in your wallet. If it can't read a price, it doesn't sell blind — it pauses and tells you. Your one signature
  stops it and brings everything home.
- **Scout** reads every new coin, screens out the traps by its numbers and its chain, writes a short thesis and trades
  the coins it likes on paper, with live prices.
- A launch opens the launch sheet with the name and ticker you said; a schedule becomes recurring buys.
- **Analyst** answers questions about any coin or the market — advice only, it moves nothing.

<details>
<summary><b>In the code</b></summary>

- The sentence read and checked: [`lib/sentence/plan.ts`](lib/sentence/plan.ts), [`lib/sentence/serve.ts`](lib/sentence/serve.ts)
- From the reading to a card: [`city/lib/command/plan.ts`](city/lib/command/plan.ts), [`city/lib/command/`](city/lib/command)
- The line on every screen: [`terminal/shell/AgentLine.tsx`](terminal/shell/AgentLine.tsx)
- The budget and its policy: [`lib/mandate/terms.ts`](lib/mandate/terms.ts), [`lib/mandate/ssa.ts`](lib/mandate/ssa.ts)
- Strategies: [`lib/mandate/strategy.ts`](lib/mandate/strategy.ts); selling on its own: [`lib/mandate/exit.ts`](lib/mandate/exit.ts), [`lib/mandate/exit.server.ts`](lib/mandate/exit.server.ts)
- The agent's round every five minutes and its daily report: [`lib/mandate/tick.server.ts`](lib/mandate/tick.server.ts), [`app/api/cron/agent-mandate/`](app/api/cron/agent-mandate), [`app/api/cron/agent-report/`](app/api/cron/agent-report)
- The Agents screen, the AI trader and the Scout: [`terminal/agents/`](terminal/agents), [`lib/scout/`](lib/scout)

</details>

## Market

![Market on a computer and on a phone: the agent's line, coins launching now and coins almost on a DEX](public/showcase/screen-hero.jpg)

The home screen. **Pulse** shows coins as they launch, coins about to leave their bonding curve and coins that just
reached a DEX. Under it, every coin in one table — memes, crypto, tokenized stocks, pre-IPO — with price, volume,
market cap, liquidity, holders and a risk mark, filtered and sorted your way, and a buy in one tap.

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/market/`](terminal/market) — `MarketScreen.tsx`, `Pulse.tsx`, `QuickBuy.tsx`
- The market's read: [`app/api/city/`](app/api/city), Pulse [`app/api/spot/pulse/`](app/api/spot/pulse), depth [`app/api/v1/market/`](app/api/v1/market)

</details>

## Spot

![Spot: a coin's live chart, its trades and liquidity, and one ticket for market, limit and stop](public/showcase/screen-spot.jpg)

One coin: a live chart with drawing tools and indicators, the coin's trades, holders and traders, and one ticket for
**market**, **limit** and **stop** orders. Where the coin has a Meteora pool, the pool's liquidity is drawn on the
chart; where it has a Meteora DLMM Pro pool, the Limit tab places a ladder of up to 25 prices with a maker bonus
([Earn](#earn), [METEORA.md](METEORA.md#3-limit-orders-that-pay-you)). The fee is shown before you sign.

Under the chart, **Pools** lists the coin's Meteora pools with their liquidity, volume and fees of the day, and **My
pools** your own positions in them: add, review or withdraw in a drawer, without leaving the coin. After a buy, the
ticket offers to earn on the coin where it has a pool.

![MET's Limit tab on its Meteora DLMM Pro pool: a ladder of prices and the maker bonus](public/showcase/pro-limits.jpg)

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/coin/`](terminal/coin); the pool on the chart: [`terminal/coin/pool-layer.ts`](terminal/coin/pool-layer.ts); the ladder: [`terminal/coin/ladder/`](terminal/coin/ladder)
- The chart engine: [`vendor/ryntra-core/`](vendor/ryntra-core); candles and the coin's facts: [`app/api/spot/`](app/api/spot)
- Quotes and tickets: [`city/lib/trade/`](city/lib/trade); stops watched on the server: [`app/api/cron/spot-stops/`](app/api/cron/spot-stops)
- DLMM Pro limit orders: [`lib/pro-limits/`](lib/pro-limits), [`app/api/v1/ladders/`](app/api/v1/ladders)
- The coin's pools and your positions under the chart: [`terminal/coin/earn-here/`](terminal/coin/earn-here)

</details>

## Swap and Bridge

![Swap: you pay, you get, the rate and the fee before you sign](public/showcase/screen-swap.jpg)

**Swap** — any coin for any coin on Solana, routed through DFlow (primary) and Jupiter (with Solana v1 transaction support), the rate and the fee shown before you sign.
**Bridge** — dollars and coins between Solana and other chains through Relay, from the same Trade group.

<details>
<summary><b>In the code</b></summary>

- The screens: [`terminal/swap/`](terminal/swap) — `SwapScreen.tsx`, `BridgeScreen.tsx`
- DFlow and Jupiter: [`lib/solana/dflow.ts`](lib/solana/dflow.ts), [`lib/core/venues/jupiter.ts`](lib/core/venues/jupiter.ts), [`city/lib/trade/`](city/lib/trade)
- Relay: [`city/lib/money/bridge.ts`](city/lib/money/bridge.ts), [`app/api/swap/bridge/`](app/api/swap/bridge)

</details>

## Futures

![Futures on ryntra.io: SOL-PERP on Phoenix with live candlestick chart, order book, funding rate, up to 25x leverage, TP/SL and Guard stops](public/showcase/screen-futures.jpg)

**Futures** — perpetual contracts on **Phoenix** on Solana mainnet: live candlestick chart, on-chain order book, funding rate, up to 25× leverage, market and limit orders, **TP / SL**, and **Guard** stops with an optional browser-held WebCrypto delegate for fast execution without custody.

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/futures/`](terminal/futures)
- Phoenix engine, orders, collateral and delegate: [`lib/phoenix/`](lib/phoenix), [`app/api/solana/futures/`](app/api/solana/futures)

</details>

## Earn

![Earn across the whole width: pools with volume and fees, DLMM Pro, staking, lending, and a pool's ticket](public/showcase/screen-earn.jpg)

Put SOL or dollars to work in one signature: **Meteora pools** (DLMM Pro — up to 250 indexed pools — DLMM and DAMM v2), **36 staked SOL LSTs**, or
**lending** on Jupiter Lend. In a pool you pick a goal — Even, Near the price, Catch moves, and on DLMM Pro Meteora's Wave — and a width; the engine
builds the shape (Spot, Curve or Bid-Ask) and the bins, and the position stays in your wallet. Single-coin deposits (including Token-2022 DLMM Zap), **Zap Out** to one coin and one-click **Reposition** run in the same approval flow.

On a DLMM Pro pool you can also paint the shape yourself — 32 columns, 16 each side of the price, starting from a ready
shape — and save it as yours.

![The position ticket with My shape: the painter and its grid](public/showcase/pro-shape.jpg)

**DLMM Pro** has its own list: every Meteora DLMM Pro pool on Solana — the deepest of verified coins on top, then the ones waiting for a first position — and a page for each — the chart,
the pool's liquidity by price around the pool price, its book read from the bins, the fee, the limit bonus, and the
Limit ticket. Every Meteora DLMM pool opens on the same page.

![MET/SOL on its own page: liquidity by price, the book and the Limit ticket](public/showcase/pro-pool.jpg)

![SOL/USDC, a Meteora DLMM pool, on the same page](public/showcase/pool-dlmm.jpg)

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/earn/`](terminal/earn) — `PoolTicket.tsx`, `ProTicket.tsx`, the range editor [`terminal/earn/range/`](terminal/earn/range), the shape painter [`terminal/earn/shape/`](terminal/earn/shape)
- Meteora DLMM and DAMM v2: [`lib/liquidity/`](lib/liquidity), [`app/api/v1/earn/`](app/api/v1/earn)
- Meteora DLMM Pro: the list and each pool's page [`terminal/pool/`](terminal/pool), [`app/api/pro/pools/`](app/api/pro/pools); [`lib/earn-pro/`](lib/earn-pro), [`lib/core/venues/meteora-dlmm-pro/`](lib/core/venues/meteora-dlmm-pro), [`app/api/v1/earn/pro/`](app/api/v1/earn/pro)
- A keeper for a position: [`lib/care/`](lib/care) — see [METEORA.md](METEORA.md#an-agent-looks-after-a-position)

</details>

## Bots

![All bots: Grid, Signals, Copy a wallet, recurring buys, an order ladder, the money autopilot](public/showcase/screen-bots.jpg)

Rules that keep working after one approval — with real money on your budget, or on paper first:

- **Recurring buys** — buys a coin by itself on a budget a day, inside a Squads policy you sign once.
- **Copy a wallet** — repeats a wallet's buys and sales on your budget, each coin with its own day's limit; before you
  sign, it says the most a day could cost.
- **Grid** — buys each step down and sells each step up between a low and a high price, both sides in one approval: on
  Meteora DLMM Pro limit orders where the coin has a DLMM Pro pool (with a maker bonus — MET first), on Meteora DLMM
  where it does not.

  ![Grid on MET's Meteora DLMM Pro pool](public/showcase/pro-grid.jpg)

- **Order ladder** — several limit orders at once on a coin's Meteora DLMM pool, one signature.
- **Money autopilot** — one plan for your whole budget: a part for the agent to trade, a part saved in Jupiter Lend, a
  part in a Meteora pool, and a reserve that stays in your wallet.
- **Signals** — follows a fast and a slow average of the price: buys as the trend turns up, sells as it turns down. On
  paper with live prices for now; with money — coming.

The grid also runs on your budget, the agent trading it for you: a level is sold one step higher and never below what
it cost with the network's fees. The money from every sale lands in your wallet.

<details>
<summary><b>In the code</b></summary>

- The screens: [`terminal/bots/`](terminal/bots)
- Recurring buys: [`lib/mandate/`](lib/mandate); the grid: [`lib/grid/`](lib/grid) on [`lib/pro-limits/`](lib/pro-limits);
  the ladder: [`lib/bots/ladder/`](lib/bots/ladder); the autopilot's plan: [`lib/pilot/`](lib/pilot)
- Bots with money: [`lib/bots/money/`](lib/bots/money); copying a wallet: [`lib/wallet-watch/`](lib/wallet-watch)

</details>

## Launch

![Launch: a name, a ticker and a picture; Quick start on a curve or Straight to a pool](public/showcase/screen-launch.jpg)

Describe your idea in one sentence — the AI drafts the name, ticker and artwork — or enter them yourself, one signature. Two ways to start:

- **Quick start** — trades from the first second: the coin starts on a Meteora Dynamic Bonding Curve with a fee against snipers, and at about $75K it moves
  into a Meteora DAMM v2 pool by itself, its liquidity locked for ever.
- **Straight to a pool** — no curve: the coin trades in its own Meteora DLMM Pro pool from the time you pick; the fee
  against snipers falls as the market cap grows, and the supply goes in as liquidity nobody can take out. Three
  approvals: the coin, the pool, the supply.

The mint and freeze rights are given up at creation, and the creator's share of the fees is claimed in one signature
from **My coins**.

![Launch straight to a pool: when trading opens, and how people see the coin before it does](public/showcase/pro-launch.jpg)

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/launch/`](terminal/launch); the sheet's logic: [`city/lib/launch/`](city/lib/launch)
- On the curve: [`lib/core/venues/meteora-dbc/`](lib/core/venues/meteora-dbc), [`lib/launch/`](lib/launch), [`app/api/v1/launch/`](app/api/v1/launch)
- Into a pool: [`lib/launch-pool/`](lib/launch-pool), [`app/api/v1/launch/dlmm-pro/`](app/api/v1/launch/dlmm-pro)

</details>

## Portfolio

Everything a wallet holds across Solana in one place — coins, pools, staking, deposits and loans — for your own wallet
or any address you paste. **Collect fees** gathers what your positions earned, **Exit everything** takes them all
back to your wallet, and **Clean wallet** closes empty accounts and returns their rent.

<details>
<summary><b>In the code</b></summary>

- The screen: [`terminal/portfolio/`](terminal/portfolio)
- The read: [`lib/portfolio/`](lib/portfolio), [`app/api/v1/portfolio/`](app/api/v1/portfolio); the wallet's clean-up: [`app/api/v1/wallet/clean/`](app/api/v1/wallet/clean)

</details>

## Money and Rewards

**Money** — send to a wallet, receive at your address or its QR, and ask for an exact amount with a payment link
anyone can pay from any Solana wallet; Ryntra takes nothing and never holds the money. **Autopay** — to whom, how
much, how often, until when: one signature, and the payments go by themselves; **Stop** brings back every payment not
yet made. **Contacts** keeps your own names for addresses. **Rewards** — points and invites; a partner programme with a
share of Ryntra's fee is coming.

<details>
<summary><b>In the code</b></summary>

- [`terminal/money/`](terminal/money), [`lib/pay/`](lib/pay), [`app/api/v1/pay/`](app/api/v1/pay); autopay: [`lib/autopay/`](lib/autopay)
- [`terminal/rewards/`](terminal/rewards), [`lib/rewards/`](lib/rewards)

</details>

## Private

One switch in the header — **Private** — turns the whole terminal private. Your coins move into a private balance on
Helius Privacy Rings: **Hide**, **Return** and **Send** for SOL and the classic coins your wallet holds, and on chain a
private transfer shows neither its amount nor its recipient. **Swap** and **Earn** — Meteora pools and DLMM Pro
included — draw straight from the private balance and pay back into it; **Payouts** pay a whole team from one file;
a bot's or a creator's income can go into it with the same approval. The keys of the private balance come from your own
wallet, and the proof of a private send is made in your own browser.

<details>
<summary><b>In the code</b></summary>

- The switch: [`terminal/shell/PrivateMode.tsx`](terminal/shell/PrivateMode.tsx); the screens: [`terminal/portfolio/private/`](terminal/portfolio/private), [`terminal/earn/private/`](terminal/earn/private), [`terminal/money/payouts/`](terminal/money/payouts)
- The engine: [`lib/privacy/`](lib/privacy), [`app/api/v1/privacy/`](app/api/v1/privacy)

</details>

## On your phone

![Ryntra on a phone: the market, a coin, Swap, Earn and Launch](public/showcase/screen-phones.jpg)

The same terminal at any phone's width: five tabs — Market · Swap · Agent · Earn · Portfolio — with the agent in the
middle, and every screen in a sheet. The Android app in the Solana dApp Store opens it full screen and signs through
Mobile Wallet Adapter — Phantom, Solflare or the Seeker's own wallet.

<details>
<summary><b>In the code</b></summary>

- The phone's frame: [`terminal/shell/PhoneBar.tsx`](terminal/shell/PhoneBar.tsx), [`terminal/shell/SectionsSheet.tsx`](terminal/shell/SectionsSheet.tsx)
- The Android app: [`apps/mobile/`](apps/mobile)

</details>

## Under the hood

Your keys stay with you: every transaction of yours is shown and signed in your own wallet. The agent signs its trades
with its own key — Ryntra's, held in Google Cloud KMS — only inside limits that live on-chain, and one signature of
yours stops it.

- **Unsigned by default.** The engine builds every transaction of yours unsigned, with the fee in it, and your wallet
  is the only signer.
- **The chain holds the budget.** A Squads smart account of your own holds the agent's day, its cap on a trade, its
  venues and a day's limit on what it may sell, and what it buys or sells can only arrive in your own accounts.
- **Read before the key signs.** The agent's trade is read the way the Squads program will read it; one the chain would
  refuse is not sent ([`lib/mandate/judge.ts`](lib/mandate/judge.ts)).
- **Checked before you sign.** Anyone can check a transaction or a payment link: the engine simulates the exact bytes
  and says what they would move ([`lib/ward/`](lib/ward), [`app/api/v1/ward/`](app/api/v1/ward)).

## Honest notes

- Coming: the Scout trading with real money; Predictions with real money.
- Private: Token-2022 coins and tokenized stocks cannot enter the private balance yet, and the network fee of a private action is
  paid from your own wallet.
- Nothing here promises a profit. Fees, the minimum and the risk are shown before every signature; most new coins lose
  value.
- See **[ARCHITECTURE.md](ARCHITECTURE.md)** for the full signing boundary and verified on-chain program IDs, and **[ryntra.io/docs](https://ryntra.io/docs)** for the full product documentation.
