/**
 * What a wallet can do on pm-AMM besides trading, as one vocabulary: create a market, name its result, collect what a
 * resolved market owes it, add and withdraw liquidity, mint the residuals of an LP position, and redeem a pair of
 * «Yes» and «No» for collateral. Pure: the request a person makes, the terms a ticket is sealed with, the intent the
 * byte check judges, and the figures a ticket carries. The chain is read in `action.server.ts`.
 *
 * Any wallet may do any of these. The program decides who may do what — only a market's authority names its result,
 * only an LP position's owner withdraws it — and the proof is the wallet's signature over the exact bytes, never a
 * claim in a request.
 */

import { checkCreatorTransaction, checkPoolTransaction, type CheckResult, type CreatorIntent, type PoolIntent } from "./check.ts";
import { CREATION_ROOM_SECONDS, MAX_INITIAL_PRICE_BPS, MAX_MARKET_SECONDS, MAX_NAME_BYTES, MAX_QUESTION_LETTERS, MIN_DEPOSIT_RAW, MIN_INITIAL_PRICE_BPS, MIN_MARKET_SECONDS, PM_AMM_RISK, QUESTION_CUT, SWAP_FEE_BPS } from "./constants.ts";
import { textProblem } from "./ix.ts";
import { marketAddress, type MarketState } from "./market.ts";
import { depositPrice } from "./math.ts";

