import { digits, num } from '../../../city/lib/i18n/dict.ts';
import type { Lang } from '../../../city/lib/i18n/langs.ts';

/**
 * «Conviction Pool» for people, as plain rules the screens draw from: the creator's switch on the Launch
 * form, the creator's line in the coin's facts, «Hold & believe» for any holder, and the one-signature sheet behind
 * both. Every figure is the engine's (`POST /api/v1/launch/{mint}/conviction/{quote,build,submit}` and the
 * field `conviction` of `GET /api/v1/launch/{mint}`); nothing here counts a price, a range, a schedule or a fee of its
 * own, and nothing signs. An answer that is not the contract's shape reads as no answer, never as a figure.
 */

/** How far above the price at the pool the ladder starts: ×1.25 · ×2 · ×5, ×1.25 by default. */
export const X_CHOICES = [1.25, 2, 5] as const;
export type Multiple = (typeof X_CHOICES)[number];
export const X_DEFAULT: Multiple = 1.25;

/** How long the lock holds, months: 3 · 6 · 12, six by default. */
export const LOCK_CHOICES = [3, 6, 12] as const;
export type LockMonths = (typeof LOCK_CHOICES)[number];
export const LOCK_DEFAULT: LockMonths = 6;

/** What part of a holder's coins goes in: a quarter, a half, or all of them (the engine's own amount). */
export const SHARE_CHOICES = [2_500, 5_000, 10_000] as const;
/** A part of the wallet's coins in basis points: one of the sheet's, or one an agent's sentence named («30% of my KITE»). */
export type ShareBps = number;
export const SHARE_DEFAULT: ShareBps = 10_000;

/** A launch's token has six decimals (`lib/core/venues/meteora-dbc/presets.ts`); the quote names its own. */
export const LAUNCH_DECIMALS = 6;

/** The terms on the sheet; `custom` — a count of coins an agent's sentence named, raw, in place of a part of the wallet. */
export type Choice = Readonly<{ x: Multiple; months: LockMonths; share: ShareBps; custom: string | null }>;
export const CHOICE_DEFAULT: Choice = { x: X_DEFAULT, months: LOCK_DEFAULT, share: SHARE_DEFAULT, custom: null };

