/**
 * Jupiter's Prediction Market API as the «Predictions» shelf reads and checks it.
 *
 * The API (beta, `api.jup.ag/prediction/v1`) lists events and their binary «Yes / No» markets — today Polymarket's,
 * filled by Jupiter's keepers — and builds unsigned Solana transactions: a buy or a sell creates an order account the
 * keepers fill, a claim pays a winning position $1 per contract from Jupiter's vault. The person's wallet signs; the
 * position is an account of Jupiter's program under the person's key.
 *
 * Every address and instruction tag below was read from mainnet transactions of the program on 01.12.2026
 * (`fixtures/mainnet-transactions.json`) and from the API's reference (`developers.jup.ag/docs/prediction`). The byte
 * check (`check.ts`) refuses anything else.
 */

export const JUPITER_PREDICTION_API = "https://api.jup.ag/prediction/v1";

/** Jupiter's prediction program: the owner of its vault, orders and positions. */
export const JUPITER_PREDICTION_PROGRAM = "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp";

/** The key Jupiter co-signs every order with: a read-only signer, never the fee payer, never writable. */
export const JUPITER_PREDICTION_COSIGNER = "AJooF3xRkSx1PUC5Y9dNZHy9LMHcx5xKhPxj4iW4jepf";

/** The vault's authority: the account every order names and every payout leaves from. */
export const JUPITER_PREDICTION_VAULT = "2y9Ad2GD7gwiMkkMu4bBK5216Pv9YJsBkSHAGwN3rBuJ";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";

/** The coins an order may be paid in, and its payout paid out in; both six decimals, $1 a unit. */
export const PAY_MINTS: Readonly<Record<string, Readonly<{ symbol: string; decimals: number }>>> = {
  [USDC_MINT]: { symbol: "USDC", decimals: 6 },
  [JUPUSD_MINT]: { symbol: "JupUSD", decimals: 6 },
};

/** The protocol's own smallest order: $5 (`400 Minimum order is $5`). Jupiter's, never Ryntra's. */
export const JUPITER_MINIMUM_RAW = 5_000_000n;

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/** The programs a person's prediction transaction may call at its top level — nothing else. */
export const ALLOWED_PROGRAMS: ReadonlySet<string> = new Set([JUPITER_PREDICTION_PROGRAM, COMPUTE_BUDGET_PROGRAM, ASSOCIATED_TOKEN_PROGRAM]);

/** Anchor tags (`sha256("global:<name>")[0..8]`) of the two instructions a person's transaction may carry. */
export const CREATE_ORDER_TAG = "96ed113d3bc07c34";
export const CLAIM_PAYOUT_TAG = "8dcd63cb8ee757e2";

/**
 * The priority a transaction may ask the person to pay above the base fee, at most, lamports over its whole compute
 * limit: the ceiling every Ryntra build keeps (`lib/solana/jupiter-build.ts`).
 */
export const PRIORITY_CEILING_LAMPORTS = 300_000n;

/**
 * SOL an order may take from the person besides the network fee, at most: the rent of the order account, its escrow
 * and a new position (measured 01.12: 2 667 000 + 1 488 440 + 1 686 560 lamports), with room. Rent comes back when
 * the keepers close the order; it is never a fee.
 */
export const ORDER_RENT_CEILING_LAMPORTS = 8_000_000n;

/**
 * The most of a buy's deposit a fee shown on its ticket may be, basis points: 10 %. Jupiter's own fee table tops out at
 * 7 % of a trade's cost (a contract near $0.01), and fifteen real buys read from mainnet on 01.12.2026 left 2.1–5.4 %
 * of their deposit for it. A bound on what an answer may claim, never a limit on what a person may trade.
 */
export const FEE_CEILING_BPS = 1_000n;

/**
 * How far short of a buy's deposit its contracts at the limit price and its fee may fall, basis points: 1 %. Jupiter
 * rounds the contracts down to 0.01 and sizes them so that they and the fee use up the deposit: in nine real buys
 * read from mainnet with their fills, contracts × limit and the fee the fill then paid came within 0.2 % of the
 * deposit. Anything further is contracts the deposit paid for and the order does not ask for.
 */
export const MIN_OUT_TOLERANCE_BPS = 100n;

/**
 * The floor Jupiter itself builds into every sell, basis points under the price selling fetches now: 25 %. Closing a
 * position takes no slippage of the person's (`DELETE /positions/{position}` reads only the owner), so the bytes of an
 * honest sell always carry this floor — read from real sells on mainnet, whose floors stood at 75–77 % of the price
 * they then filled at. A sell is a person's way out: its floor is held to the wider of this and the person's own
 * slippage, and the ticket says the least the sell pays before the wallet opens.
 */
export const JUPITER_SELL_FLOOR_BPS = 2_500;

/** The slippage a ticket uses when the person names none, basis points. The person may set any other. */
export const DEFAULT_SLIPPAGE_BPS = 500;

/** How long a ticket's bytes may still be signed after the server built them. */
export const SIGNABLE_MS = 45_000;

/** The protocol's risk, one line beside the button that asks the wallet. */
export const JUPITER_RISK = {
  en: "Filled by Jupiter on Polymarket; a market resolves by its own rules.",
  uk: "Виконує Jupiter на Polymarket; ринок вирішується за його правилами.",
} as const;

export const JUPITER_PROVIDER_ID = "jupiter";
export const JUPITER_LABEL = "Jupiter";