export const ACTION_KINDS = ["create", "resolve", "collect", "add", "withdraw", "residuals", "redeem"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** The actions that put new money at risk; the emergency stop holds these and no other. Everything else is a way out. */
export const NEW_RISK: readonly ActionKind[] = ["create", "add"];
export const isNewRisk = (kind: ActionKind): boolean => NEW_RISK.includes(kind);

export type ActionRequest =
  | Readonly<{
      action: "create";
      owner: string;
      /** The question, as the market's on-chain name. */
      question: string;
      /** When trading stops and the result can be named, unix seconds. */
      endTs: number;
      /** The opening chance of «Yes», basis points. */
      openingBps: number;
      /** The opening liquidity the creator deposits, raw units of the collateral. */
      liquidity: bigint;
      /** How the result is decided and where it is read; both optional, carried on chain as a memo when given. */
      rule?: string | null;
      source?: string | null;
      /** The collateral's mint; USDC when absent. */
      collateral?: string | null;
    }>
  | Readonly<{ action: "resolve"; owner: string; market: string; side: "yes" | "no" }>
  | Readonly<{ action: "collect"; owner: string; market: string }>
  /**
   * `slippageBps` — how far the pool's chance of «Yes» may move between the ticket and the send before the deposit is
   * not sent, basis points of chance; the person's own, `DEFAULT_TOLERANCE_BPS` when they name none.
   */
  | Readonly<{ action: "add"; owner: string; market: string; amount: bigint; slippageBps?: number }>
  /**
   * `shareBps` — the part of the wallet's own LP position to withdraw, 1…10000. `redeem` — turn the pairs the
   * withdrawal itself mints into collateral in the same transaction; `redeemHeld` — the pairs made with «Yes» and
   * «No» the wallet held before as well (never unless asked). `slippageBps` — the part of those pairs left unredeemed
   * so a trade that lands first does not fail the withdrawal; the person's own, `DEFAULT_TOLERANCE_BPS` when unnamed.
   */
  | Readonly<{ action: "withdraw"; owner: string; market: string; shareBps: number; redeem: boolean; redeemHeld?: boolean; slippageBps?: number }>
  | Readonly<{ action: "residuals"; owner: string; market: string; redeem: boolean; redeemHeld?: boolean; slippageBps?: number }>
  /** `amount` — pairs to redeem, raw; null — every pair the wallet holds. */
  | Readonly<{ action: "redeem"; owner: string; market: string; amount: bigint | null }>;

/**
 * A ticket's terms, as its seal keeps them: every figure the byte check holds the signed bytes to. Flat and made of
 * strings, numbers and nulls so it travels as JSON unchanged.
 */
export type ActionTerms = Readonly<{
  kind: ActionKind;
  owner: string;
  market: string;
  /** A creation's own terms. */
  marketId: string | null;
  endTs: number | null;
  name: string | null;
  openingBps: number | null;
  collateralMint: string | null;
  memo: string | null;
  /** A resolution's side. */
  side: "yes" | "no" | null;
  /** Whether a collection mints the LP residuals first. */
  residuals: boolean | null;
  /** Raw collateral: a creation's liquidity, a deposit, the pairs a redemption burns. */
  amount: string | null;
  /** LP shares a withdrawal burns, I80F48 bits. */
  shares: string | null;
  /** Pairs a withdrawal or the residuals redeem in the same transaction, raw. */
  pairs: string | null;
  /** A collection on an outcome of a resolved group: the outcome's index, whose cascade it sends first. */
  leg: number | null;
  /**
   * A deposit's price guard: the pool's chance of «Yes» the ticket was built at, parts per million, and how far it
   * may have moved by the send, basis points of chance.
   */
  yesPpm: number | null;
  toleranceBps: number | null;
}>;

const BLANK = { marketId: null, endTs: null, name: null, openingBps: null, collateralMint: null, memo: null, side: null, residuals: null, amount: null, shares: null, pairs: null, leg: null, yesPpm: null, toleranceBps: null } as const;

/** The tolerance a ticket uses when the person names none, basis points: one point of chance on a deposit, one percent of the pairs on a withdrawal. */
export const DEFAULT_TOLERANCE_BPS = 100;

/** A deposit's price guard, as its ticket seals it. */
export type PriceGuard = Readonly<{ yesPpm: number; toleranceBps: number }>;

export function termsOf(intent: CreatorIntent | PoolIntent, guard: PriceGuard | null = null): ActionTerms {
  switch (intent.kind) {
    case "create":
      return {
        ...BLANK,
        kind: "create",
        owner: intent.creator,
        market: marketAddress(intent.marketId),
        marketId: intent.marketId.toString(),
        endTs: intent.endTs,
        name: intent.name,
        openingBps: intent.initialPriceBps,
        collateralMint: intent.collateralMint,
        memo: intent.memo,
        amount: intent.liquidity.toString(),
      };
    case "resolve":
      return { ...BLANK, kind: "resolve", owner: intent.creator, market: intent.market.address, side: intent.side };
    case "collect":
      if ("creator" in intent) return { ...BLANK, kind: "collect", owner: intent.creator, market: intent.market.address, residuals: intent.residuals };
      return { ...BLANK, kind: "collect", owner: intent.owner, market: intent.market.address, residuals: intent.residuals, leg: intent.cascade };
    case "add":
      return { ...BLANK, kind: "add", owner: intent.owner, market: intent.market.address, amount: intent.amount.toString(), yesPpm: guard?.yesPpm ?? null, toleranceBps: guard?.toleranceBps ?? null };
    case "withdraw":
      return { ...BLANK, kind: "withdraw", owner: intent.owner, market: intent.market.address, shares: intent.shares.toString(), pairs: intent.pairs.toString() };
    case "residuals":
      return { ...BLANK, kind: "residuals", owner: intent.owner, market: intent.market.address, pairs: intent.pairs.toString() };
    case "redeem":
      return { ...BLANK, kind: "redeem", owner: intent.owner, market: intent.market.address, amount: intent.amount.toString() };
  }
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INTEGER = /^\d{1,40}$/;
const integer = (value: unknown): bigint | null => (typeof value === "string" && INTEGER.test(value) ? BigInt(value) : null);

/** Terms read back strictly from JSON; null when anything is missing or malformed. */
export function readTerms(value: unknown): ActionTerms | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const kind = ACTION_KINDS.find((k) => k === v.kind);
  if (!kind || typeof v.owner !== "string" || !ADDRESS.test(v.owner) || typeof v.market !== "string" || !ADDRESS.test(v.market)) return null;
  const text = (x: unknown) => (typeof x === "string" ? x : null);
  const whole = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) ? x : null);
  const numeral = (x: unknown) => (integer(x) === null ? null : (x as string));
  return {
    kind,
    owner: v.owner,
    market: v.market,
    marketId: numeral(v.marketId),
    endTs: whole(v.endTs),
    name: text(v.name),
    openingBps: whole(v.openingBps),
    collateralMint: typeof v.collateralMint === "string" && ADDRESS.test(v.collateralMint) ? v.collateralMint : null,
    memo: text(v.memo),
    side: v.side === "yes" || v.side === "no" ? v.side : null,
    residuals: typeof v.residuals === "boolean" ? v.residuals : null,
    amount: numeral(v.amount),
    shares: numeral(v.shares),
    pairs: numeral(v.pairs),
    leg: whole(v.leg),
    yesPpm: whole(v.yesPpm),
    toleranceBps: whole(v.toleranceBps),
  };
}

