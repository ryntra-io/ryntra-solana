/**
 * Fee policy — one policy in the core, carried by each venue's own mechanism.
 *
 * A trade belongs to one **flow**, read off its two sides; the flow names the
 * Ryntra fee and the lane it travels by. The table is configuration, not code
 * spread across routes: a protocol that changes its terms changes one row.
 *
 * Since 2026-12-01 the rates are Jupiter's own app's, pair for pair — Ryntra
 * never charges more than the venue's own app would (developers.jup.ag,
 * swap/order-and-execute «Fee breakdown», and each row measured on a keyless
 * `/order` quote the same day). The rates live in `FEE_RATES_BPS` alone.
 *
 * | Flow       | Fee      | Pair                                          | Lane       |
 * |------------|---------:|-----------------------------------------------|------------|
 * | MEME       | 0.50 %   | a new token on either side (first pool < 24 h) | `/build`   |
 * | TRENDING   | 0.10 %   | a token older than 24 h, verified or not      | `/build`   |
 * | MAJOR      | 0.10 %   | the majors otherwise (BTC, ETH, JUP sold…)    | `/build`   |
 * | SOL_DOLLAR | 0.02 %   | SOL ↔ a dollar                                | `/build`   |
 * | LST_DOLLAR | 0.05 %   | liquid-staked SOL ↔ a dollar                  | `/build`   |
 * | PEGGED     | 0        | SOL or liquid-staked SOL ↔ liquid-staked SOL  | `/build`   |
 * | STABLE     | 0        | a dollar ↔ a dollar                           | `/build`   |
 * | JUPITER    | 0        | SOL or a dollar into JUP, JLP or JupSOL        | `/build`   |
 * | XSTOCK     | 0.10 %   | an xStocks stock                              | `/build`   |
 * | BACKPACK   | 0.10 %   | a Backpack Securities stock                   | `/build`   |
 * | PRESTOCK   | 0.10 %   | a PreStocks private company                   | `/build`   |
 * | ONDO       | 0.10 %   | an Ondo stock — Jupiter's RFQ, `/order` only  | `/order`   |
 * | AS_NOW     | 0.10 %   | a side unread, another issuer's stock         | `/order`   |
 *
 * On `/order` Jupiter refuses a referral under 50 bps, so a flow whose lane is
 * `/order` carries no Ryntra fee there (DFlow, where it answers, carries the
 * rate whole): never more than Jupiter's own app.
 *
 * ## Which flow
 *
 * A side is a dollar (USDC, USDT, PYUSD, USDS, USDG), SOL, a liquid-staked SOL
 * (by mint, or by Jupiter's `lst` tag on a verified token), a Jupiter token (JUP,
 * JLP; JupSOL is both one and a liquid-staked SOL), another major (BTC, ETH), a
 * stock by its issuer's tag, or a token. A token is new — MEME — while its first
 * pool is younger than a day, and TRENDING after, verified or not. A new token
 * on either side makes the pair MEME, the highest row; then a stock decides; then
 * the pegged and dollar rows; then the riskier of two tokens. A side whose facts
 * could not be read makes the pair AS_NOW — never a guess at a higher fee.
 *
 * ## `/build`, `/order`, and which one wins
 *
 * `/build` (Metis only, ExactIn only) takes no fee of Jupiter's; Ryntra's fee
 * lands in its own fee wallet inside the same transaction. `/order` brings the
 * other engines too (DFlow, OKX; JupiterZ stays excluded on the signable path,
 * whose market-maker co-signature this lane does not implement), but keeps
 * 20 % of a referral fee and refuses a referral below 50 bps. So where a flow's lane is `/build`, both are asked
 * and `/order` wins only when its price, net of Jupiter's share, is better:
 * what the person receives plus what Ryntra keeps, in the output token,
 * compared between the two (`preferOrder`). With an equal fee rate that is
 * exactly «the RFQ beats the router by more than Jupiter's fifth».
 *
 * Pure and client-safe: no clock unless given, no network, no `process.env`.
 */

export const FEE_POLICY_VERSION = "3.0.0";

export const FEE_FLOWS = ["MEME", "TRENDING", "MAJOR", "SOL_DOLLAR", "LST_DOLLAR", "PEGGED", "STABLE", "JUPITER", "XSTOCK", "BACKPACK", "PRESTOCK", "ONDO", "AS_NOW"] as const;
export type FeeFlow = (typeof FEE_FLOWS)[number];

/** The lane a flow's fee travels by. */
export type FeeLane = "BUILD" | "ORDER";

export type FeeFlowRule = Readonly<{
  /** Ryntra's fee, basis points of the trade. */
  bps: number;
  lane: FeeLane;
  /** Whether `/order` may win over `/build` on price, net of Jupiter's share. */
  orderMayWin: boolean;
}>;