/** A count of coins as said — «1,000», «2.5» — raw in the coin's decimals; null when it is no count. */
export function rawOfSaid(said: string, decimals: number = LAUNCH_DECIMALS): string | null {
  const text = said.replace(/[,\s_]/g, '');
  const match = /^(\d{1,15})(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? '').slice(0, decimals).padEnd(decimals, '0');
  const raw = BigInt(match[1]! + fraction);
  return raw > 0n ? raw.toString() : null;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^\d{1,40}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const positive = (value: unknown): number | null => {
  const n = finite(value);
  return n !== null && n > 0 ? n : null;
};
const raw = (value: unknown): string | null => (typeof value === 'string' && RAW.test(value) ? value : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : null);

/**
 * A moment as the engine may write it — an ISO date, unix seconds or milliseconds — in milliseconds; null for none.
 * Seconds and milliseconds part at the year 2286 in seconds, which no lock reaches.
 */
export function timeOf(value: unknown): number | null {
  if (typeof value === 'string' && value) {
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
  }
  const n = positive(value);
  if (n === null) return null;
  return n < 1e10 ? n * 1000 : n;
}

/** The lock's schedule: nothing frees until `cliffAt`, then `parts` equal parts every `periodSeconds`, all free at `endsAt`. */
export type Schedule = Readonly<{ cliffAt: number | null; parts: number; periodSeconds: number; endsAt: number | null }>;

export function scheduleOf(value: unknown): Schedule | null {
  if (!isObject(value)) return null;
  const parts = finite(value.parts);
  const period = finite(value.periodSeconds);
  if (parts === null || !Number.isInteger(parts) || parts < 0 || period === null || period < 0) return null;
  return { cliffAt: timeOf(value.cliffAt), parts, periodSeconds: period, endsAt: timeOf(value.endsAt) };
}

export type Role = 'creator' | 'holder';

/** `POST …/conviction/quote`: what one signature would do now, for this owner and these terms. */
export type Quote = Readonly<{
  role: Role;
  pool: Readonly<{ kind: 'static' | 'launch'; address: string | null; exists: boolean }>;
  priceNowUsd: number;
  floorPriceUsd: number;
  topPriceUsd: number | null;
  amountRaw: string;
  coin: Readonly<{ symbol: string; decimals: number }>;
  rentLamports: string;
  feeLamports: string;
  schedule: Schedule | null;
  line: string;
}>;

export function quoteOf(body: unknown): Quote | null {
  if (!isObject(body) || body.ok === false) return null;
  const role = body.role === 'creator' || body.role === 'holder' ? body.role : null;
  const pool = isObject(body.pool) ? body.pool : null;
  const kind = pool && (pool.kind === 'static' || pool.kind === 'launch') ? pool.kind : null;
  const coin = isObject(body.coin) ? body.coin : null;
  const decimals = coin ? finite(coin.decimals) : null;
  const floor = positive(body.floorPriceUsd);
  const now = positive(body.priceNowUsd);
  const amount = raw(body.amountRaw);
  const rent = raw(body.rentLamports);
  if (!role || !pool || !kind || !coin || decimals === null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18 || floor === null || now === null || amount === null || rent === null) return null;
  return {
    role,
    pool: { kind, address: typeof pool.address === 'string' && BASE58.test(pool.address) ? pool.address : null, exists: pool.exists === true },
    priceNowUsd: now,
    floorPriceUsd: floor,
    topPriceUsd: positive(body.topPriceUsd),
    amountRaw: amount,
    coin: { symbol: typeof coin.symbol === 'string' ? coin.symbol.replace(/^\$+/, '').slice(0, 16) : '', decimals },
    rentLamports: rent,
    feeLamports: raw(body.feeLamports) ?? '0',
    schedule: scheduleOf(body.schedule),
    line: typeof body.line === 'string' ? body.line.slice(0, 400) : '',
  };
}

/** `POST …/conviction/build`: the quote and the bytes the wallet signs, in one approval. */
export type Built = Readonly<{
  buildId: string;
  unsigned: readonly string[];
  quote: Quote;
  expiresAt: number | null;
  /** 1.112.0: the ladder these bytes make, and the block height after which none of them can land (null — not said). */
  nftMint: string | null;
  position: string | null;
  lastValidBlockHeight: number | null;
}>;

export function builtOf(body: unknown): Built | null {
  if (!isObject(body) || body.ok === false) return null;
  const quote = quoteOf(body);
  const id = typeof body.buildId === 'string' && body.buildId.length > 0 && body.buildId.length <= 128 ? body.buildId : null;
  const wires = Array.isArray(body.unsignedWireBase64) ? body.unsignedWireBase64 : null;
  if (!quote || !id || !wires || wires.length === 0 || wires.length > 16 || !wires.every((wire) => typeof wire === 'string' && wire.length > 0)) return null;
  const height = finite(body.lastValidBlockHeight);
  return {
    buildId: id,
    unsigned: wires as string[],
    quote,
    expiresAt: timeOf(body.expiresAt),
    nftMint: typeof body.nftMint === 'string' && BASE58.test(body.nftMint) ? body.nftMint : null,
    position: typeof body.position === 'string' && BASE58.test(body.position) ? body.position : null,
    lastValidBlockHeight: height !== null && Number.isInteger(height) && height >= 0 ? height : null,
  };
}

/**
 * `POST …/conviction/submit`: whether the chain took it — CONFIRMED, PENDING (sent, not answered in time: the coin is
 * read before anything is built again) or FAILED (one did not land; those after it were not sent).
 */
export type Sent = Readonly<{ state: 'CONFIRMED' | 'PENDING' | 'FAILED'; signatures: readonly string[]; reason: string | null }>;

export function sentOf(body: unknown): Sent | null {
  if (!isObject(body) || body.ok === false) return null;
  if (body.state !== 'CONFIRMED' && body.state !== 'PENDING' && body.state !== 'FAILED') return null;
  const signatures = Array.isArray(body.signatures) ? body.signatures.filter((one): one is string => typeof one === 'string') : [];
  return { state: body.state, signatures, reason: typeof body.reason === 'string' ? body.reason : null };
}

/** The creator's ladder as the chain shows it now (`conviction` of `GET /api/v1/launch/{mint}`). */
export type Held = Readonly<{
  owner: string;
  floorPriceUsd: number;
  lockedUntil: number | null;
  nextReleaseAt: number | null;
  coinsInLadderRaw: string;
  ladderShareOfFirstBuyBps: number | null;
  schedule: Schedule | null;
}>;

/** «Hold & believe» of the coin's holders, together: how many hold above how much, and how many coins. */
export type Believers = Readonly<{ count: number; coinsRaw: string | null; floorPriceUsd: number | null }>;

export type LaunchRead = Readonly<{
  network: 'solana:devnet' | 'solana:mainnet';
  creator: string;
  symbol: string;
  migrated: boolean | null;
  held: Held | null;
  believers: Believers | null;
}>;

export function heldOf(value: unknown): Held | null {
  if (!isObject(value)) return null;
  const owner = typeof value.owner === 'string' && BASE58.test(value.owner) ? value.owner : null;
  const floor = positive(value.floorPriceUsd);
  const coins = raw(value.coinsInLadderRaw);
  if (!owner || floor === null || coins === null) return null;
  const share = finite(value.ladderShareOfFirstBuyBps);
  return {
    owner,
    floorPriceUsd: floor,
    lockedUntil: timeOf(value.lockedUntil),
    nextReleaseAt: timeOf(value.nextReleaseAt),
    coinsInLadderRaw: coins,
    ladderShareOfFirstBuyBps: share !== null && share >= 0 && share <= 10_000 ? Math.round(share) : null,
    schedule: scheduleOf(value.schedule),
  };
}

/** «Hold & believe» of the other holders (`holders` of `GET …/conviction`): a count, its coins and the lowest floor. */
export function believersOf(value: unknown): Believers | null {
  if (!isObject(value)) return null;
  const count = finite(value.count);
  if (count === null || !Number.isInteger(count) || count < 0) return null;
  return { count, coinsRaw: raw(value.coinsRaw), floorPriceUsd: positive(value.lowestFloorPriceUsd ?? value.floorPriceUsd) };
}

export function launchReadOf(body: unknown): LaunchRead | null {
  if (!isObject(body)) return null;
  const network = body.network === 'solana:devnet' || body.network === 'solana:mainnet' ? body.network : null;
  const creator = typeof body.creator === 'string' && BASE58.test(body.creator) ? body.creator : null;
  if (!network || !creator) return null;
  return {
    network,
    creator,
    symbol: typeof body.symbol === 'string' ? body.symbol.replace(/^\$+/, '').slice(0, 16) : '',
    migrated: typeof body.migrated === 'boolean' ? body.migrated : null,
    held: heldOf(body.conviction),
    believers: null,
  };
}

/**
 * `GET /api/v1/launch/{mint}/conviction`: the creator's ladder, the other holders' tally, every ladder standing (its
 * wallet and its NFT), whether the read was whole (1.112.0 `complete`; an engine that does not say it — not whole) and
 * the chain's height at the read.
 */
export type Ladders = Readonly<{
  held: Held | null;
  believers: Believers | null;
  positions: readonly Readonly<{ owner: string; nftMint: string }>[];
  complete: boolean;
  blockHeight: number | null;
}>;

export function laddersOf(body: unknown): Ladders | null {
  if (!isObject(body)) return null;
  const positions = Array.isArray(body.positions)
    ? body.positions.flatMap((one) => (isObject(one) && typeof one.owner === 'string' && BASE58.test(one.owner) && typeof one.nftMint === 'string' && BASE58.test(one.nftMint) ? [{ owner: one.owner, nftMint: one.nftMint }] : []))
    : [];
  const height = finite(body.blockHeight);
  return { held: heldOf(body.creator), believers: believersOf(body.holders), positions, complete: body.complete === true, blockHeight: height !== null && Number.isInteger(height) && height >= 0 ? height : null };
}

/**
 * A send that was not answered, against a read of the coin's ladders: `landed` — its ladder stands; `dead` — the read
 * was whole, the ladder is not there, and its bytes can no longer land (the chain is past their height, or — where the
 * engine said no height — far past the time any blockhash lives); else `waiting`. A read that was not whole never says
 * dead.
 */
export function settleOf(sent: Readonly<{ nftMint: string | null; lastValidBlockHeight: number | null; until: number }>, ladders: Ladders | null, now: number): 'landed' | 'dead' | 'waiting' {
  if (!ladders) return 'waiting';
  if (sent.nftMint !== null && ladders.positions.some((one) => one.nftMint === sent.nftMint)) return 'landed';
  // A ladder that cannot be told by its NFT is never said dead: it is let go only when the tab stops keeping it.
  if (sent.nftMint === null || !ladders.complete) return 'waiting';
  if (sent.lastValidBlockHeight !== null && ladders.blockHeight !== null) {
    const past = ladders.blockHeight - sent.lastValidBlockHeight;
    // A height that far past is no height (an endpoint that answers its slot for it): no verdict from it.
    if (past > HEIGHT_SANE_GAP) return 'waiting';
    // A few blocks' margin: the height and the ladders may come from nodes a little apart.
    return past > HEIGHT_MARGIN ? 'dead' : 'waiting';
  }
  return now > sent.until + DEAD_BY_CLOCK_MS ? 'dead' : 'waiting';
}

/** Blocks past the bytes' height before a whole read without the ladder says it never will land. */
export const HEIGHT_MARGIN = 32;
/** A gap past the bytes' height bigger than this is not a height to trust (a slot read as a height is ~22M off). */
export const HEIGHT_SANE_GAP = 5_000;

/** Where the chain's height is not said, a send is held dead by the clock only this long after its bytes' own life. */
export const DEAD_BY_CLOCK_MS = 10 * 60_000;
/** A blockhash's whole life at a slow slot (151 blocks at 400 ms) and a margin for the device's clock: a send waits this long. */
export const BYTES_LIFE_MS = 151 * 400 + 60_000;

/** Answers of `submit` that are the engine's own «nothing was sent»: only these let the sheet build again at once. */
export const NOT_SENT: ReadonlySet<string> = new Set(['VALIDATION_ERROR', 'WALLET_MISMATCH', 'LAUNCH_BUILD_EXPIRED', 'LAUNCH_SIGNED_OTHER_BYTES', 'LAUNCH_NOT_FOUND', 'NOT_OPEN']);

/** The launch's read with its ladders: the launch's own `conviction` first, the ladders' read for the rest. */
export function withLadders(read: LaunchRead, ladders: Ladders | null): LaunchRead {
  if (!ladders) return read;
  return { ...read, held: read.held ?? ladders.held, believers: ladders.believers };
}

/**
 * The creator's line stands only for a ladder the creator holds with coins in it: none where there is no position, it
 * is empty, or its NFT is in another wallet (the engine reads the owner of the NFT; the screen holds it too).
 */
export function shownHeld(read: LaunchRead | null): Held | null {
  const held = read?.held ?? null;
  if (!read || !held || held.owner !== read.creator) return null;
  return BigInt(held.coinsInLadderRaw) > 0n ? held : null;
}

/** «N holders hold above $X» stands for one holder at least, with the floor it holds above. */
export function shownBelievers(read: LaunchRead | null): (Believers & { floorPriceUsd: number }) | null {
  const one = read?.believers ?? null;
  return one && one.count > 0 && one.floorPriceUsd !== null ? (one as Believers & { floorPriceUsd: number }) : null;
}

/** Whether the door to «Hold & believe» stands on this coin: a Ryntra launch already in its pool, the door open. */
export function holdShown(read: LaunchRead | null, door: Door): boolean {
  return door === 'open' && read !== null && read.migrated === true;
}

/* ---------------------------------------------------------------- the door */

export type Door = 'reading' | 'open' | 'closed';

/**
 * Whether the engine serves «Conviction Pool» here, from its answer to a quote: a deployment whose switch
 * (`RYNTRA_CONVICTION`) is shut answers `NOT_OPEN`, a deployment without the routes answers nothing of its own — both
 * shut the door, and the screen draws no control at all, nothing in its place. Any other answer is the engine's own.
 */
const SHUT: ReadonlySet<string> = new Set(['NOT_OPEN', 'UNAVAILABLE', 'LAUNCH_UNAVAILABLE', 'NOT_FOUND', 'HTTP_404', 'HTTP_405', 'RATE_LIMITED']);

/** A door shut by a blip — the network, the engine's hour — is asked again later, never kept shut for the page. */
export const passing = (answer: Readonly<{ ok: true } | { ok: false; code: string }>): boolean => !answer.ok && ['UNAVAILABLE', 'RATE_LIMITED', 'TIMEOUT', 'NETWORK'].includes(answer.code);

export function doorOf(answer: Readonly<{ ok: true } | { ok: false; code: string }>): Exclude<Door, 'reading'> {
  return answer.ok || !SHUT.has(answer.code) ? 'open' : 'closed';
}

/* ---------------------------------------------------------------- the request */

/**
 * The body of a quote and a build: the owner, the terms, and the amount. The creator names none — the engine's own
 * amount, every coin of the first purchase still in the wallet; any other holder always names one (the engine asks it).
 */
export function bodyOf(owner: string, choice: Choice, role: Role | null, tokenRaw: string | null): Readonly<{ owner: string; x: number; lockMonths: number; amount?: string }> {
  const amount = role === 'creator' ? undefined : (choice.custom ?? amountFor(choice.share, tokenRaw));
  return { owner, x: choice.x, lockMonths: choice.months, ...(amount !== undefined ? { amount } : {}) };
}

/** A share of what the wallet holds, raw — all of it for «All»; none while the balance is not read, or when it is nothing. */
export function amountFor(share: ShareBps, tokenRaw: string | null): string | undefined {
  if (tokenRaw === null || !RAW.test(tokenRaw)) return undefined;
  const bps = Math.round(Math.min(10_000, Math.max(0, share)));
  const amount = (BigInt(tokenRaw) * BigInt(bps)) / 10_000n;
  return amount > 0n ? amount.toString() : undefined;
}

/** What stops a holder's quote before it is asked: the balance not read yet, or nothing of the coin to put in. */
export function holderGate(role: Role | null, share: ShareBps, tokenRaw: string | null, custom: string | null = null): 'ask' | 'wait' | 'none' {
  if (role !== 'holder' || custom !== null) return 'ask';
  if (tokenRaw === null) return 'wait';
  return amountFor(share, tokenRaw) === undefined ? 'none' : 'ask';
}

/** What a quote is asked for, as one key: the same key, the same answer. */
export const choiceKey = (owner: string | null, choice: Choice, role: Role | null, tokenRaw: string | null): string => {
  const body = owner ? bodyOf(owner, choice, role, tokenRaw) : null;
  return body ? `${body.owner}|${body.x}|${body.lockMonths}|${body.amount ?? 'all'}` : `-|${choice.x}|${choice.months}|${choice.custom ?? choice.share}`;
};

/* ---------------------------------------------------------------- refusals */

export type Refusal = 'noCoins' | 'notEnough' | 'noSol' | 'noPool' | 'priceMoved' | 'busy' | 'offline' | 'declined' | 'didNotGo' | 'partly' | 'pending' | 'unclear' | 'unknown';

/** The engine's own codes (contract 1.111.0), each in a person's words. */
const CODES: Readonly<Record<string, Refusal>> = {
  CONVICTION_NOT_GRADUATED: 'noPool',
  CONVICTION_PRICE_APART: 'priceMoved',
  CONVICTION_NO_COINS: 'notEnough',
  LAUNCH_PAUSED: 'busy',
  LAUNCH_BUSY: 'busy',
  RATE_LIMITED: 'busy',
  UNAVAILABLE: 'offline',
  LAUNCH_UNAVAILABLE: 'offline',
};

/** The engine's code, said in a person's words: the code itself stays out of sight. */
export function refusalOf(code: string): Refusal {
  const c = code.toUpperCase();
  const exact = CODES[c];
  if (exact) return exact;
  if (c === 'UNAVAILABLE' || c === 'TIMEOUT' || c === 'NETWORK') return 'offline';
  if (c.includes('RATE_LIMIT') || c.includes('BUSY')) return 'busy';
  if (c.includes('DECLINED') || c.includes('REJECT')) return 'declined';
  if (c.includes('SOL') || c.includes('RENT') || c.includes('FUNDS') || c.includes('LAMPORTS')) return 'noSol';
  if (c.includes('POOL') || c.includes('MIGRAT') || c.includes('CURVE')) return 'noPool';
  if (c.includes('BALANCE') || c.includes('EMPTY') || c.includes('NOTHING') || c.includes('NO_COINS') || c.includes('AMOUNT')) return 'noCoins';
  return 'unknown';
}

/* ---------------------------------------------------------------- figures for the eye */

/**
 * A floor price, short and exact enough to read: three significant figures, its trailing zeros dropped — «$0.000094»,
 * «$0.0125», «$1.42»; a run of five zeros or more folds as the terminal folds them («$0.0₅94»).
 */
export function floorText(price: number, lang: Lang): string {
  if (!Number.isFinite(price) || price <= 0) return digits('$0', lang);
  if (price >= 1) return digits(`$${price.toLocaleString('en-US', { maximumFractionDigits: price >= 1000 ? 0 : 2 })}`, lang);
  const places = Math.min(14, -Math.floor(Math.log10(price)) + 2);
  const text = price.toFixed(places).replace(/0+$/, '').replace(/\.$/, '');
  const fold = /^0\.(0{5,})(\d+)$/.exec(text);
  const SUB = '₀₁₂₃₄₅₆₇₈₉';
  const shown = fold ? `0.0${[...String(fold[1]!.length)].map((d) => SUB[Number(d)]).join('')}${fold[2]}` : text;
  return digits(`$${shown}`, lang);
}

/** A multiple as people write it: «×1.25», «×1,25». */
export const multipleText = (x: number, lang: Lang): string => `×${num(x, { maximumFractionDigits: 2 }, lang)}`;

/** Coins, short: 12.4M, 950K, 1,200. */
export function coinsText(amountRaw: string, decimals: number, lang: Lang): string {
  if (!RAW.test(amountRaw)) return '—';
  const scale = 10n ** BigInt(decimals);
  const whole = Number(BigInt(amountRaw) / scale) + Number(BigInt(amountRaw) % scale) / Number(scale);
  const tenth = (value: number) => {
    const text = value.toFixed(1);
    return text.endsWith('.0') ? text.slice(0, -2) : text;
  };
  if (whole >= 1e9) return digits(`${tenth(whole / 1e9)}B`, lang);
  if (whole >= 1e6) return digits(`${tenth(whole / 1e6)}M`, lang);
  if (whole >= 1e4) return digits(`${tenth(whole / 1e3)}K`, lang);
  return digits(whole.toLocaleString('en-US', { maximumFractionDigits: whole >= 1 ? 0 : 4 }), lang);
}

/** SOL from lamports, to the fourth place at most: «0.058 SOL». */
export function solText(lamports: string, lang: Lang): string {
  if (!RAW.test(lamports)) return '—';
  const sol = Number(BigInt(lamports)) / 1e9;
  return `${num(sol, { maximumFractionDigits: sol >= 1 ? 2 : 4, minimumFractionDigits: 0 }, lang)} SOL`;
}

/** A per cent of basis points: «100%», «62.5%». */
export const shareText = (bps: number, lang: Lang): string => digits(`${Number((bps / 100).toFixed(1))}%`, lang);

/** The schedule in a person's terms: from when it frees, every how many days, and when all of it is free. */
export function scheduleParts(schedule: Schedule | null, lockedUntil: number | null = null): Readonly<{ from: number; everyDays: number; until: number | null }> | null {
  if (!schedule || schedule.cliffAt === null || schedule.periodSeconds <= 0) return null;
  return { from: schedule.cliffAt, everyDays: Math.max(1, Math.round(schedule.periodSeconds / 86_400)), until: schedule.endsAt ?? lockedUntil };
}

/**
 * How the coin's ladder stands in the picture beside the sheet's line: rungs from the floor to the top, each taller
 * than the one under it (Bid-Ask: more coins higher), as heights of the tallest — only a picture of the shape, never a
 * figure of the engine's.
 */
export const RUNGS: readonly number[] = [0.28, 0.36, 0.44, 0.53, 0.62, 0.72, 0.84, 1];