/** The terms in one fixed order, for the seal's digest. */
export function canonicalTerms(t: ActionTerms): string {
  return JSON.stringify([t.kind, t.owner, t.market, t.marketId, t.endTs, t.name, t.openingBps, t.collateralMint, t.memo, t.side, t.residuals, t.amount, t.shares, t.pairs, t.leg, t.yesPpm, t.toleranceBps]);
}

/**
 * The intent the byte check judges, from a ticket's terms and — for everything but a creation — the market as the
 * chain holds it now. Null when the terms do not make one (a field its kind needs is missing, or the market is another).
 */
export function intentOf(terms: ActionTerms, market: MarketState | null): CreatorIntent | PoolIntent | null {
  if (terms.kind === "create") {
    const marketId = integer(terms.marketId);
    const liquidity = integer(terms.amount);
    if (marketId === null || liquidity === null || terms.endTs === null || terms.name === null || terms.openingBps === null || terms.collateralMint === null) return null;
    if (marketId <= 0n || marketId >= 1n << 64n || marketAddress(marketId) !== terms.market) return null;
    return { kind: "create", creator: terms.owner, marketId, endTs: terms.endTs, name: terms.name, initialPriceBps: terms.openingBps, liquidity, collateralMint: terms.collateralMint, memo: terms.memo };
  }
  if (!market || market.address !== terms.market) return null;
  const owner = terms.owner;
  switch (terms.kind) {
    case "resolve":
      return terms.side ? { kind: "resolve", creator: owner, market, side: terms.side } : null;
    case "collect":
      return terms.residuals === null ? null : { kind: "collect", owner, market, residuals: terms.residuals, cascade: terms.leg };
    case "add": {
      const amount = integer(terms.amount);
      return amount === null ? null : { kind: "add", owner, market, amount };
    }
    case "withdraw": {
      const shares = integer(terms.shares);
      const pairs = integer(terms.pairs);
      return shares === null || pairs === null ? null : { kind: "withdraw", owner, market, shares, pairs };
    }
    case "residuals": {
      const pairs = integer(terms.pairs);
      return pairs === null ? null : { kind: "residuals", owner, market, pairs };
    }
    case "redeem": {
      const amount = integer(terms.amount);
      return amount === null ? null : { kind: "redeem", owner, market, amount };
    }
  }
}

/** The byte check of an action, whichever it is. */
export function checkAction(bytes: Uint8Array, intent: CreatorIntent | PoolIntent): CheckResult {
  if (intent.kind === "create" || intent.kind === "resolve" || "creator" in intent) return checkCreatorTransaction(bytes, intent as CreatorIntent);
  return checkPoolTransaction(bytes, intent);
}

/**
 * Whether the pool's price has left a deposit's guard. The program's deposit takes an amount and nothing else: it is
 * priced at whatever the pool's chance is when it lands, so a deposit sent into a pool someone has just pushed far
 * from its price hands them the difference. The ticket therefore seals the chance it was built at, and the send reads
 * the pool again and refuses a deposit whose pool has moved past the person's tolerance. This narrows the window to
 * the moments between that read and the landing; it cannot close it — a push in the same slot as the deposit is the
 * program's to refuse, and the program holds no price on a deposit.
 */
export function priceMoved(terms: ActionTerms, market: MarketState, nowSeconds: number): boolean {
  if (terms.kind !== "add") return false;
  if (terms.yesPpm === null || terms.toleranceBps === null) return true;
  const yes = depositPrice(market, nowSeconds);
  if (yes === null) return true;
  return Math.abs(Math.round(yes * 1_000_000) - terms.yesPpm) > terms.toleranceBps * 100;
}

/* ------------------------------------------------------------------ a creation's own bounds */

/** A question's length as a person counts it: letters, not bytes — a Cyrillic letter and an emoji are one each. */
export const lettersOf = (text: string): number => [...text].length;

/**
 * A market's name on chain: the question itself when it fits the program's 64 bytes; a longer one cut there on a
 * whole letter, with «…». The whole question is then the first part of the creation's memo (`creationMemo`).
 */
