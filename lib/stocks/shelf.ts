/**
 * The beginner's shelf of companies — «Простий»'s Markets and Home.
 *
 * **One company, one card.** The stock universe lists every confirmed
 * representation — Apple as xStocks' AAPLx, as Backpack's, as Ondo's — which
 * is what «Профі»'s screener is for. A person who wants «частинку Apple»
 * wants Apple: the shelf groups the representations of one underlying (the
 * grouping rule of `underlying-group.ts`, never merely one company name) and
 * shows the one it would buy by default — the most liquid representation
 * the issuer confirms in its own catalogue, else the most liquid one the
 * venue verifies. Comparing representations stays in «Профі».
 *
 * **Who is on the shelf.** An issuer whose listed-equity instruments are put
 * in front of people: xStocks, Backpack, and Ondo. Where multiple issuers list
 * the same company, issuer-catalogue confirmation beats tag-only and deeper
 * liquidity wins. A representation that is halted, not offered for purchase or
 * has no price is not a default either — a card is something a person can buy
 * now.
 *
 * **The order is neutral and published:** the company's trading volume over
 * the last twenty-four hours across its representations, the same for every
 * person: no «топ-3», no ranking by anyone's opinion.
 *
 * **Private companies** (pre-IPO) are a shelf of their own, «для досвідчених»,
 * and come through PreStocks only: each of its tokens is a card that says
 * «Це не акція» and one honest number — the token's price against
 * PreStocks' own valuation, with the time that valuation was read.
 *
 * Pure: rows in, cards out. The names are the issuer's own, with the legal
 * form taken off («Applied Materials, Inc.» → «Applied Materials») and two
 * index funds named by the index they track, because the issuer's short name
 * for them («SP500», «Nasdaq») reads as something else.
 */

import type { KnownStock } from "./known-stocks.ts";
import { listedCompanyFor } from "./company-listings.ts";
import type { StockIssuerId } from "./representations.ts";
import { sameUnderlying } from "./underlying-group.ts";
import type { StockRow, StockUniverse } from "./universe.server.ts";

/** The issuers whose instruments are offered on the shelf (xStocks, Backpack, Ondo). */
export const SHELF_ISSUERS: ReadonlySet<StockIssuerId> = new Set(["xstocks", "backpack", "ondo"]);

/** The one issuer of the private shelf. */
export const PRIVATE_SHELF_ISSUERS: ReadonlySet<StockIssuerId> = new Set(["prestocks"]);

/** Cards on Home's «Популярні компанії». */
export const POPULAR_COUNT = 8;

/**
 * The same list beside Home's right column on a wide desk: three rows of four
 * rather than two, so the main column is not the shorter one. Narrower, the
 * first `POPULAR_COUNT` stand.
 */
export const POPULAR_WIDE_COUNT = 12;

export type ShelfCard = Readonly<{
  /** The company as a person names it. */
  name: string;
  /** The token the card opens and would buy — the address of its page, never a title. */
  ticker: string;
  mint: string;
  icon: string | null;
  /** Per token as the wallet shows it, USD — the price a person pays. */
  price: number;
  change24h: number | null;
  /** The company's trading over the last day, USD — the shelf's order. */
  volume24h: number;
  issuer: StockIssuerId;
  /**
   * The issuer's own catalogue names the token, not only the venue's tag (`issuerConfirmation`): the stocks the agent's
   * engine puts a person's money behind (`isShelfStock`). A card only the tag vouches for is shown and can be swapped,
   * but a bot does not buy it — so the bot's form offers only these.
   */
  catalogued: boolean;
  /** A private company's token against the issuer's own valuation of it, per cent (the row's `markPremiumPct`); absent on a listed company's card. */
  premiumPct?: number | null;
  /** When the issuer's valuation behind `premiumPct` was read. */
  premiumAt?: string | null;
}>;

export type CompanyShelf = Readonly<{
  companies: readonly ShelfCard[];
  privateCompanies: readonly ShelfCard[];
  /** When the market was read. */
  fetchedAt: string;
}>;

/** Index funds whose issuer name says something other than the index. */
const INDEX_NAMES: Readonly<Record<string, string>> = {
  SPY: "S&P 500",
  QQQ: "Nasdaq 100",
};