/**
 * The rates, basis points of the trade — Jupiter's own app's for the same pair (2026-12-01). They change here, and only
 * here: the table below, the agent's rates, every screen and document read them.
 */
export const FEE_RATES_BPS = Object.freeze({
  /** A token younger than a day on either side. */
  newToken: 50,
  /** Everything else: a token older than a day, a major, every stock. */
  standard: 10,
  /** SOL ↔ a dollar. */
  solDollar: 2,
  /** Liquid-staked SOL ↔ a dollar. */
  lstDollar: 5,
  /** Pegged pairs (SOL or liquid-staked SOL ↔ liquid-staked SOL, a dollar ↔ a dollar) and SOL or a dollar into a Jupiter token. */
  free: 0,
});

/** The table: each flow's rate and lane. */
export const FEE_POLICY_V2: Readonly<Record<FeeFlow, FeeFlowRule>> = Object.freeze({
  MEME: { bps: FEE_RATES_BPS.newToken, lane: "BUILD", orderMayWin: true },
  TRENDING: { bps: FEE_RATES_BPS.standard, lane: "BUILD", orderMayWin: true },
  MAJOR: { bps: FEE_RATES_BPS.standard, lane: "BUILD", orderMayWin: true },
  SOL_DOLLAR: { bps: FEE_RATES_BPS.solDollar, lane: "BUILD", orderMayWin: true },
  LST_DOLLAR: { bps: FEE_RATES_BPS.lstDollar, lane: "BUILD", orderMayWin: true },
  PEGGED: { bps: FEE_RATES_BPS.free, lane: "BUILD", orderMayWin: true },
  STABLE: { bps: FEE_RATES_BPS.free, lane: "BUILD", orderMayWin: true },
  JUPITER: { bps: FEE_RATES_BPS.free, lane: "BUILD", orderMayWin: true },
  XSTOCK: { bps: FEE_RATES_BPS.standard, lane: "BUILD", orderMayWin: true },
  /* Backpack's and PreStocks' tokens trade in pools Metis routes (measured on `/build` 2026-12-01): the whole fee is Ryntra's. */
  BACKPACK: { bps: FEE_RATES_BPS.standard, lane: "BUILD", orderMayWin: true },
  PRESTOCK: { bps: FEE_RATES_BPS.standard, lane: "BUILD", orderMayWin: true },
  /* Ondo's depth on Jupiter is JupiterZ's RFQ, against USDC — Metis's pools priced it about 10 % worse (2026-12-01): `/order`,
     where the rate is under Jupiter's referral minimum and Ryntra charges nothing. */
  ONDO: { bps: FEE_RATES_BPS.standard, lane: "ORDER", orderMayWin: false },
  AS_NOW: { bps: FEE_RATES_BPS.standard, lane: "ORDER", orderMayWin: false },
});

/** Jupiter's share of a referral fee on `/order`, in per cent. Documented. */
export const ORDER_REFERRAL_PROVIDER_PERCENT = 20;

/** A token whose first pool is younger than this is a new token, MEME — Jupiter's own «within 24 hours of token age». */
export const TRENDING_MIN_AGE_MS = 24 * 60 * 60 * 1000;

export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

/** Dollars on Solana — a pair of two of them pays no Ryntra fee. */
export const DOLLAR_MINTS: ReadonlySet<string> = new Set([
  USDC_MINT,
  USDT_MINT,
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
]);

export const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const JLP_MINT = "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4";
export const JUPSOL_MINT = "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v";

/** The majors by mint: SOL, BTC (cbBTC, WBTC), ETH, JUP. Liquid-staked SOL is known by `LST_MINTS` or Jupiter's `lst` tag. */
export const MAJOR_MINTS: ReadonlySet<string> = new Set([
  WRAPPED_SOL_MINT,
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // ETH (Wormhole)
  JUP_MINT,
]);

/** The tokens Jupiter's own app sells for nothing against SOL or a dollar: JUP, JLP and JupSOL. */
export const JUPITER_TOKEN_MINTS: ReadonlySet<string> = new Set([JUP_MINT, JLP_MINT, JUPSOL_MINT]);

/** Liquid-staked SOL known by its mint, so a busy catalogue never costs it its pegged rate; any other by Jupiter's `lst` tag. */
export const LST_MINTS: ReadonlySet<string> = new Set([
  JUPSOL_MINT,
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
]);

/**
 * The mints a fee may be taken in on `/build`: the fee wallet's three
 * canonical accounts. The attribution rule counts nothing else, so a fee in
 * another mint would be money no public counter could see.
 */
export const FEE_WALLET_FEE_MINTS = [WRAPPED_SOL_MINT, USDC_MINT, USDT_MINT] as const;

