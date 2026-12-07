# Ryntra Architecture & On-Chain Addresses

Every Solana program Ryntra interacts with, every public fee and execution identity Ryntra operates, and the signing
boundaries between your wallet, your smart account and Ryntra's engine — verifiable directly on-chain.

## Execution flow

```mermaid
flowchart LR
  U["You<br/>sentence or ticket"] --> T["Ryntra Terminal<br/>web · Android"]
  T --> E["Engine<br/>quote · byte check · simulation"]
  E -->|"unsigned v0 / v1 tx"| W["Your Wallet<br/>sole signer"]
  W --> V0["DFlow<br/>spot swaps (wallet-signed)"]
  W --> V1["Jupiter v6<br/>spot swaps · limits · lend"]
  W --> V2["Meteora<br/>DLMM Pro · DLMM · DBC · DAMM v2"]
  W --> V3["Phoenix · Flight<br/>perpetual futures · safety stop"]
  W --> V4["Helius SPR<br/>private balance · transfers"]
  W --> V5["Relay<br/>cross-chain bridge"]
  W --> V6["pm-AMM<br/>prediction markets · bets"]
  W -->|"one signature mandate"| S["Your Squads Smart Account<br/>vault + ProgramInteraction policy"]
  K["Agent Signer (Cloud KMS)<br/>E1w1…MfLV"] -->|"judged inside policy"| S
  S -->|"trades (Jupiter only)"| V1
  S -->|"cares for pools"| V2
  V1 -->|"proceeds"| W
  V2 -->|"fees, fills, exits"| W
  %% Empty column keeps GitHub's bottom-right pan/zoom controls off the nodes.
  V6 ~~~ Z["#8195;#8195;#8195;#8195;"]
  style Z fill:none,stroke:none
```

## Security & signing boundaries

- **Unsigned by default.** Swaps, bridges, launches, pool deposits, perpetual orders, predictions and private actions are assembled
  unsigned on the server — version 0 or Solana `v1` wire format where the connected wallet advertises `v1` — with
  bounded compute budget and explicit fee lines shown before signing.
- **Byte & simulation checks.** Spot swaps pass canonical wire decoding, single-signer verification, static fee-account
  verification, priority-fee caps and transaction simulation before reaching a wallet ([`lib/solana/dflow.ts`](lib/solana/dflow.ts),
  [`lib/solana/swap-wire.ts`](lib/solana/swap-wire.ts), [`lib/ward/`](lib/ward)).
- **On-chain agent bounds.** Autonomous trading, grids, Conviction Pools and position care run inside a Squads Smart
  Account owned by your wallet. The on-chain `ProgramInteraction` policy pins the allowed programs, per-trade cap, daily
  budget, expiry and destination accounts (strictly your own accounts). Before Ryntra's KMS agent key signs, a local
  judge verifies the instruction against the policy ([`lib/mandate/ssa.ts`](lib/mandate/ssa.ts),
  [`lib/mandate/judge.ts`](lib/mandate/judge.ts)). One signature from your wallet revokes the policy and sweeps funds home.
- **Private balance keys stay in the browser.** Ryntra Private derives shielded balance keys from a single signature in
  your wallet and keeps viewing keys in memory only. Proofs are computed client-side or encrypted to Helius's attested
  enclave through Ryntra's stateless relay ([`lib/privacy/network.ts`](lib/privacy/network.ts),
  [`lib/privacy/relay-strict.ts`](lib/privacy/relay-strict.ts)).
- **Device delegate for one-tap futures.** Optional one-tap Phoenix orders use a non-exportable WebCrypto Ed25519 key
  stored in the browser's IndexedDB. It signs only Phoenix order/cancel/TP-SL instructions (directly or via Flight) and
  sweeps its own gas SOL back to your wallet — never withdrawals or transfers ([`terminal/futures/delegate-key.ts`](terminal/futures/delegate-key.ts)).
- **A perp with a floor: two legs, one approval.** The bet's transaction is built for the wallet, checked byte for byte
  against the pm-AMM program's own instruction layout and simulated on mainnet before the wallet sees it
  ([`lib/predictions/pm-amm/check.ts`](lib/predictions/pm-amm/check.ts), [`lib/predictions/pm-amm/effects.ts`](lib/predictions/pm-amm/effects.ts)).
  One wallet approval signs the Phoenix order and the bet; the perp goes first, and the bet is sent only once the chain
  confirms it. A perp that did not go takes the bet with it, unsent; a bet that does not go after a perp that did is
  said in one line with a way to place it again — the perp is never closed on its own
  ([`terminal/futures/hedge/floor-flow.ts`](terminal/futures/hedge/floor-flow.ts)).