export function marketName(question: string): string {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  if (bytes(question) <= MAX_NAME_BYTES) return question;
  const room = MAX_NAME_BYTES - bytes(QUESTION_CUT);
  let cut = "";
  for (const letter of question) {
    if (bytes(cut + letter) > room) break;
    cut += letter;
  }
  return `${cut.trimEnd()}${QUESTION_CUT}`;
}

/**
 * The memo a creation carries: the whole question when its name had to cut it, then the rule and the source as the
 * creator wrote them; null when there is none of them.
 */
export function creationMemo(rule: string | null | undefined, source: string | null | undefined, question: string | null = null): string | null {
  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const whole = question !== null && marketName(question) !== question ? `Question: ${question}` : "";
  const parts = [whole, clean(rule) ? `Rule: ${clean(rule)}` : "", clean(source) ? `Source: ${clean(source)}` : ""].filter(Boolean);
  if (parts.length === 0) return null;
  /* Through bytes and back, so the memo the check reads from the transaction is this string to the letter. */
  return new TextDecoder().decode(new TextEncoder().encode(parts.join(" ")));
}

/**
 * The whole question of a market whose name was cut, as its creation's memo carries it; null when the name is not
 * cut, the memo carries no question, or the memo's question does not begin with the name — the chain's own name then
 * stands. Only a question that continues its name is taken: no memo can put another question over a market.
 */
export function questionInMemo(name: string, memo: string | null): string | null {
  if (!memo || !name.endsWith(QUESTION_CUT)) return null;
  const head = name.slice(0, -QUESTION_CUT.length);
  const lead = "Question: ";
  if (!head || !memo.startsWith(`${lead}${head}`)) return null;
  const rest = memo.slice(lead.length);
  const ends = [rest.indexOf(" Rule: ", head.length), rest.indexOf(" Source: ", head.length)].filter((at) => at >= 0);
  const whole = (ends.length ? rest.slice(0, Math.min(...ends)) : rest).trim();
  /* The same marks a creation refuses in a question (`textRefusal`) keep the chain's own name standing. */
  if ([...whole].some((char) => textProblem(char) !== null)) return null;
  return whole.length > head.length && lettersOf(whole) <= MAX_QUESTION_LETTERS ? whole : null;
}

export type CreationProblem = "QUESTION" | "TEXT" | "END_NEAR" | "END_FAR" | "OPENING" | "LIQUIDITY";

/** A raw amount in the coin's own units, as a person reads it: no trailing zeros, the symbol when it is known. */
export function coinAmount(raw: bigint, pay: Pick<ActionPay, "decimals" | "symbol">): string {
  const digits = raw.toString().padStart(pay.decimals + 1, "0");
  const whole = digits.slice(0, digits.length - pay.decimals);
  const part = pay.decimals > 0 ? digits.slice(-pay.decimals).replace(/0+$/, "") : "";
  return `${whole}${part ? `.${part}` : ""}${pay.symbol ? ` ${pay.symbol}` : ""}`;
}

/** The program's smallest deposit in the market's own coin, in one line. */
export const smallestDeposit = (pay: Pick<ActionPay, "decimals" | "symbol">): string => `The program's smallest deposit is ${coinAmount(MIN_DEPOSIT_RAW, pay)}.`;

/** What is wrong with a line of free text a creator wrote, in one line; null when it is plain. */
export function textRefusal(what: string, text: string): string | null {
  const problem = textProblem(text);
  if (problem === null) return null;
  return problem === "DIRECTION" ? `${what} carries marks that reorder text; write it plainly.` : `${what} must be one line of plain text, with no control characters.`;
}

/**
 * The bounds on a new market, each said in one line: the program's own, and that its text is plain. Null when the
 * terms fit. `pay` — the coin the market is paid in.
 */