const COMMON_STOCK = /\s+common stock$/i;
const LEADING_THE = /^the\s+/i;
const LEGAL_FORM = /,?\s+(inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|llc|plc|n\.v\.|s\.a\.)$/i;
const TRAILING_AND = /\s+(and|&)$/i;

/**
 * A company's name as a person reads it: the issuer's own words with the
 * legal form and the share class's boilerplate taken off. Never shorter than
 * a word — a name that would vanish is kept as the issuer wrote it.
 */
export function companyDisplayName(name: string, underlyingSymbol: string | null = null): string {
  const alias = underlyingSymbol ? INDEX_NAMES[underlyingSymbol.toUpperCase()] : undefined;
  if (alias) return alias;
  let out = name.trim().replace(COMMON_STOCK, "").replace(LEADING_THE, "");
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(LEGAL_FORM, "").replace(TRAILING_AND, "").trim();
    if (next === out) break;
    out = next;
  }
  return out.length > 0 ? out : name.trim();
}

/** A wallet's token name → the company, for a holding the shelf does not list («Apple xStock» → «Apple»). */
export function companyFromTokenName(tokenName: string): string {
  const stripped = tokenName
    .replace(/\s*xStock$/i, "")
    .replace(/\s*[-–·]?\s*(Backpack Securities|PreStocks|\(Ondo Tokenized\)|Ondo Global Markets|Ondo|xStocks?)$/i, "")
    .trim();
  return companyDisplayName(stripped.length > 0 ? stripped : tokenName);
}

const positive = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** A representation a beginner can be shown and can buy now. */
export function isShelfCandidate(row: StockRow): boolean {
  return (
    SHELF_ISSUERS.has(row.representation.issuer.id) &&
    row.representation.tradingHalted !== true &&
    row.lifecycle?.tradable !== false &&
    positive(row.market.priceUsd)
  );
}

const liquidity = (row: StockRow): number => row.market.liquidityUsd ?? 0;
const volume = (row: StockRow): number => (positive(row.market.volume24hUsd) ? row.market.volume24hUsd : 0);

/** The representation the card stands for: the issuer's catalogue before the venue's tag, then the deepest pool. */
function defaultOf(group: readonly StockRow[]): StockRow | null {
  const candidates = group.filter(isShelfCandidate);
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const confirmed = Number(b.representation.issuerConfirmation === "issuer-catalogue") - Number(a.representation.issuerConfirmation === "issuer-catalogue");
    return confirmed !== 0 ? confirmed : liquidity(b) - liquidity(a);
  })[0];
}

function cardOf(row: StockRow, dayVolume: number, name: string): ShelfCard {
  return {
    name,
    ticker: row.representation.symbol,
    mint: row.representation.mint,
    icon: row.market.icon,
    price: row.market.priceUsd as number,
    change24h: typeof row.market.change24hPct === "number" && Number.isFinite(row.market.change24hPct) ? Math.round(row.market.change24hPct * 100) / 100 : null,
    volume24h: Math.round(dayVolume),
    issuer: row.representation.issuer.id,
    catalogued: row.representation.issuerConfirmation === "issuer-catalogue",
  };
}

/** The listed companies, one card each, by the day's volume. */
export function shelfCompanies(rows: readonly StockRow[]): ShelfCard[] {
  const listed = rows.filter((row) => (row.representation.instrument?.class ?? "listed-equity") === "listed-equity");
  const groups: StockRow[][] = [];
  for (const row of [...listed].sort((a, b) => liquidity(b) - liquidity(a))) {
    const home = groups.find((group) => sameUnderlying(group[0].representation, row.representation));
    if (home) home.push(row);
    else groups.push([row]);
  }
  const cards: ShelfCard[] = [];
  for (const group of groups) {
    const chosen = defaultOf(group);
    if (!chosen) continue;
    const name = companyDisplayName(chosen.representation.underlying.name ?? chosen.representation.name, chosen.representation.underlying.symbol);
    cards.push(cardOf(chosen, group.reduce((sum, row) => sum + volume(row), 0), name));
  }
  return cards.sort((a, b) => b.volume24h - a.volume24h || a.name.localeCompare(b.name));
}