/** What the catalogue says of one side. Null fields are unread, never false. */
export type SideFacts = Readonly<{
  mint: string;
  verified: boolean;
  tags: readonly string[];
  /** ISO time of the first pool Jupiter knows for the mint. */
  firstPoolAt: string | null;
}>;

/**
 * One side's class. `SOL` is wrapped SOL; `LST` a liquid-staked SOL; `JUPITER` JUP or JLP and `JUPSOL` Jupiter's own
 * liquid-staked SOL — both a Jupiter token and a pegged one; `MAJOR` another major (BTC, ETH).
 */
export type SideClass =
  | "DOLLAR"
  | "SOL"
  | "LST"
  | "JUPSOL"
  | "JUPITER"
  | "MAJOR"
  | "TRENDING"
  | "MEME"
  | "XSTOCK"
  | "BACKPACK"
  | "ONDO"
  | "PRESTOCK"
  | "OTHER_STOCK"
  | "UNREAD";

const STOCK_TAGS = new Set(["stocks", "xstocks", "equities", "rwa", "prestocks", "pre-ipo", "ondo", "backpack", "commodities"]);

/** One side's class: by mint first (no read needed), then by the catalogue's facts. */
export function classifySide(mint: string, facts: SideFacts | null, nowMs: number): SideClass {
  if (DOLLAR_MINTS.has(mint)) return "DOLLAR";
  if (mint === WRAPPED_SOL_MINT) return "SOL";
  if (mint === JUPSOL_MINT) return "JUPSOL";
  if (JUPITER_TOKEN_MINTS.has(mint)) return "JUPITER";
  if (LST_MINTS.has(mint)) return "LST";
  if (MAJOR_MINTS.has(mint)) return "MAJOR";
  if (!facts || facts.mint !== mint) return "UNREAD";
  const tags = facts.tags;
  /* The issuer's tag names a stock — never a name or a symbol. */
  if (tags.includes("ondo")) return "ONDO";
  if (tags.includes("xstocks")) return "XSTOCK";
  if (tags.includes("prestocks")) return "PRESTOCK";
  if (tags.includes("backpack")) return "BACKPACK";
  if (tags.some((tag) => STOCK_TAGS.has(tag))) return "OTHER_STOCK";
  /* Jupiter's own `lst` and `major` tags count only on a token it verifies; any other is a token by its age. */
  if (facts.verified && tags.includes("lst")) return "LST";
  if (facts.verified && tags.includes("major")) return "MAJOR";
  if (facts.firstPoolAt === null) return "UNREAD";
  const born = Date.parse(facts.firstPoolAt);
  if (!Number.isFinite(born)) return "UNREAD";
  return nowMs - born >= TRENDING_MIN_AGE_MS ? "TRENDING" : "MEME";
}

const STOCK_CLASSES: ReadonlySet<SideClass> = new Set(["XSTOCK", "BACKPACK", "ONDO", "PRESTOCK", "OTHER_STOCK"]);
/** SOL and liquid-staked SOL: Jupiter's pegged assets among themselves. */
const SOL_PEGGED: ReadonlySet<SideClass> = new Set(["SOL", "LST", "JUPSOL"]);
const LIQUID_STAKED: ReadonlySet<SideClass> = new Set(["LST", "JUPSOL"]);

/**
 * The pair's flow from its two sides' classes — Jupiter's own app's rows, in its order: a new token decides first (the
 * highest row); then a stock; then the pairs Jupiter's app charges less or nothing on; then the riskier token; the rest
 * is a major's.
 */
export function flowOfSides(input: SideClass, output: SideClass): FeeFlow {
  const sides = [input, output];
  if (sides.includes("MEME")) return "MEME";
  if (sides.includes("UNREAD")) return "AS_NOW";
  /* A stock decides the pair, whatever pays for it. Two different issuers' stocks against each other are not a flow of the table. */
  const stocks = sides.filter((side) => STOCK_CLASSES.has(side));
  if (stocks.length > 0) {
    if (stocks.length === 2 && stocks[0] !== stocks[1]) return "AS_NOW";
    return stocks[0] === "OTHER_STOCK" ? "AS_NOW" : (stocks[0] as FeeFlow);
  }
  /* SOL or a dollar into JUP, JLP or JupSOL — Jupiter's own tokens bought. */
  if ((input === "SOL" || input === "DOLLAR") && (output === "JUPITER" || output === "JUPSOL")) return "JUPITER";
  if (input === "DOLLAR" && output === "DOLLAR") return "STABLE";
  if (SOL_PEGGED.has(input) && SOL_PEGGED.has(output) && (LIQUID_STAKED.has(input) || LIQUID_STAKED.has(output))) return "PEGGED";
  if (sides.includes("DOLLAR") && sides.includes("SOL")) return "SOL_DOLLAR";
  if (sides.includes("DOLLAR") && sides.some((side) => LIQUID_STAKED.has(side))) return "LST_DOLLAR";
  if (sides.includes("TRENDING")) return "TRENDING";
  return "MAJOR";
}