- **A market's rule is its address.** A market of the day's ladder resolves by the mark price of the coin's Phoenix
  perpetual — the close of the one-minute bar that ends at the market's end. The rule rides in the creation memo, and
  the market's address comes from the hash of its question, its end and that memo, so the record of a ladder market is read
  back from the chain alone ([`lib/predictions/pm-amm/ladder.ts`](lib/predictions/pm-amm/ladder.ts),
  [`lib/predictions/pm-amm/phoenix-rule.ts`](lib/predictions/pm-amm/phoenix-rule.ts)).

## Verified Solana programs

| Protocol | Role in Ryntra | Program ID | Verify |
|---|---|---|---|
| **Meteora DLMM Pro** | Concentrated-liquidity pools, custom shapes, maker-bonus limit orders, grids, launch pools, Conviction Pools | `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n` | [Solscan](https://solscan.io/account/dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n) |
| **Meteora Dynamic Bonding Curve** | Token launches on a bonding curve with anti-sniper schedule and auto-graduation | `dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN` | [Solscan](https://solscan.io/account/dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN) |
| **Meteora DAMM v2** | Graduated launch pools (locked LP) and Earn pools | `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG` | [Solscan](https://solscan.io/account/cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG) |
| **Meteora DLMM** | Earn pools, Token-2022 Zap pools, fallback grids and order ladders | `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo` | [Solscan](https://solscan.io/account/LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo) |
| **Meteora Zap** | Single-sided deposits and Zap Out exits on DLMM (SPL & Token-2022) | `zapvX9M3uf5pvy4wRPAbQgdQsM1xmuiFnkfHKPvwMiz` | [Solscan](https://solscan.io/account/zapvX9M3uf5pvy4wRPAbQgdQsM1xmuiFnkfHKPvwMiz) |
| **Meteora Alpha Vault** | Early-access launch vaults for teams | `vaU6kP7iNEGkbmPkLmZfGwiGxd4Mob24QQCie5R9kd2` | [Solscan](https://solscan.io/account/vaU6kP7iNEGkbmPkLmZfGwiGxd4Mob24QQCie5R9kd2) |
| **DFlow Spot Router** | Primary spot swap routing with 0% protocol fee and atomic platform fee | `DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH` | [Solscan](https://solscan.io/account/DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH) |
| **Jupiter v6 Router** | Spot swaps, limit orders, lending, Zap swap legs and agent trades | `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` | [Solscan](https://solscan.io/account/JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4) |
| **Squads Smart Account (SSA)** | User-owned vaults and on-chain `ProgramInteraction` policies for agents | `SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG` | [Solscan](https://solscan.io/account/SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG) |
| **Lighthouse** | On-chain output and balance assertions for agent mandates and futures collateral | `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95` | [Solscan](https://solscan.io/account/L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95) |
| **Phoenix Perpetuals** | On-chain perpetual futures markets, margin and safety stops | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | [Solscan](https://solscan.io/account/EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih) |
| **Phoenix Flight** | Builder-code order routing proxy for Phoenix Perpetuals | `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W` | [Solscan](https://solscan.io/account/F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W) |
| **pm-AMM** | Yes / No prediction markets, the day's ladder, bets between people, the floor of a perp | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | [Solscan](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y) |
| **Helius Privacy Rings (SPR)** | Shielded balances, private transfers, claim links and private payouts | `ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW` | [Solscan](https://solscan.io/account/ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW) |
| **Helius SPR Address Registry** | On-chain SPL/Token-2022 asset registry paired with Privacy Rings | `regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ` | [Solscan](https://solscan.io/account/regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ) |

## Ryntra public on-chain identities

All public fee, launch and KMS signer addresses live in a single source of truth:
[`lib/attribution/registry.ts`](lib/attribution/registry.ts) (also served live at `https://ryntra.io/api/stats/registry`).

| Role | Scope | Address | Verify |
|---|---|---|---|
| **Solana Fee Wallet** | Swap, memes, stocks, bots and API fees | `5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N` | [Solscan](https://solscan.io/account/5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N) |
| **Jupiter Referral Account** | Managed Jupiter `/order` referral fees | `F9pV233uBksW4U1BKiK7u9qShgXkwoR6F8MzU4FZYPUv` | [Solscan](https://solscan.io/account/F9pV233uBksW4U1BKiK7u9qShgXkwoR6F8MzU4FZYPUv) |
| **Launch Fee Claimer** | Squads multisig vault 0 claiming DBC partner fees | `22BZNVD9FuZPQvGwALBwhopSyxUCTuNNeTW1Lr1KsSvA` | [Solscan](https://solscan.io/account/22BZNVD9FuZPQvGwALBwhopSyxUCTuNNeTW1Lr1KsSvA) |
| **Launch Executor (KMS)** | Permissionless curve graduations & Micro fee-funded ladder | `9o6PpWvnkoxeGHvKddzV6UgfzVxqBPimT9Q619bWYow6` | [Solscan](https://solscan.io/account/9o6PpWvnkoxeGHvKddzV6UgfzVxqBPimT9Q619bWYow6) |
| **Launch Pool Payer (KMS)** | Pays pool creation rent (reimbursed atomically) | `7KUPNJRr6hmUDZXCL6AxJiHy4VYEVnEqwNkyJsbhbdKh` | [Solscan](https://solscan.io/account/7KUPNJRr6hmUDZXCL6AxJiHy4VYEVnEqwNkyJsbhbdKh) |
| **Agent Mandate Signer (KMS)** | Single signer named in user Squads mandate policies | `E1w1XFq33ft6rGz19qTSzKKNuFvChbrUCZuY47adMfLV` | [Solscan](https://solscan.io/account/E1w1XFq33ft6rGz19qTSzKKNuFvChbrUCZuY47adMfLV) |
| **Phoenix Flight Builder** | Builder identity for routed Phoenix perpetual orders | `AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN` | [Solscan](https://solscan.io/account/AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN) |
| **DBC Config — Classic** | Meteora DBC preset config (40 % creator share) | `B6gheJ5PL6tpE9V3vQGYA8wLqe3pcFh1fgKf4aPxZh1G` | [Solscan](https://solscan.io/account/B6gheJ5PL6tpE9V3vQGYA8wLqe3pcFh1fgKf4aPxZh1G) |
| **DBC Config — Protected** | Meteora DBC anti-sniper preset config | `33KU1WNMVAXLBuGF1EQAHqWFnrsDevofJnw4VAamiK2G` | [Solscan](https://solscan.io/account/33KU1WNMVAXLBuGF1EQAHqWFnrsDevofJnw4VAamiK2G) |
| **DBC Config — Community (JUP)** | Meteora DBC JUP-quoted preset config | `6PmbsMGNeFifnshbBYn2MC5mNhxexzfqVQceGJ2bv9qC` | [Solscan](https://solscan.io/account/6PmbsMGNeFifnshbBYn2MC5mNhxexzfqVQceGJ2bv9qC) |
| **DBC Config — Micro** | Meteora DBC Micro preset config | `6SwkHZqfYc77gwi6eKTw5atR7cn78deR73xGn88T7614` | [Solscan](https://solscan.io/account/6SwkHZqfYc77gwi6eKTw5atR7cn78deR73xGn88T7614) |

## Repository map

- **Terminal UI** — [`terminal/`](terminal), [`app/(terminal)/`](app/(terminal))
- **Versioned API** — [`app/api/v1/`](app/api/v1) (documented at [ryntra.io/developers](https://ryntra.io/developers))
- **Swap & routing engine** — [`lib/solana/dflow.ts`](lib/solana/dflow.ts), [`lib/core/solana-swap/`](lib/core/solana-swap), [`lib/core/venues/jupiter.ts`](lib/core/venues/jupiter.ts)
- **Meteora engine** — [`lib/core/venues/meteora-dlmm-pro/`](lib/core/venues/meteora-dlmm-pro), [`lib/core/venues/meteora-dbc/`](lib/core/venues/meteora-dbc), [`lib/core/venues/meteora-damm-v2/`](lib/core/venues/meteora-damm-v2), [`lib/liquidity/`](lib/liquidity), [`lib/pro-pools/`](lib/pro-pools)
- **Agents & mandates** — [`lib/sentence/`](lib/sentence), [`lib/mandate/`](lib/mandate), [`lib/agent-drive/`](lib/agent-drive), [`lib/scout/`](lib/scout), [`lib/care/`](lib/care)
- **Privacy (Helius SPR)** — [`lib/privacy/`](lib/privacy), [`app/api/v1/privacy/`](app/api/v1/privacy)
- **Perpetuals (Phoenix)** — [`lib/phoenix/`](lib/phoenix), [`terminal/futures/`](terminal/futures); a perp with a floor — [`terminal/futures/hedge/`](terminal/futures/hedge)
- **Predictions (pm-AMM)** — [`lib/predictions/pm-amm/`](lib/predictions/pm-amm), [`lib/predictions/shelf/`](lib/predictions/shelf), [`terminal/predict/`](terminal/predict)
- **Mobile (Android / Seeker)** — [`apps/mobile/`](apps/mobile)
- **Open-source kit (Apache-2.0)** — [ryntra-io/ryntra-solana-evidence](https://github.com/ryntra-io/ryntra-solana-evidence)

---

[README.md](README.md) · [LEARN.md](LEARN.md) · [METEORA.md](METEORA.md) · [SECURITY.md](SECURITY.md) · [ryntra.io/docs](https://ryntra.io/docs) · [ryntra.io/developers](https://ryntra.io/developers)
