/**
 * pm-AMM on Solana, as Ryntra reads and builds it: the program, its fixed accounts, the bytes that name each
 * instruction, and the one sentence a person reads before signing.
 *
 * pm-AMM (MIT, `sparkfun-labs/pm-amm`) is one Anchor program that prices a «Yes / No» market on the Paradigm pm-AMM
 * curve. A market holds collateral (USDC on mainnet) in its own vault and mints two SPL tokens, YES and NO, to the
 * people who buy them; after the market's end its creator names the winning side, and each winning token pays one unit
 * of collateral. Nothing here is read from the program's SDK: the adapter encodes the few instructions it uses itself,
 * so every byte a wallet is shown is a byte this module wrote and can check.
 *
 * Source: the program as deployed on mainnet (`.so` of 15.10.2026, same as devnet), its IDL
 * (`packages/sdk/src/idl/pm_amm.json`) and `doc/api-reference.md` of the repository at `d5b407b6`.
 */

/** The pm-AMM program — the same id on mainnet and devnet. */
export const PM_AMM_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";

/** USDC on mainnet: the collateral of every pm-AMM market there to date. */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** The protocol's own wallet: half of every swap fee. Compiled into the program; off the curve, so its ATA is derived with `allowOwnerOffCurve`. */
export const PROTOCOL_DAO = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";

/** The program's swap fee on the collateral leg of a buy or a sell, basis points: 2 %. Half to the protocol, half to the market's creator. */
export const SWAP_FEE_BPS = 200;

/**
 * Ryntra's creator wallet: the authority of every market Ryntra creates, and so the receiver of the creator's half of
 * the fee. A public address only; the key stays in the creator's own wallet and never reaches a server. The environment can name a
 * dedicated creator wallet; without one it is Ryntra's fee wallet.
 */
export const PM_AMM_CREATOR_ENV = "RYNTRA_PMAMM_CREATOR";
export const DEFAULT_PM_AMM_CREATOR = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";

/**
 * Emergency switch only: `RYNTRA_PMAMM=closed` stops new risk — a buy, a new market, added liquidity — and hides the
 * list. A person's way out is never stopped: selling, claiming, withdrawing liquidity, residuals, redeeming a pair,
 * naming a result and collecting keep working. Open is the default.
 */
export const PM_AMM_SWITCH_ENV = "RYNTRA_PMAMM";

/* ------------------------------------------------------------------ programs the bytes may name */

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const METAPLEX_PROGRAM_ID = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SYSVAR_RENT_ID = "SysvarRent111111111111111111111111111111111";

/**
 * Ryntra's mark: the memo a pm-AMM transaction Ryntra builds for a wallet carries when it has no memo of Ryntra's own
 * already — a trade, a claim, liquidity added or withdrawn, a pair redeemed, a result named, a stake. The program
 * ignores it and it moves nothing; it lets anyone count, from the chain alone, what was done through Ryntra. A
 * creation that carries its rule (`creationMemo`) and a pari opened with its rule (`ryntra:pari:1|…`, `ryntra:call:1|…`)
 * are marked by that memo already.
 */
export const RYNTRA_MARK = "ryntra:via:1";

/* ------------------------------------------------------------------ the program's instructions (Anchor discriminators) */

/** `sha256("global:<name>")[0..8]` of each instruction the adapter builds; pinned here and proven in the tests. */
export const IX = {
  swap: [248, 198, 158, 145, 225, 117, 135, 200],
  claimWinnings: [161, 215, 24, 59, 14, 236, 242, 221],
  initializeMarket: [35, 35, 189, 193, 155, 48, 170, 203],
  depositLiquidity: [245, 99, 59, 25, 151, 71, 233, 249],
  resolveMarket: [155, 23, 80, 173, 46, 74, 23, 239],
  claimLpResiduals: [245, 137, 197, 230, 204, 93, 183, 28],
  withdrawLiquidity: [149, 158, 33, 185, 47, 243, 253, 31],
  redeemPair: [157, 102, 125, 192, 31, 48, 165, 114],
  resolveGroupLeg: [177, 186, 101, 235, 171, 48, 122, 23],
} as const satisfies Record<string, readonly number[]>;