export function classifyPair(
  args: Readonly<{ inputMint: string; outputMint: string; input: SideFacts | null; output: SideFacts | null; nowMs: number }>,
): FeeFlow {
  return flowOfSides(classifySide(args.inputMint, args.input, args.nowMs), classifySide(args.outputMint, args.output, args.nowMs));
}

/** The product whose fee wallet and figures a flow belongs to. */
export function productOfFlow(flow: FeeFlow): "swap" | "memes" | "stocks" {
  if (flow === "MEME") return "memes";
  if (flow === "XSTOCK" || flow === "BACKPACK" || flow === "ONDO" || flow === "PRESTOCK") return "stocks";
  return "swap";
}

/**
 * The side a `/build` fee is taken from. The input when it is one of the fee
 * wallet's mints — then the fee is exact before the signature, a share of the
 * amount the person typed — else the output when it is one, else none: a pair
 * of two other tokens cannot carry a fee the fee wallet would count.
 */
export function buildFeeSide(inputMint: string, outputMint: string): Readonly<{ side: "INPUT" | "OUTPUT"; mint: string }> | null {
  const canonical = (mint: string) => (FEE_WALLET_FEE_MINTS as readonly string[]).includes(mint);
  if (canonical(inputMint)) return { side: "INPUT", mint: inputMint };
  if (canonical(outputMint)) return { side: "OUTPUT", mint: outputMint };
  return null;
}

/**
 * The exact fee on the input side of a `/build` swap: Jupiter's program takes
 * `floor(amount × bps / 10 000)` of the amount (verified by simulation against
 * the fee account, 2026-10-05: 12 345 678 × 25 bps → 30 864).
 */
export function inputSideFeeRaw(amountRaw: string, bps: number): string {
  return ((BigInt(amountRaw) * BigInt(bps)) / 10_000n).toString();
}

/**
 * A rate less a discount of `discountBps` of it, rounded down to a whole basis
 * point — in the person's favour: 100 → 90, 50 → 45, 25 → 22 at 10 %. The
 * partner programme's discount for a brought friend (`./referee-discount.ts`).
 *
 * One rule on every venue: the discount never takes a rate under the venue's
 * smallest fee (`minimumBps` — one basis point unless the venue names more).
 * Where the discounted rate would fall under it, the discount is not possible
 * there and the rate stays the table's: never a trade made free by a discount,
 * never a discount the order does not carry.
 */
export function discountedFeeBps(bps: number, discountBps: number, minimumBps = 1): number {
  if (bps <= 0 || discountBps <= 0) return Math.max(0, bps);
  const off = Math.min(discountBps, 10_000);
  const discounted = Math.floor((bps * (10_000 - off)) / 10_000);
  return discounted >= Math.max(1, minimumBps) ? discounted : bps;
}

/** The `/order` referral this flow asks for, or none: Jupiter refuses a referral below its minimum. */
export function orderReferralBps(flow: FeeFlow, minimumBps: number): number | null {
  const bps = FEE_POLICY_V2[flow].bps;
  return bps >= minimumBps ? bps : null;
}

/**
 * What one candidate is worth, in raw units of the output token: what the
 * person receives, plus what Ryntra keeps of its fee, the fee sized against
 * the trade's gross output. A referral on `/order` keeps 80 % of the fee for
 * Ryntra; `/build` keeps all of it; no fee keeps nothing.
 */
export function candidateValueRaw(outputRaw: string, feeBps: number, ryntraKeepsPercent: number): bigint {
  const out = BigInt(outputRaw);
  if (feeBps <= 0 || ryntraKeepsPercent <= 0) return out;
  /* gross = out × 10 000 / (10 000 − bps); fee = gross − out; kept = fee × keeps / 100. */
  const gross = (out * 10_000n) / BigInt(10_000 - feeBps);
  return out + ((gross - out) * BigInt(ryntraKeepsPercent)) / 100n;
}

/** Whether `/order` wins over `/build`: its price, net of Jupiter's share, is better. Ties stay on `/build`. */
export function preferOrder(
  build: Readonly<{ outputRaw: string; feeBps: number }>,
  order: Readonly<{ outputRaw: string; feeBps: number; referral: boolean }>,
): boolean {
  const buildValue = candidateValueRaw(build.outputRaw, build.feeBps, 100);
  const orderValue = candidateValueRaw(order.outputRaw, order.referral ? order.feeBps : 0, order.referral ? 100 - ORDER_REFERRAL_PROVIDER_PERCENT : 0);
  return orderValue > buildValue;
}