export function creationProblem(question: string, endTs: number, openingBps: number, liquidity: bigint, nowSeconds: number, pay: Pick<ActionPay, "decimals" | "symbol"> = { decimals: 6, symbol: "USDC" }): Readonly<{ code: CreationProblem; message: string }> | null {
  const text = textRefusal("The question", question);
  if (text) return { code: "TEXT", message: text };
  /* The name holds 64 bytes; a longer question rides whole in the memo, so its bound is in letters. */
  const letters = lettersOf(question);
  if (letters === 0 || letters > MAX_QUESTION_LETTERS) return { code: "QUESTION", message: `A question takes 1–${MAX_QUESTION_LETTERS} letters; this one has ${letters}.` };
  /* The program wants the end more than five minutes past the creation; the bytes need time to be signed and to land. */
  const minutes = Math.ceil((MIN_MARKET_SECONDS + CREATION_ROOM_SECONDS) / 60);
  if (!Number.isSafeInteger(endTs) || endTs <= nowSeconds + MIN_MARKET_SECONDS + CREATION_ROOM_SECONDS) {
    return { code: "END_NEAR", message: `The program needs a market to end over 5 minutes after it is created; set an end at least ${minutes} minutes from now.` };
  }
  if (endTs > nowSeconds + MAX_MARKET_SECONDS) return { code: "END_FAR", message: "The program takes a market of at most 50 years." };
  if (!Number.isInteger(openingBps) || openingBps < MIN_INITIAL_PRICE_BPS || openingBps > MAX_INITIAL_PRICE_BPS) return { code: "OPENING", message: "The program opens a market at 1–99 %." };
  if (liquidity < MIN_DEPOSIT_RAW) return { code: "LIQUIDITY", message: smallestDeposit(pay) };
  return null;
}

/* ------------------------------------------------------------------ what a ticket carries */

/** The coin a market is paid in. */
export type ActionPay = Readonly<{ mint: string; symbol: string | null; decimals: number }>;

/**
 * What the program does for a creator and an LP, as figures — the same for every market, so a screen can say it once.
 * The fee of a trade is split between the protocol and the market's creator; an LP earns none of it. The pool's value is
 * expected to fall towards the end: its liquidity is released to its LPs as outcome tokens over the market's life, and
 * the paper's expected value of a position at the end is half of what was put in.
 */
export const PROGRAM_FACTS = {
  /** A deposit is priced at the pool's chance when it lands; the program takes no price and no minimum with it. */
  depositPriceGuard: false,
  /** Who names the result: the market's creator, alone. */
  resolver: "creator",
  oracle: false,
  dispute: false,
  swapFeeBps: SWAP_FEE_BPS,
  creatorFeeBps: SWAP_FEE_BPS / 2,
  protocolFeeBps: SWAP_FEE_BPS / 2,
  /** An LP earns none of the swap fee: the program pays half to the protocol and half to the market's creator, and nothing to the pool. */
  lpFeeBps: 0,
  lpFeeSource: "program: the swap fee is split between the protocol and the market's creator",
  /**
   * The paper's expectation, not a promise: under its model a position opened at an even chance is expected to be
   * worth about half of what was put in by the market's end. `atOpeningBps` is the opening it holds for; at another
   * opening, or on a market that trades otherwise than the model, the figure differs.
   */
  paperExpectation: { endValueBps: 5_000, atOpeningBps: 5_000, exact: false, source: "Moallemi & Robinson, pm-AMM (Paradigm, 2024), section 8" },
  /** How liquidity leaves the pool: released to LPs over the market's life, as «Yes» and «No». */
  liquidity: "released-over-time",
  /** What a withdrawal pays: outcome tokens; a pair of them redeems for one unit of collateral. */
  withdrawalPays: "outcome-tokens",
  audited: false,
} as const;

/** An action's ticket: the exact unsigned bytes, what the simulation on mainnet moved, and the action's own figures. */
export type PmAmmActionTicket = Readonly<{
  provider: "pm-amm";
  action: ActionKind;
  owner: string;
  market: string;
  /** The unsigned transaction, base64 — the exact bytes the wallet signs. */
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: number;
  units: number;
  /** How many transactions the action takes: always one. */
  transactions: 1;
  pay: ActionPay;
  /** What the simulation moved on the wallet's own accounts, raw and signed: negative leaves, positive arrives. */
  moves: Readonly<{ collateral: string; yes: string; no: string }>;
  /** SOL the simulation moved on the wallet, lamports and signed: the network's fee and the rent of what the action opens, less the rent of what it closes. */
  solLamports: string;
  /** Of that, the rent of the accounts the action opens (negative when more rent comes back than is paid). */
  rentLamports: string;
  /** And the network's fee for the transaction: its signature and its priority fee. */
  networkFeeLamports: string;
  /** The action's own figures; every key is listed with its action in `action.server.ts`. */
  facts: Readonly<Record<string, string | number | boolean | null>>;
  program: typeof PROGRAM_FACTS;
  terms: ActionTerms;
  risk: typeof PM_AMM_RISK;
}>;
