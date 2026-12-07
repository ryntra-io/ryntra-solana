/**
 * A pari on pm-AMM — the program's Bet Vault v2 — as Ryntra reads and builds it: the bytes that name each of its eight
 * instructions and its two accounts, and the program's own bounds.
 *
 * A pari is a `BetVault`: people stake «Yes» and «No» before the commit phase ends, the stakes set the odds, and at
 * launch a part of the bank becomes the liquidity of an ordinary pm-AMM market whose authority is the vault's own PDA.
 * The winners split everything the vault holds after the result, pro-rata to their stakes; a vault that can never
 * launch refunds every stake 1:1; a market whose resolver stays silent past the grace is voided and every stake is
 * refunded pro-rata.
 *
 * Source: `sparkfun-labs/pm-amm` at `d5b407b6` — `idl/pm_amm.json` (the part about the vault is copied to
 * `../fixtures/bet-vault-idl.json`), `anchor/programs/pm_amm/src/instructions/bet/*.rs`, `state.rs`. The same build runs
 * on mainnet and devnet since 23.09.2026 (program `GV1F…N16y`, `../constants.ts`).
 */

/** `sha256("global:<name>")[0..8]` of each bet instruction; pinned here and proven against the IDL in the tests. */
export const BET_IX = {
  initializeBetVault: [50, 239, 133, 55, 197, 177, 13, 206],
  betCommit: [235, 172, 63, 85, 225, 13, 148, 42],
  launchBetVault: [57, 68, 247, 163, 22, 165, 60, 200],
  resolveBetVault: [87, 30, 92, 24, 68, 181, 99, 230],
  settleBetVault: [65, 23, 212, 137, 78, 241, 94, 127],
  claimBet: [60, 61, 185, 215, 180, 119, 174, 126],
  refundBet: [209, 182, 226, 96, 55, 121, 83, 183],
  voidBetVault: [166, 7, 212, 72, 200, 96, 93, 150],
} as const satisfies Record<string, readonly number[]>;

/** `sha256("account:BetVault")[0..8]`, and the account's size — it is never closed. */
export const BET_VAULT_DISCRIMINATOR = [103, 78, 21, 234, 18, 250, 230, 209] as const;
export const BET_VAULT_SIZE = 607;
/** `sha256("account:BetPosition")[0..8]`, and the account's size — closed by a claim or a refund, its rent back to its owner. */
export const BET_POSITION_DISCRIMINATOR = [29, 52, 8, 132, 175, 149, 65, 0] as const;
export const BET_POSITION_SIZE = 105;

/** The seeds of the vault's and a position's PDAs. */
export const BET_VAULT_SEED = "bet_vault";
export const BET_POSITION_SEED = "bet_position";

/* ------------------------------------------------------------------ the program's own bounds (state.rs) */

/** The smallest stake, raw units of the collateral — the same figure whatever the coin's decimals (1 USDC). */
export const MIN_COMMIT_RAW = 1_000_000n;
/** The commit phase: 1 minute … 7 days from the creation. */
export const MIN_COMMIT_SECONDS = 60;
export const MAX_COMMIT_SECONDS = 7 * 24 * 60 * 60;
/** The market: 5 minutes … 30 days after the commit phase ends. */
export const MIN_BET_MARKET_SECONDS = 300;
export const MAX_BET_MARKET_SECONDS = 30 * 24 * 60 * 60;
/** How long past the market's end a silent resolver keeps the vault from being voided; 0 is read by the program as 7 days. */
export const MIN_VOID_GRACE_SECONDS = 300;
export const MAX_VOID_GRACE_SECONDS = 30 * 24 * 60 * 60;
export const DEFAULT_VOID_GRACE_SECONDS = 7 * 24 * 60 * 60;
/** At most eight wallets may be invited; none — anyone may stake. */
export const MAX_ALLOWLIST = 8;
/** The launch needs the market to have more than this left; refunds open once it has no more. */
export const LAUNCH_ROOM_SECONDS = 300;
/** A vault's name is the market's question, 1…64 bytes of UTF-8. */
export const MAX_BET_NAME_BYTES = 64;
/** The stake odds a market may open at, basis points of «Yes». */
export const MIN_ODDS_BPS = 100;
export const MAX_ODDS_BPS = 9_900;
/** The part of the bank that becomes liquidity at launch, before the program caps it at the favourite's share. */
export const MAX_LP_BPS = 10_000;
/**
 * Ryntra's choice of that part: half. Under the program's cap a winner never gets less than their stake at any odds, and
 * this is the program's authors' default too.
 */
export const DEFAULT_LP_BPS = 5_000;

/** The vault's winning side as the program stores it. */
export const WINNING_SIDE = { none: 0, yes: 1, no: 2 } as const;

/* ------------------------------------------------------------------ rent and compute */

/**
 * What a launch's new accounts cost in rent, lamports — the market (443 B), its two mints (82 B), its vault (165 B),
 * the vault's LP position (145 B) and the two Metaplex metadata records, the same set a market's creation opens
 * (`CREATION_RENT_LAMPORTS`, mainnet simulation of 02.12.2026). The wallet that launches pays it; it is not returned.
 */
export const LAUNCH_RENT_LAMPORTS = 35_377_160;
/**
 * What a creator puts aside for Ryntra's judge to launch the market: the launch's rent, the network's fee for one
 * signature and the priority fee's ceiling. On the mainnet copy a launch spent 35 429 206 of it; the rest stays with the
 * judge and pays the result's network fee.
 */
export const LAUNCH_PREPAY_LAMPORTS = 35_377_160 + 5_000 + 300_000;
/**
 * Ryntra's judge by its public address: the resolver of a pari on a price, and the wallet that launches it on the
 * creator's prepaid rent. The key itself lives in KMS; here only its address.
 */
export const PARI_JUDGE_ENV = "RYNTRA_PARI_JUDGE";
/**
 * What opening a pari costs in rent, lamports: the vault (607 B, 3 733 800) and its collateral account (165 B,
 * 1 488 440), at mainnet's rent of 02.12.2026 — 5 080 lamports a byte, one year exempt — and so on the mainnet copy.
 * Not returned.
 */
export const OPEN_RENT_LAMPORTS = 5_222_240;
/** A position's rent (105 B), lamports, at the same rent: paid by the first stake of a wallet, back on a claim or a refund. */
export const POSITION_RENT_LAMPORTS = 1_183_640;

/**
 * What a build asks for when a simulation cannot measure it, compute units — measured on the mainnet copy with room on
 * top. The launch is heavy: fixed-point maths and two Metaplex calls.
 */
export const BET_UNITS_FALLBACK = { open: 200_000, commit: 100_000, launch: 1_200_000, resolve: 120_000, claim: 250_000, refund: 80_000, void: 250_000 } as const;

/* ------------------------------------------------------------------ words the person reads */

/** The pari's risks, each one line, beside the button that asks the wallet (EN and UK). */
export const PARI_RISK = {
  en: "A stake cannot be taken back before the result; a one-sided pari does not start; the protocol is unaudited.",
  uk: "Ставку не забрати до результату; однобоке парі не стартує; протокол без аудиту.",
} as const;

/** What an outside trader on a voided pari's market is told before signing a trade there (EN and UK). */
export const VOID_TRADER_RISK = {
  en: "If the pari is voided, a single side's tokens pay nothing.",
  uk: "Якщо парі скасують, токени одного боку не платять нічого.",
} as const;