/**
 * Whether a token is a stock of the listed shelf for who puts a person's money behind the answer (the agent's engine,
 * `lib/mandate/stocks.server.ts`), asked by its address: a listed company's token of a shelf issuer that the issuer's
 * own catalogue names and a person can buy now (`isShelfCandidate`) — its company's card today, or the one that was
 * the card or would take its place. A company's card moves between its issuers' tokens with the pools' depth
 * (Anthropic: Backpack's ANT on 19.11.2026, xStocks' ANTx a day later); a token bought as the card is still a stock of
 * the shelf when the card moves.
 *
 * Narrower than what a person is shown: a card whose token only the venue's tag vouches for (`tag-only`) stands on the
 * shelf to be looked at, and is no stock here — a tag alone never puts an issuer's rights over a token in front of a
 * mandate. The answer is the shelf's, never the token's own word.
 */
export function isShelfStock(rows: readonly StockRow[], mint: string): boolean {
  return rows.some(
    (row) =>
      row.representation.mint === mint &&
      (row.representation.instrument?.class ?? "listed-equity") === "listed-equity" &&
      row.representation.issuerConfirmation === "issuer-catalogue" &&
      isShelfCandidate(row),
  );
}

/**
 * The private companies — PreStocks' tokens only, every one its own card, by
 * the day's volume, each with the one number the shelf shows for it: the
 * price against PreStocks' valuation and its time. A company the registry
 * records as listed (`listedCompanyFor`: SpaceX, and Anthropic since
 * 19.11.2026) is no private company: its token leaves this shelf,
 * and the company's card on the listed shelf opens its share.
 */
export function shelfPrivateCompanies(rows: readonly StockRow[]): ShelfCard[] {
  return rows
    .filter((row) => row.representation.instrument?.class === "pre-ipo" && PRIVATE_SHELF_ISSUERS.has(row.representation.issuer.id) && row.representation.tradingHalted !== true && row.lifecycle?.tradable !== false && positive(row.market.priceUsd))
    .filter((row) => listedCompanyFor({ mint: row.representation.mint, companyKey: row.representation.companyKey }) === null)
    .map((row) => ({
      ...cardOf(row, volume(row), companyDisplayName(row.representation.underlying.name ?? row.representation.name)),
      premiumPct: typeof row.markPremiumPct === "number" && Number.isFinite(row.markPremiumPct) ? Math.round(row.markPremiumPct * 100) / 100 : null,
      premiumAt: row.issuerMark?.fetchedAt ?? null,
    }))
    .sort((a, b) => b.volume24h - a.volume24h || a.name.localeCompare(b.name));
}

export function companyShelf(universe: StockUniverse): CompanyShelf {
  return { companies: shelfCompanies(universe.rows), privateCompanies: shelfPrivateCompanies(universe.rows), fetchedAt: universe.fetchedAt };
}

/** Search the shelf by the company's name or the token's symbol. */
export function matchShelf(cards: readonly ShelfCard[], query: string): ShelfCard[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...cards];
  const score = (card: ShelfCard): number => {
    const name = card.name.toLowerCase();
    const ticker = card.ticker.toLowerCase();
    if (name === needle || ticker === needle) return 3;
    if (name.startsWith(needle) || ticker.startsWith(needle)) return 2;
    return name.includes(needle) || ticker.includes(needle) ? 1 : 0;
  };
  return cards
    .map((card) => ({ card, score: score(card) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.card.volume24h - a.card.volume24h)
    .map((entry) => entry.card);
}

/**
 * The universe's representations as the look-alike rule's book reads them: every confirmed mint with its
 * ticker and its company — a fund named by its index, a private company's token as `private`. A token the issuer let
 * expire is still the issuer's, so it stays in the book: a copy of it is a copy all the same.
 */
export function knownStocksOfRows(rows: readonly StockRow[]): KnownStock[] {
  return rows.map((row) => {
    const representation = row.representation;
    const name = companyDisplayName(representation.underlying.name ?? companyFromTokenName(representation.name), representation.underlying.symbol);
    const kind = representation.instrument?.class === "pre-ipo" ? "private" : INDEX_NAMES[representation.underlying.symbol?.toUpperCase() ?? ""] ? "fund" : "company";
    return { mint: representation.mint, symbol: representation.symbol, company: name, issuer: representation.issuer.id, kind };
  });
}