/** `sha256("account:Market")[0..8]`. */
export const MARKET_DISCRIMINATOR = [219, 190, 213, 55, 0, 227, 198, 154] as const;
/** The size of a `Market` account in the current layout; older layouts are smaller and are skipped. */
export const MARKET_ACCOUNT_SIZE = 443;
/** `sha256("account:GroupMarket")[0..8]`, and the account's size: a multi-outcome event of up to 32 legs. */
export const GROUP_DISCRIMINATOR = [64, 120, 105, 242, 92, 182, 3, 113] as const;
export const GROUP_ACCOUNT_SIZE = 1_188;
export const MAX_GROUP_LEGS = 32;

/** The order of `SwapDirection` in the program's enum. */
export const SWAP_DIRECTION = { UsdcToYes: 0, UsdcToNo: 1, YesToUsdc: 2, NoToUsdc: 3, YesToNo: 4, NoToYes: 5 } as const;
/** The order of `Side` in the program's enum. */
export const SIDE = { Yes: 0, No: 1 } as const;

/* ------------------------------------------------------------------ the program's own bounds */

/** A market lives at least five minutes past its creation, and at most fifty years. */
export const MIN_MARKET_SECONDS = 300;
export const MAX_MARKET_SECONDS = 50 * 365 * 24 * 60 * 60;
/** The smallest deposit of liquidity the program takes, raw units of the collateral (0.001 USDC). */
export const MIN_DEPOSIT_RAW = 1_000n;
/** The seconds a creation's bytes may take from the build to the chain; a market's end is asked this far past the program's minimum. */
export const CREATION_ROOM_SECONDS = 120;
/**
 * What a new market's accounts cost in rent, lamports: the market, its two mints, its vault, the two Metaplex metadata
 * accounts and the creator's LP position (mainnet simulation of 02.12.2026). Said to a creator who is short of SOL.
 */
export const CREATION_RENT_LAMPORTS = 35_377_160;
/** A market's opening price of «Yes», basis points: 1 % … 99 %. */
export const MIN_INITIAL_PRICE_BPS = 100;
export const MAX_INITIAL_PRICE_BPS = 9_900;
/** A market's name is its question, 1…64 bytes of UTF-8. */
export const MAX_NAME_BYTES = 64;
/**
 * A question longer than the name's 64 bytes is cut there, on a letter, with this mark; the whole question rides in
 * the creation's memo beside the rule and the source.
 */
export const QUESTION_CUT = "…";
/**
 * The letters a question may have: what one creation's memo holds with room left for a rule — 150 Cyrillic letters
 * are about 300 bytes of the 424 the transaction leaves beside the creation. The network's size, said in letters.
 */
export const MAX_QUESTION_LETTERS = 150;

/* ------------------------------------------------------------------ compute */

/** The program's heavy paths (swap, market creation) ask for up to 1.4 M units; the limit is set from simulation. */
export const MAX_UNITS = 1_400_000;
/**
 * What a build asks for when a simulation cannot measure it — measured on the program as deployed (fork of 01.12.2026:
 * create 720 k, swap 466–626 k with two accounts opened, claim 20 k, collect 70 k, resolve 9–16 k; mainnet simulation
 * of 02.12.2026: a creation opened away from 50 % 830 k, a deposit 330–670 k, a withdrawal 24 k, residuals 16 k, a
 * pair redeemed 17 k, each account opened 14–27 k), with room on top.
 */
export const UNITS_FALLBACK = { swap: 900_000, claim: 100_000, create: 1_200_000, resolve: 50_000, collect: 200_000, add: 900_000, withdraw: 150_000, residuals: 150_000, redeem: 100_000 } as const;
/** The priority price a build carries, micro-lamports per unit, and its ceiling over the whole limit: 0.0003 SOL. */
export const PRIORITY_MICRO_LAMPORTS = 50_000;
export const PRIORITY_FEE_CEILING_LAMPORTS = 300_000;

/* ------------------------------------------------------------------ words the person reads */

/** The protocol's risk, one line, beside the button that asks the wallet (EN and UK). */
export const PM_AMM_RISK = {
  en: "Unaudited protocol; the market's creator decides the result.",
  uk: "Протокол без аудиту; результат вирішує творець ринку.",
} as const;

/** The provider's name on the shelf. */
export const PM_AMM_VENUE = "pm-amm";
export const PM_AMM_LABEL = "pm-AMM";
