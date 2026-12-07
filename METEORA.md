# Ryntra on Meteora

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="public/showcase/dlmm-pro-phone.jpg">
    <img src="public/showcase/dlmm-pro.jpg" alt="What Ryntra builds on a Meteora DLMM Pro pool. The terminal reads the pool live — its bins, price, fees and orders — from the program itself. A person opens a position of many ranges in Spot, Curve, Bid-Ask or a shape they paint, places limit orders of up to 25 prices with a maker bonus, runs a grid that buys each step down and sells each step up, or launches a coin straight into its own pool. Their agent collects the fees and rewards and exits at their stop, paying only them." width="100%">
  </picture>
</p>

Ryntra is a Solana trading terminal with your own AI agent, and Meteora is its liquidity layer. Every launch, every
pool position, every limit order and every grid in Ryntra runs on a Meteora program — on Solana mainnet, open to
everyone at [ryntra.io](https://ryntra.io).

This page shows each of them on the live site, explains how it works, and points to the code.

1. **[Every DLMM Pro pool, live](#1-every-dlmm-pro-pool-live)** — Earn → DLMM Pro, and a page for each pool
2. **[A position from a goal, or your own shape](#2-a-position-from-a-goal-or-your-own-shape)** — a pool's page, Earn
3. **[Limit orders that pay you a maker bonus](#3-limit-orders-that-pay-you)** — a coin's Limit tab, a pool's page
4. **[Grid](#4-grid)** — Bots → Grid, run by you or by your agent
5. **[Launch into the coin's own pool](#5-launch-into-the-coins-own-pool)**, with a reward for its liquidity — Launch → Own pool
6. **[Conviction Pool — hold your coins above ×N](#6-conviction-pool--hold-your-coins-above-n)** — Launch, a coin's page
7. **[Say it — your agent fills the ticket](#7-say-it--your-agent-fills-the-ticket)** — the agent line on every screen
8. **[Launch on a curve](#8-launch-on-a-curve)** that graduates into a pool — Launch → Quick start
9. **[Earn on DLMM and DAMM v2](#9-earn-on-dlmm-and-damm-v2)**, one coin in — Earn → Pools, a coin's page

Every picture below is a frame of ryntra.io with no wallet connected, taken on 7 December 2026; every number in it is
the site's own.

**On this page:** [What you can do](#what-you-can-do) · [How it works](#how-it-works) ·
[Programs and SDKs](#programs-and-sdks) · [Proven before mainnet](#proven-before-mainnet) ·
[Where it is in the code](#where-it-is-in-the-code) · [How to check it](#how-to-check-it) · [Status](#status)

## What you can do

### 1. Every DLMM Pro pool, live

<p align="center"><img src="public/showcase/pro-pools.jpg" alt="Earn's DLMM Pro tab on ryntra.io: 83 active Meteora DLMM Pro pools with $312.3K in them — ANT/SOL, SOL/USDC, USDT/USDC, SOL/USDT, WBTC/cbBTC and more — each with its liquidity, fee, volume and fees of the day and the limit bonus; beside the table, the SOL/ANT position ticket with Wave and My shape" width="100%"></p>

Meteora DLMM Pro is Meteora's new liquidity program, in beta; in Ryntra it is open to people on mainnet since 18 November
2026. Ryntra indexes up to 250 DLMM Pro pools on mainnet — 83 active pools on 7 December 2026 — with their liquidity, the fee a swap pays right now, the day's volume and fees, and the bonus a limit order earns
on top. The pool with the best limit bonus among verified coins leads the table; the deepest pools of verified coins follow.

DLMM Pro has no data API yet, so Ryntra reads the program itself. An indexer walks each pool's transactions every
minute, decodes them with the SDK's own coder and counts the pool's day — trades, volume, fees, filled orders — from
the chain. A pool's own page reads the same numbers, so the table and the page always agree.

<p align="center"><img src="public/showcase/pro-pool.jpg" alt="SOL/USDC, a Meteora DLMM Pro pool, on its own page: price $61.23, liquidity $99.9K, 24h volume from $217.2K, fees from $87, the limit bonus +0.016 %, fee 0.04 %; the live chart; the pool's liquidity by price around the pool price and its book read from the bins; the position ticket — 1 SOL, goal Even, range Medium, 60.819 to 61.627 USDC over 33 steps" width="100%"></p>
<p align="center"><b>A pool's page</b> — SOL/USDC on DLMM Pro: liquidity by price and the book, both read from the bins, and the position ticket.</p>

<details>
<summary>How the pools are read</summary>

- Pools are found by the pool account's discriminator and read with `fetchPoolWithExtensions` — a read of a pool's head
  alone drops its dynamic tail (activation rules, rewards). The model carries both coins, the price, the tick spacing,
  the fee right now (the schedule's step plus the volatility part) and whether a wallet may swap or deposit yet.
- The bins around the price feed the chart's liquidity band, the book and the range editor.
- The indexer keeps each pool's transactions in the database, reads the newest first and the quiet pools at a slower
  pace, counts a pool's day again at most every five minutes while it trades, and lets rows older than three days go.

*Code:* `lib/core/venues/meteora-dlmm-pro/` (`pools.server.ts`, `events.server.ts`, `bins.server.ts`, `fee.ts`,
`activation.ts`), the indexer `lib/pro-pools/`, routes `app/api/pro/pools/`, screens `terminal/pool/`.
</details>

### 2. A position from a goal, or your own shape

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="public/showcase/pro-shape.jpg" alt="The position ticket of a Meteora DLMM Pro pool with My shape chosen: the painter's 32 columns, 16 each side of the price, four shapes to start from, and Save as mine; beside it the painter's grid set larger">
    </td>
    <td width="50%" valign="top">

**Pick a goal, not a curve.** *Even*, *Near price*, *Catch moves* and *Wave* are Meteora's Spot, Curve, Bid-Ask and
Wave shapes; *My shape* lets you paint your own on 32 columns, 16 each side of the price, and keep it.

**Pick a width.** Wide, Medium or Narrow — the ticket says the price range and the number of steps before you sign.

**Pay with one coin.** Paying with SOL alone swaps the part the shape needs inside the same pool, and the position
opens in one approval. Fees and rewards are claimed — or put back into the position — in one transaction.
    </td>
  </tr>
</table>

<details>
<summary>How a position is built</summary>

One position of many ranges is built from the goal and the width; the engine lays a painted shape over the width's
steps and passes it to the SDK as custom weights. A deposit names a band of the price: inside it, it lands; outside it,
the program refuses it. A position too large for one transaction is split into transactions that fit.

*Code:* `lib/core/venues/meteora-dlmm-pro/` (`shapes.server.ts`, `goals.ts`, `positions.server.ts`,
`rewards.server.ts`), `lib/earn-pro/`, the painter `terminal/earn/shape/`.
</details>

### 3. Limit orders that pay you

<p align="center"><img src="public/showcase/pro-limits.jpg" alt="MET on ryntra.io, a verified coin with $6.2M of volume in a day: the live chart and the trades; the Limit ticket on Buy cheaper with a Ladder of 8 prices down to −5 %, the bonus +2.4 % and Agent collects what fills" width="100%"></p>

On DLMM Pro a limit order is liquidity: it waits in the pool's bins and earns part of the pool's fee when it fills.
**Buy cheaper** places buys below the price and **Sell higher** sells above it, at one price or as a ladder of up to 25
prices in one signature. The bonus is said before you sign — the pool's own number of the moment: on MET, +2.4 % of what fills on 7 December 2026. Each price fills at its own
tick, an order is never placed at a price the market has already left, and your agent can collect what fills into your
own wallet.

<details>
<summary>How the orders work</summary>

A ladder is built from a liquidity shape over relative ticks with a band. The program writes no event when an order
fills, so each tick's fill is read from the tick itself. An order names Ryntra's referral wallet, which keeps a fifth of
the bonus — said before signing. A collect pays the referral only where its account can be paid, so a referral never
holds a collect up, and it says what reaches you after the referral and after a coin's own transfer fee.

*Code:* `lib/core/venues/meteora-dlmm-pro/` (`limit-orders.server.ts`, `orders.ts`, `ladder.ts`), `lib/pro-limits/`.
</details>

### 4. Grid

<p align="center"><img src="public/showcase/pro-grid.jpg" alt="Bots → Grid on MET's Meteora DLMM Pro pool: twelve levels between $0.141117 and $0.172477 drawn on the live chart, a step of 1.84 %, +$0.33 each cycle, the bonus +2.40 %, $200 in, and the choice Me or By itself" width="100%"></p>

A grid is two ladders of limit orders: buys below the price and sells above it, each level the same step from the last.
What fills is collected and placed again on the other side of the price, and every fill also earns the maker bonus.
With **By itself**, your agent places the grid again for you inside your own smart account — the money stays in your
vault and comes back to your wallet when you stop. There is no cap on the amount, and the approval's cost is said before
you sign. Where a coin has no DLMM Pro pool, the grid runs on Meteora DLMM.

*Code:* `lib/grid/`, `lib/grid-auto/`, `terminal/bots/Grid.tsx`.

### 5. Launch into the coin's own pool

<p align="center"><img src="public/showcase/pro-launch.jpg" alt="Launch → Own pool on Meteora DLMM Pro: trading opens in 15 minutes, an hour or six hours; a take-profit ladder; Reward liquidity providers on, 2 % of the coins for 30 days — 20M $KITE over 30 days, 400K $KITE a day to Ryntra's locked part until others add liquidity — said before signing; how people see the coin: trading opens in 15 minutes, 98 % locked forever, Meteora DLMM Pro, sniper shield" width="100%"></p>

**Own pool** launches a coin straight into its own DLMM Pro pool, with no curve in between:

- **Trading opens when you pick** — in 15 minutes, an hour or six hours — so everyone starts together.
- **A sniper shield** — the pool's fee starts at 50 % and falls with the market cap to about 1 %.
- **The liquidity is locked forever.** The supply goes in as one-sided positions, split 40 : 60 between the creator's
  position and Ryntra's; an optional take-profit ladder sells up to 5 % from ×2 to ×10.
- **Reward liquidity providers.** Set 1–10 % of the coins aside for 7, 30 or 90 days; the pool pays it to every position
  at the price by its liquidity. Until others add liquidity, the launch's own locked part earns it — the form says how
  much a day before you sign.

The launch is signed in the creator's own wallet: an honest Token-2022 coin, the pool, and the locked supply.

*Code:* `lib/launch-pool/`, `lib/core/launch/dlmm-pro.ts`, `lib/core/venues/meteora-dlmm-pro/pools.server.ts`
(`initializeLaunchPool`), `rewards.server.ts`, routes `app/api/v1/launch/dlmm-pro/`, screens `terminal/launch/`.

### 6. Conviction Pool — hold your coins above ×N

<p align="center"><img src="public/showcase/pro-conviction.jpg" alt="The Launch form with Hold my coins above ×2 on: Sell only above ×1.25, ×2 or ×5; Locked for 3, 6 or 12 months; Your agent puts it in when the coin reaches its pool; the agent's approval about 0.08 SOL, about 0.05 SOL comes back; Sells only above ×2, locked 6 months, you pay the rent" width="100%"></p>

A creator — or any holder — says *I only sell above ×2*, and the chain holds them to it. When the coin leaves its curve
for its pool, Ryntra opens a DLMM Pro pool for it and puts the holder's coins in as a ladder **above ×N of the price**,
under a lock:

- **×1.25, ×2 or ×5**, locked for **3, 6 or 12 months**.
- Nothing frees at first, then equal parts until the lock ends. On a fall the ladder buys back, still only above ×N;
  what it sells for stays under the same schedule.
- On the coin's page everyone sees it: *the creator sells only above $X, locked until D*, and how many holders hold
  above it. Any holder can join with **Hold & believe**, in one signature.
- **Your agent puts it in for you.** With one approval before the coin is out — about 0.08 SOL, about 0.05 SOL of it
  back — your agent places the ladder the moment the coin reaches its pool, with nothing to sign then. It reads the
  pool's price over two rounds, so a single dip cannot move the ladder lower.

<details>
<summary>How the Conviction Pool works</summary>

- **The pool** is made from Meteora's public static config at the price of the coin's DAMM v2 pool and of the market;
  where no static config fits, a launch pool is the fallback.
- **The ladder** is a Bid-Ask position above ×N of the price; the deposit and its lock always go in one transaction,
  with DLMM Pro's own vesting lock — a cliff, then equal parts.
- **The agent** acts inside a Squads smart account that is the person's own: a vault holds the coins, and an on-chain
  policy lets the agent's key do only this — the one pool, ranges at or above the floor, the position owned by the vault,
  the lock on the person's schedule. A judge checks every byte before the agent's key signs, and the person can stop it
  at any time.

*Code:* `lib/core/launch/conviction.ts`, `lib/launch/conviction.server.ts`, `lib/core/venues/meteora-dlmm-pro/vesting.ts`,
the agent `lib/conviction-auto/`, routes `app/api/v1/launch/[mint]/conviction/`, screens `terminal/coin/conviction/`.
</details>

### 7. Say it — your agent fills the ticket

<p align="center"><img src="public/showcase/pro-say.jpg" alt="One sentence to the agent — Put 1 SOL into SOL-USDC on DLMM Pro — opens Earn's DLMM Pro tab with SOL/USDC's ticket filled: You put 1 SOL, goal Even, range Medium, 61.062 to 61.874 USDC over 33 steps; the mark Filled by your agent" width="100%"></p>

Every screen has one line for your agent. *Put 1 SOL into SOL-USDC on DLMM Pro* opens the pool's ticket with 1 SOL in it;
*launch me a coin called Kite and hold my coins above ×2 until summer* fills the Launch form with the Conviction Pool on.
The agent fills; you sign.

*Code:* `city/lib/command/`, `terminal/shell/engine.ts`, `city/lib/launch/hold-fill.ts`.

### 8. Launch on a curve

**Quick start** launches on Meteora's **Dynamic Bonding Curve**: the coin trades from the first second, and when the curve
fills it graduates into a **DAMM v2** pool whose liquidity is locked forever — half the creator's, half Ryntra's.

- **An honest coin** — Token-2022, mint authority revoked, metadata fixed, no freeze authority.
- **A fair start** — a sniper fee that falls from 20 % to 1 % over two minutes, and the creator's own first purchase in
  the same transaction, capped.
- **Fees for the creator** — 40 % of the curve's trading fee after Meteora's share, claimed in one signature.
- **Graduation by itself** — Ryntra's executor sends the move to DAMM v2 the moment a curve is full; anyone may send it.

<details>
<summary>The launch lifecycle, step by step</summary>

- **Presets** — one immutable DBC config per preset: Classic, Protected, Community, Micro and Advanced; every number lives
  once in `presets.ts`.
- **Curve** — from $5 000 to $75 000 market cap; activation by timestamp; fees collected in the quote token.
- **Graduated pool** — DAMM v2 only: a compounding pool, a base fee falling with market cap from 2 % to 0.5 %, the
  volatility fee on, LP 100 % locked forever.
- **Honest launch check** — a config with a transfer hook, changeable metadata, unlocked LP or tokens outside the curve is
  refused before its bytes are returned, and again when read back from chain.
- **Claims** — trading fee, migration fee and locked-LP fees for both roles; on a Squads-vault config every instruction of
  the proposal is checked to be a Meteora claim that pays only into the vault.
- **Fee sharing and locks** — a community's shares through Dynamic Fee Sharing, a creator's first purchase in a Met Lock
  escrow no one can cancel, Alpha Vault early access for teams.

*Code:* `lib/core/venues/meteora-dbc/`, `lib/core/venues/meteora-damm-v2/`, `lib/core/launch/`, `lib/launch/`,
`lib/core/venues/meteora-alpha-vault/`.
</details>

### 9. Earn on DLMM and DAMM v2

<p align="center"><img src="public/showcase/pool-dlmm.jpg" alt="SOL/USDC on a Meteora DLMM pool, on the same page as DLMM Pro: liquidity, volume and fees on top; the chart; the pool's liquidity by price and its book; the position ticket with a goal and a width" width="100%"></p>

Earn lists Meteora's **DLMM** and **DAMM v2** pools beside DLMM Pro, on the same page with the same ticket. One coin goes
in through **Meteora Zap** (including Token-2022 DLMM Zap) in one approval, **Zap Out** exits any position to a single coin, and **Reposition** shifts an out-of-range position around the live price; under every coin's chart, **Pools** shows its Meteora pools and your
positions in them. A deposit of both coins adds no Ryntra fee.

<details>
<summary>How Earn reads and builds</summary>

- Meteora's DLMM and DAMM v2 data APIs: one bounded call per pool kind, served from the last copy when one is down.
- Add, withdraw and claim are built with `@meteora-ag/dlmm` and `@meteora-ag/cp-amm-sdk`; a review builds, checks and
  simulates the transactions and seals them, and the relay sends only those bytes, once each.
- Zap: up to three transactions signed together; the review allows only the Zap, DLMM and Jupiter programs and outputs to
  the person's own accounts.

*Code:* `lib/liquidity/`, `lib/liquidity/studio/zap.ts`, `terminal/earn/`, `terminal/coin/earn-here/`.
</details>

## How it works

```mermaid
flowchart LR
  P["You<br/>one sentence or one tap"] --> T["Ryntra terminal"]
  T --> E["Engine<br/>builds the transaction<br/>says what it costs"]
  E -->|"unsigned"| W["Your wallet<br/>you sign"]
  W --> M["Meteora on Solana<br/>DLMM Pro · DLMM · DBC · DAMM v2"]
  A["Your agent<br/>its key in a KMS"] -->|"only inside on-chain rules"| S["Your Squads smart account<br/>vault and policy"]
  S --> M
  M -->|"fees, fills, exits"| W
  %% An empty column: GitHub draws its pan and zoom buttons over a diagram's bottom right corner.
  W ~~~ Z["#8195;#8195;#8195;#8195;"]
  style Z fill:none,stroke:none
```

- **You sign what moves your money.** The engine builds every transaction unsigned — version 0, with its own compute
  budget — and says before you sign what it costs: the network fee, the rent it creates and the part of it that comes
  back. A wallet that cannot pay is refused before a signature.
- **Your agent acts only inside rules the chain holds.** Grids, Conviction ladders and positions it looks after live in a
  Squads smart account that is yours; on-chain policies pin the pool and pay only into your accounts, and one signature
  stops the agent.
- **Ryntra never holds your funds or keys.** Its executor signs only its own acts, from an allowlist checked in code:
  graduations, its own claims and its own liquidity.

### An agent looks after a position

Say *look after it* and give one approval: your agent claims fees, puts them back, moves a DLMM range back to the price
when the price leaves it, exits at your stop and reports the day. It works from a care vault in your own smart account,
under two on-chain policies per pool — *tend* keeps the money inside the vault and the pool, *exit* pays only into your
accounts — with no swaps, transfers or other programs. On DLMM Pro the agent is the position's delegate with three
rights: fees, rewards and the exit at your stop, and the program pays only the owner.

*Code:* `lib/care/`, `app/api/cron/agent-care/`.

## Programs and SDKs

- **DLMM Pro** — pools, positions, limit orders, the grid, launch pools and the Conviction Pool; Meteora's beta<br>`dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`
- **Dynamic Bonding Curve** — launches on a curve<br>`dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN`
- **DAMM v2** — the pool after the curve, and Earn<br>`cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG`
- **DLMM** — Earn, and the grid where a coin has no DLMM Pro pool<br>`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`
- **Zap, Alpha Vault, Dynamic Fee Sharing and Met Lock** — inside launches and Earn

The SDKs are pinned exactly in `package.json`: `@meteora-ag/dlmm-pro-sdk` 0.1.3, `@meteora-ag/dynamic-bonding-curve-sdk`
1.5.13 and 2.0.0 side by side, `cp-amm-sdk` 1.5.1, `dlmm` 1.9.14, `alpha-vault` 1.1.16, `dynamic-fee-sharing-sdk` 1.1.0,
`met-lock-sdk` 1.0.1, `zap-sdk` 1.3.2 and 2.1.0 side by side.

## Proven before mainnet

Every DLMM Pro surface ran first on the program's own binary as deployed on mainnet — read from its programdata
account and run in a local SVM with mainnet's feature set and rent — through the same engine a person's screen calls.
Every number the engine said before a signature was held to what the chain then did.

- **The venue** — 353 transactions landed and 58 refused on purpose, 28 by the engine and 30 by the chain:
  2 026 checks, none off.
- **Limit orders** — 83 transactions landed and 21 refused on purpose; 25 prices in one signature: 114 checks, none off.
- **Earn and the agent's care** — 74 transactions, 31 refused on purpose: 332 checks, none off.
- **The grid** — a whole cycle in five approvals: 30 checks, none off.
- **Conviction Pool** — the pool, the ladder and its vesting lock: 63 checks, none off; the agent's ladder on a fork of
  mainnet, with a stolen key refused by the chain itself: 63 more.
- **Reward for liquidity providers** — a launch with a reward, a provider who earns it and a creator who sees it spent:
  13 checks, none off.

<details>
<summary>What the rehearsals covered</summary>

A Token-2022 coin and a launch pool whose fee falls from 50 % to 1 % and opens at a set time; the supply as a one-sided
position of 45 ranges locked forever; swaps before and after the opening, with the referral; limit-order ladders filled
and collected; a pool with liquidity mining; a pool that takes its fee in the coin it pays out; a coin with a transfer
fee of its own; a removal and a compound with trades between their build and their landing; a coin that needs Meteora's
badge; a swap across more than three tick arrays; a frozen token account. A pool and one locked position of 45 ranges
took 0.122 SOL of rent and 511 462 compute units. On devnet, earning ran through the engine's own surface and the limit
orders through the very routes the terminal calls.
</details>

## Where it is in the code

<details>
<summary>DLMM Pro — the venue</summary>

All under `lib/core/venues/meteora-dlmm-pro/`; one client per connection in `sdk.server.ts`.

- **Pools** — `pools.server.ts`, `fee.ts`, `activation.ts`
- **Swap** — `swap.server.ts`: `quoteExactIn`, then `swap` with the minimum from the fresh quote
- **Positions** — `positions.server.ts`, `shapes.server.ts`, `ticks.ts`: open, add, remove, claim, `compoundFees`, lock
- **Vesting lock** — `vesting.ts`
- **Limit orders** — `limit-orders.server.ts`, `orders.ts`, `ladder.ts`
- **Rewards** — `rewards.server.ts`: set up, fund, claim, withdraw what was not earned
- **Events** — `events.server.ts`, decoded with the SDK's own coder
- **Transactions** — `tx.server.ts`, `venue.server.ts`: unsigned version-0 builds that say what they cost
</details>

<details>
<summary>The surfaces people use</summary>

- **Pools and pool pages** — `lib/pro-pools/`, `app/api/pro/pools/`, `terminal/pool/`
- **Earn on DLMM Pro** — `lib/earn-pro/`, `app/api/v1/earn/pro/`, `terminal/earn/`
- **Limit orders** — `lib/pro-limits/`, `app/api/v1/ladders/`
- **Grid** — `lib/grid/`, `lib/grid-auto/`, `terminal/bots/Grid.tsx`
- **Launch into a pool** — `lib/launch-pool/`, `lib/core/launch/dlmm-pro.ts`, `app/api/v1/launch/dlmm-pro/`
- **Conviction Pool** — `lib/core/launch/conviction.ts`, `lib/launch/conviction.server.ts`, `lib/conviction-auto/`,
  `terminal/coin/conviction/`
- **The agent's care** — `lib/care/`, `app/api/cron/agent-care/`, `app/api/cron/agent-ladders/`
</details>

<details>
<summary>The curve, DAMM v2 and Earn</summary>

- **Dynamic Bonding Curve** — `lib/core/venues/meteora-dbc/` (`presets.ts`, `launch.server.ts`, `trade.server.ts`,
  `market.server.ts`, `claim.server.ts`, `receipt.ts`), `lib/launch/`, `app/api/v1/launch/`
- **DAMM v2** — `lib/core/venues/meteora-damm-v2/`, `lib/launch/holder.server.ts`
- **DLMM** — `lib/core/venues/meteora-dlmm/`, `lib/liquidity/studio/dlmm.ts`
- **Earn and Zap** — `lib/liquidity/`, `lib/liquidity/studio/zap.ts`
- **Alpha Vault, Fee Sharing, Met Lock** — `lib/core/venues/meteora-alpha-vault/`, `lib/core/launch/fee-shares.ts`,
  `lib/core/launch/creator-lock.ts`
</details>

## How to check it

Node 22.18 or later, in a fresh clone of this repository.

<details>
<summary>Run the tests</summary>

```bash
npm ci

# DLMM Pro: fee, opening, bins, orders, ladders, ticks, vesting, earning, the SDK comparison and mainnet pools
node --test lib/core/venues/meteora-dlmm-pro/*.test.mjs
# The pools' indexer, the launch into a pool, limit orders, earning and the grid
node --test lib/pro-pools/*.test.mjs lib/launch-pool/*.test.mjs lib/pro-limits/*.test.mjs lib/earn-pro/*.test.mjs lib/grid/*.test.mjs lib/grid-auto/*.test.mjs
# The Conviction Pool and its agent
node --test lib/conviction-auto/*.test.mjs lib/launch/conviction.test.mjs
# The Dynamic Bonding Curve: presets, receipt, market, exit positions, the SDK comparison
node --test lib/core/venues/meteora-dbc/*.test.mjs
# Launch rules, ladders, budgets, early access, transfer fee
node --test lib/core/launch/*.test.mjs
# Earn on DLMM and DAMM v2, Zap and limit orders on DLMM
node --test lib/liquidity/*.test.mjs lib/liquidity/catalog/*.test.mjs lib/liquidity/studio/*.test.mjs
# The agent's care for a position
node --test lib/care/*.test.mjs
```

Every command ends with no failures. The indexer's tests that run the database's own functions skip unless
`RYNTRA_PGLITE_DIR` (a folder whose `node_modules` holds `@electric-sql/pglite`) or `RYNTRA_PRO_POOLS_PG` names a database
to make; neither ever touches a real one.

The DLMM Pro tests replay the rehearsal's state and recorded mainnet pools through a connection that answers only from a
fixture and fails on any request it does not know, so the SDK's own code decodes, quotes and builds offline
(`lib/core/venues/meteora-dlmm-pro/fixtures/`). The DBC SDKs 1.5.13 and 2.0.0 run side by side on the same mainnet
accounts and must agree (`lib/core/venues/meteora-dbc/sdk-compare.test.mjs`).
</details>

## Status

All on Solana mainnet:

- **DLMM Pro** — pools, positions, limit orders, the grid and launches into a pool: open to everyone since
  18 November 2026, in Meteora's beta.
- **Reward for liquidity providers**, the **Conviction Pool** and the agent that places it, and the **grid by itself**:
  open since 27 November 2026.
- **Launches on the Dynamic Bonding Curve** and graduation to DAMM v2: live since 6 October 2026.
- **Earn on DLMM and DAMM v2**, with Zap, Token-2022 DLMM Zap, Zap Out and Reposition: open.
- **The agent that looks after a DLMM, DAMM v2 or DLMM Pro position**: open on mainnet.

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for verified program IDs and on-chain signing boundaries. Each money surface has an emergency stop for new deposits; withdrawing funds always stays open.
