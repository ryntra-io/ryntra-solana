/**
 * What went into a pool position, read from the chain, so that its result against holding is known on any
 * device and for a position opened anywhere.
 *
 * The device a position was opened on keeps what went in (`terminal/earn/ledger.ts`,
 * `app/app/markets/pools/position-entries.ts`); another device, another domain or a position opened on Meteora's own
 * site had none, and the result was not counted. But a position's history is public: every deposit, every fee taken
 * and every withdrawal is a transaction of the position's own account. This file folds that history into the same
 * entry the device keeps — the same rules, so a device and the engine say the same figure:
 *
 * - **DLMM Pro** (`foldPro`). The program's events of each transaction of the position's account
 *   (`lib/core/venues/meteora-dlmm-pro/events.server.ts`), oldest first. What a deposit put in is the two coins of its
 *   `evtAddLiquidity`, in SOL at the pool's own price at that block — the event carries it (`currentSqrtPrice`), so no
 *   outside price is needed: the result is in SOL, as the device's. A fee taken (`evtClaimFee`) and added back in the
 *   same transaction is «added» (`compound`); taken to the wallet it is «collected». The person's own network fees and
 *   the opening swap's pool fee are the costs; the position's deposit (rent) is what its accounts hold.
 * - **DLMM** (`foldDlmm`). Meteora's own index of the program's events (`/positions/{address}/historical`): the two
 *   coins of each deposit and their dollars at that block, the fees taken and their dollars — the entry of
 *   `lib/liquidity/catalog/track.ts`.
 * - **What is never guessed.** A withdrawal that took part of a position out cannot be told apart from what the price
 *   moved: from there the entry is `changed`, and the result is not counted — never a zero. A history that could not be
 *   read is `unknown`. A transaction that only moves liquidity inside the position (taken out and put back in one
 *   transaction, within a sliver) changes nothing of what went in — nor does a keeper's move sent as two, «out» and then
 *   «in» within `MOVE_PAIR_SLOTS`: the «out» is held, `unknown`, until its «in» lands or its window passes.
 *   A move is weighed in one price — what left, in its two coins, at the price it came back in at — so the price moving
 *   between the two legs is never taken for money put in or taken out.
 *
 * Pure and client-safe: no clock, no storage, no network. Amounts are base units as decimal strings; floats only for
 * dollars, which are for reading.
 */

import type { ProLedger } from "../portfolio/pool-result.ts";

export const ENTRY_STANDARD = "ryntra.position-entry/1" as const;

/**
 * The standard of a DLMM Pro fold as it is kept in the database, apart from the answer's. A fold that knows a
 * keeper's move in two transactions (`moving`) carries this mark, which the code from before it (that asked only for
 * `ENTRY_STANDARD`) does not take: a release rolled back past it walks such a position again from its start and never
 * reads a held «out» as money that stayed. A fold kept under `ENTRY_STANDARD` — before the move was known, or with it,
 * as release 68 wrote them — is read as before and kept again under this mark (`isProFold`, `asProFold`).
 */
export const PRO_FOLD_STANDARD = "ryntra.pro-fold/2" as const;

/** Where an entry came from: the chain's own history, or the device that opened the position (its proven wallet's word). */
export type EntrySource = "chain" | "device";

/**
 * - `known` — what went in is known and the result is counted;
 * - `changed` — part of the position was taken out: what went in no longer matches, the result is not counted;
 * - `unknown` — the history did not read (the node refused, it is too long to read now, no opening in it).
 */
export type EntryStatus = "known" | "changed" | "unknown";

const RAW = /^\d{1,40}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const raw = (value: unknown): bigint | null => (typeof value === "string" && RAW.test(value) ? BigInt(value) : typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/* ── DLMM Pro ────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** One event of the position in a transaction, as the fold reads it — the server cuts it from the program's event. */
export type ProEventRecord =
  | Readonly<{ name: "open"; owner: string }>
  | Readonly<{ name: "add" | "remove" | "claim"; xRaw: string; yRaw: string; sqrtPrice: string }>
  /** A swap in the position's pool in the same transaction: who swapped, its whole fee in the fee's coin, the price before it. */
  | Readonly<{ name: "swap"; user: string | null; feeRaw: string; feeOnX: boolean; sqrtPrice: string }>;

/** One landed transaction of the position's account. */
export type ProTxRecord = Readonly<{
  signature: string;
  slot: number;
  /** Seconds, as the node gives it; null where the node did not keep it. */
  blockTime: number | null;
  /** The network's fee of the transaction, lamports — paid by `feePayer`. */
  feeLamports: number;
  feePayer: string | null;
  events: readonly ProEventRecord[];
  /** The transaction that opened the position: what the position, its NFT and the NFT's account hold, lamports. */
  rentLamports?: string | null;
}>;

/**
 * What the fold carries from one read to the next, kept in the database: the entry so far and where the history was
 * read to (`cursor`). Every field is plain data.
 */
export type ProFold = Readonly<{
  /** `ENTRY_STANDARD` only in a fold read back from before this standard (`isProFold`); kept again under it (`asProFold`). */
  standard: typeof PRO_FOLD_STANDARD | typeof ENTRY_STANDARD;
  nftMint: string;
  pool: string;
  solIsX: boolean;
  /** Who opened it: their own network fees are its costs. */
  opener: string | null;
  /** The first deposit's block, ms. */
  openedAt: number | null;
  in: Readonly<{ xRaw: string; yRaw: string; lamports: string }>;
  addedLamports: string;
  collectedLamports: string;
  costsLamports: string;
  rentLamports: string;
  /** A fee was taken or liquidity left: the opening is over, a swap after it is no longer the opening's. */
  acted: boolean;
  changed: boolean;
  /**
   * Liquidity taken out with nothing put back in the same transaction, held, not yet `changed`: a keeper's
   * move of the range is two transactions, «out» and then «in» (`lib/core/venues/meteora-dlmm-pro/range.server.ts`). A
   * deposit of the position within `MOVE_PAIR_SLOTS` of the «out» makes the two one move; a transaction past that, or a
   * read well after it (`settleProMove`), makes it a withdrawal. While one is held the entry is not known. Absent in a
   * fold kept before it was there — the same as null.
   */
  moving?: ProMoving | null;
  /** The last transaction folded, oldest first; null — nothing read yet. */
  cursor: Readonly<{ signature: string; slot: number }> | null;
  /** Transactions folded. */
  txs: number;
}>;

/** A move's «out» held for its «in»: where it landed, what left the position and the fees taken with it. */
export type ProMoving = Readonly<{
  slot: number;
  /** The «out»'s block, ms; null where the node did not keep it — the first read that went through after it stands for it. */
  at: number | null;
  /** In lamports at the «out»'s own price: only for an «out» held without its coins. */
  outLamports: string;
  feesLamports: string;
  /**
   * The same in the pool's two coins, as the events gave them: the «in» weighs them again at its own price, so the two
   * legs of a move are weighed in one price. Absent in an «out» held before they were kept — its lamports then.
   */
  outRaw?: RawPair;
  feesRaw?: RawPair;
}>;

/** An amount of each of the pool's two coins, base units. */
export type RawPair = Readonly<{ x: string; y: string }>;

/** The fold before any transaction. */
export function proFoldStart(nftMint: string, pool: string, solIsX: boolean): ProFold {
  return {
    standard: PRO_FOLD_STANDARD,
    nftMint,
    pool,
    solIsX,
    opener: null,
    openedAt: null,
    in: { xRaw: "0", yRaw: "0", lamports: "0" },
    addedLamports: "0",
    collectedLamports: "0",
    costsLamports: "0",
    rentLamports: "0",
    acted: false,
    changed: false,
    moving: null,
    cursor: null,
    txs: 0,
  };
}

/** Token Y for `x` at a Q64.64 square-root price, rounded down — the program's own arithmetic. */
const yForX = (x: bigint, sqrt: bigint): bigint => (x * sqrt * sqrt) >> 128n;
/** Token X for `y` at a Q64.64 square-root price, rounded down. */
const xForY = (y: bigint, sqrt: bigint): bigint => (sqrt === 0n ? 0n : (y << 128n) / (sqrt * sqrt));

/** Two coins of a SOL pool in lamports at the pool's price of that moment; null without a price. */
export function lamportsAt(solIsX: boolean, xRaw: bigint, yRaw: bigint, sqrtPrice: bigint): bigint | null {
  if (sqrtPrice <= 0n) return null;
  return solIsX ? xRaw + xForY(yRaw, sqrtPrice) : yRaw + yForX(xRaw, sqrtPrice);
}

/** How far a transaction's liquidity in and out may differ and still be a move inside the position: 2 %, or 10 000 lamports. */
export const MOVE_TOLERANCE_BPS = 200n;
const MOVE_FLOOR_LAMPORTS = 10_000n;
/** How far after a move's «out» its «in» may land and still be the same move: about a minute. */
export const MOVE_PAIR_SLOTS = 150;
/** A read this long after a held «out» that saw no «in» settles it as a withdrawal: the window, with room for the clock. */
export const MOVE_SETTLE_MS = 5 * 60_000;

/** The events of one kind in a transaction: their coins, in lamports each at its own price, and the first price they carried. */
type Two = { x: bigint; y: bigint; lamports: bigint; priced: boolean; sqrt: bigint };
const sumOf = (solIsX: boolean, events: readonly Readonly<{ xRaw: string; yRaw: string; sqrtPrice: string }>[]): Two => {
  const out: Two = { x: 0n, y: 0n, lamports: 0n, priced: true, sqrt: 0n };
  for (const event of events) {
    const x = raw(event.xRaw) ?? 0n;
    const y = raw(event.yRaw) ?? 0n;
    const sqrt = raw(event.sqrtPrice) ?? 0n;
    out.x += x;
    out.y += y;
    if (out.sqrt === 0n && sqrt > 0n && x + y > 0n) out.sqrt = sqrt;
    const lamports = x === 0n && y === 0n ? 0n : lamportsAt(solIsX, x, y, sqrt);
    if (lamports === null) out.priced = false;
    else out.lamports += lamports;
  }
  return out;
};

/** A swap's whole fee in lamports at its price, rounded up: a cost is never said smaller than it was. */
function swapFeeLamports(solIsX: boolean, swap: Extract<ProEventRecord, { name: "swap" }>): bigint {
  const fee = raw(swap.feeRaw) ?? 0n;
  const sqrt = raw(swap.sqrtPrice) ?? 0n;
  if (fee === 0n) return 0n;
  const inSol = swap.feeOnX === solIsX;
  if (inSol) return fee;
  if (sqrt <= 0n) return 0n;
  /* The fee in the other coin, valued in SOL at the swap's price, plus one for the rounding down. */
  return (solIsX ? xForY(fee, sqrt) : yForX(fee, sqrt)) + 1n;
}

/**
 * One more transaction of the position's account, oldest first. A transaction already folded (at or before the
 * cursor) changes nothing.
 */
export function foldProTx(fold: ProFold, tx: ProTxRecord): ProFold {
  if (fold.cursor && (tx.slot < fold.cursor.slot || tx.signature === fold.cursor.signature)) return fold;
  const events = tx.events;
  const open = events.find((event): event is Extract<ProEventRecord, { name: "open" }> => event.name === "open");
  const opener = fold.opener ?? open?.owner ?? null;
  const pick = (name: "add" | "remove" | "claim") => events.filter((event): event is Extract<ProEventRecord, { name: typeof name }> => event.name === name);
  const add = sumOf(fold.solIsX, pick("add"));
  const remove = sumOf(fold.solIsX, pick("remove"));
  const claim = sumOf(fold.solIsX, pick("claim"));
  const mine = opener !== null && tx.feePayer === opener;

  let costs = BigInt(fold.costsLamports) + (mine ? BigInt(Math.max(0, Math.trunc(tx.feeLamports))) : 0n);
  /* The opening's swap — Zap's, in the same transaction — is a cost of what went in; one after the opening is not. */
  if (!fold.acted && opener !== null) {
    for (const event of events) if (event.name === "swap" && event.user === opener) costs += swapFeeLamports(fold.solIsX, event);
  }
  let rent = BigInt(fold.rentLamports);
  if (open && fold.opener === null) rent = raw(tx.rentLamports) ?? 0n;

  let inX = BigInt(fold.in.xRaw);
  let inY = BigInt(fold.in.yRaw);
  let inLamports = BigInt(fold.in.lamports);
  let added = BigInt(fold.addedLamports);
  let collected = BigInt(fold.collectedLamports);
  let changed = fold.changed;
  let openedAt = fold.openedAt;
  let moving = changed ? null : (fold.moving ?? null);
  const touched = add.lamports > 0n || remove.lamports > 0n || claim.lamports > 0n || add.x + add.y + remove.x + remove.y + claim.x + claim.y > 0n;

  /* A move's «out» whose «in» did not come within the window: it was a withdrawal after all. */
  if (moving && tx.slot - moving.slot > MOVE_PAIR_SLOTS) {
    changed = true;
    moving = null;
  }
  if (!add.priced || !remove.priced || !claim.priced) changed = true;
  else if (touched && !changed) {
    /* A held «out» and this transaction are one move: what left there and what comes back here. */
    const held = moving;
    /* The coins of what left and of the fees taken — where a held «out» kept its own; else its lamports stand. */
    const coins = held === null || (!!held.outRaw && !!held.feesRaw);
    const outX = remove.x + (held?.outRaw ? BigInt(held.outRaw.x) : 0n);
    const outY = remove.y + (held?.outRaw ? BigInt(held.outRaw.y) : 0n);
    const feesX = claim.x + (held?.feesRaw ? BigInt(held.feesRaw.x) : 0n);
    const feesY = claim.y + (held?.feesRaw ? BigInt(held.feesRaw.y) : 0n);
    let out = remove.lamports + (held ? BigInt(held.outLamports) : 0n);
    let fees = claim.lamports + (held ? BigInt(held.feesLamports) : 0n);
    if (out > 0n && add.lamports === 0n) {
      /*
       * Liquidity left and nothing came back: a part of what went in is gone, and which part cannot be told — unless it
       * comes back within the window (a keeper's move in two transactions). Held till then, never counted meanwhile.
       */
      moving = {
        slot: held?.slot ?? tx.slot,
        at: held ? held.at : tx.blockTime === null ? null : tx.blockTime * 1000,
        outLamports: out.toString(),
        feesLamports: fees.toString(),
        ...(coins ? { outRaw: { x: outX.toString(), y: outY.toString() }, feesRaw: { x: feesX.toString(), y: feesY.toString() } } : {}),
      };
    } else {
      moving = null;
      /*
       * A move weighed in one price: what left — here, or in the «out» held for it — and the fees taken with it, at the
       * price this deposit came in at. The price moving between a move's two legs is neither new money nor money taken out.
       */
      if (out > 0n && add.lamports > 0n && add.sqrt > 0n && coins) {
        out = lamportsAt(fold.solIsX, outX, outY, add.sqrt) ?? out;
        fees = lamportsAt(fold.solIsX, feesX, feesY, add.sqrt) ?? fees;
      }
      const net = add.lamports - out;
      /* Of what came in, the part the fees taken here account for went back in: «added». The rest of the fees went to the wallet. */
      const back = min(max(net, 0n), fees);
      added += back;
      collected += fees - back;
      const extra = net - back;
      const tolerance = max((max(add.lamports, out) * MOVE_TOLERANCE_BPS) / 10_000n, MOVE_FLOOR_LAMPORTS);
      if (out === 0n && fees === 0n && add.lamports > 0n) {
        /* A deposit: exactly what it put in. */
        inX += add.x;
        inY += add.y;
        inLamports += add.lamports;
        openedAt ??= tx.blockTime === null ? null : tx.blockTime * 1000;
      } else if (extra > tolerance) {
        /* More came in than the fees and what left: new money, in the deposit's own proportion. */
        inX += (add.x * extra) / add.lamports;
        inY += (add.y * extra) / add.lamports;
        inLamports += extra;
      } else if (extra < -tolerance) {
        changed = true;
      }
    }
  }
  const acted = fold.acted || claim.lamports > 0n || remove.lamports > 0n;
  return {
    ...fold,
    opener,
    openedAt,
    in: { xRaw: inX.toString(), yRaw: inY.toString(), lamports: inLamports.toString() },
    addedLamports: added.toString(),
    collectedLamports: collected.toString(),
    costsLamports: costs.toString(),
    rentLamports: rent.toString(),
    acted,
    changed,
    moving: changed ? null : moving,
    cursor: { signature: tx.signature, slot: tx.slot },
    txs: fold.txs + 1,
  };
}

/**
 * A held «out» after a read that went through to `readToMs` (ms): past `MOVE_SETTLE_MS` from it, no «in» came — the
 * entry is `changed`. Before that the fold stands as it is. An «out» whose block time the node did not keep takes this
 * read's time for its own — later than it landed, so it is never settled early — and a later read settles it.
 */
export function settleProMove(fold: ProFold, readToMs: number): ProFold {
  const moving = fold.moving ?? null;
  if (!moving || fold.changed) return fold;
  if (moving.at === null) return { ...fold, moving: { ...moving, at: readToMs } };
  if (readToMs - moving.at <= MOVE_SETTLE_MS) return fold;
  return { ...fold, changed: true, moving: null };
}

/** A whole history, oldest first, from a fold already made or from the start. */
export function foldPro(start: ProFold, txs: readonly ProTxRecord[]): ProFold {
  return [...txs].sort((a, b) => a.slot - b.slot).reduce(foldProTx, start);
}

/** The opening's swap sent as a transaction of its own just before the opening: its network fee and its pool fee. */
export function foldProPreSwap(fold: ProFold, tx: Pick<ProTxRecord, "feeLamports" | "feePayer" | "events">): ProFold {
  if (fold.opener === null || tx.feePayer !== fold.opener) return fold;
  const swaps = tx.events.filter((event): event is Extract<ProEventRecord, { name: "swap" }> => event.name === "swap" && event.user === fold.opener);
  if (!swaps.length) return fold;
  const fee = swaps.reduce((sum, swap) => sum + swapFeeLamports(fold.solIsX, swap), 0n);
  return { ...fold, costsLamports: (BigInt(fold.costsLamports) + BigInt(Math.max(0, Math.trunc(tx.feeLamports))) + fee).toString() };
}

/** The fold as the device's entry (`ProLedger`) and its status; no entry where no deposit was seen. */
export function proEntryOf(fold: ProFold): Readonly<{ status: EntryStatus; ledger: ProLedger | null }> {
  /* A move's «out» waiting for its «in»: neither the entry nor a withdrawal yet. */
  if (fold.openedAt === null || BigInt(fold.in.lamports) <= 0n || (!fold.changed && fold.moving)) return { status: "unknown", ledger: null };
  const ledger: ProLedger = {
    nftMint: fold.nftMint,
    pool: fold.pool,
    openedAt: fold.openedAt,
    in: { ...fold.in },
    addedLamports: fold.addedLamports,
    collectedLamports: fold.collectedLamports,
    costsLamports: fold.costsLamports,
    rentLamports: fold.rentLamports,
    lost: false,
  };
  return { status: fold.changed ? "changed" : "known", ledger };
}

/**
 * Whether a value read back from the database is a fold of this position: under its own standard, or under the one kept
 * before it (`ENTRY_STANDARD`) — such a fold is taken as it is (`asProFold` gives it this standard's mark).
 */
export function isProFold(value: unknown, nftMint: string): value is ProFold {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const amounts = v.in as Record<string, unknown> | undefined;
  const cursor = v.cursor as Record<string, unknown> | null | undefined;
  const moving = v.moving as Record<string, unknown> | null | undefined;
  const pair = (value: unknown) => value === undefined || (!!value && typeof value === "object" && [(value as Record<string, unknown>).x, (value as Record<string, unknown>).y].every((entry) => typeof entry === "string" && RAW.test(entry)));
  const movingOk =
    moving === undefined ||
    moving === null ||
    (typeof moving === "object" &&
      typeof moving.slot === "number" &&
      Number.isSafeInteger(moving.slot) &&
      (moving.at === null || (typeof moving.at === "number" && Number.isFinite(moving.at))) &&
      [moving.outLamports, moving.feesLamports].every((entry) => typeof entry === "string" && RAW.test(entry)) &&
      pair(moving.outRaw) &&
      pair(moving.feesRaw));
  return (
    movingOk &&
    (v.standard === PRO_FOLD_STANDARD || v.standard === ENTRY_STANDARD) &&
    v.nftMint === nftMint &&
    typeof v.pool === "string" &&
    BASE58.test(v.pool) &&
    typeof v.solIsX === "boolean" &&
    (v.opener === null || (typeof v.opener === "string" && BASE58.test(v.opener))) &&
    (v.openedAt === null || (typeof v.openedAt === "number" && Number.isFinite(v.openedAt))) &&
    !!amounts &&
    typeof amounts === "object" &&
    [amounts.xRaw, amounts.yRaw, amounts.lamports, v.addedLamports, v.collectedLamports, v.costsLamports, v.rentLamports].every((entry) => typeof entry === "string" && RAW.test(entry)) &&
    typeof v.acted === "boolean" &&
    typeof v.changed === "boolean" &&
    (cursor === null || (!!cursor && typeof cursor.signature === "string" && typeof cursor.slot === "number")) &&
    typeof v.txs === "number"
  );
}

/** A fold read back (`isProFold`) under this standard's mark: what is kept again is never read by code from before it. */
export function asProFold(fold: ProFold): ProFold {
  return fold.standard === PRO_FOLD_STANDARD ? fold : { ...fold, standard: PRO_FOLD_STANDARD };
}

/* ── DLMM ────────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** One event of Meteora's index of a DLMM position: the coins in their own unit, their dollars at that block. */
export type DlmmEventRecord = Readonly<{
  signature: string;
  /** ms. */
  at: number;
  type: "add" | "remove" | "claim_fee" | "claim_reward";
  x: number;
  y: number;
  usd: number | null;
}>;

/** What went into a DLMM position — the fields of `lib/liquidity/catalog/track.ts`'s entry the result reads. */
export type DlmmEntry = Readonly<{ x: number; y: number; usd: number | null; claimedUsd: number; at: number }>;

/** A DLMM position's history, oldest first, folded: what went in, the fees taken, and whether a part of it left. */
export function foldDlmm(events: readonly DlmmEventRecord[]): Readonly<{ status: EntryStatus; entry: DlmmEntry | null }> {
  let x = 0;
  let y = 0;
  let usd: number | null = 0;
  let claimedUsd = 0;
  let at: number | null = null;
  let changed = false;
  const order: string[] = [];
  const bySignature = new Map<string, DlmmEventRecord[]>();
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const group = bySignature.get(event.signature);
    if (group) group.push(event);
    else {
      bySignature.set(event.signature, [event]);
      order.push(event.signature);
    }
  }
  for (const signature of order) {
    const group = bySignature.get(signature)!;
    const adds = group.filter((event) => event.type === "add");
    const removes = group.filter((event) => event.type === "remove");
    const claims = group.filter((event) => event.type === "claim_fee");
    const dollars = (list: readonly DlmmEventRecord[]): number | null => list.reduce<number | null>((sum, event) => (sum === null || event.usd === null ? null : sum + event.usd), 0);
    const claimed = dollars(claims);
    if (claimed === null) changed = true;
    else claimedUsd += claimed;
    if (!adds.length && !removes.length) continue;
    if (removes.length && !adds.length) {
      changed = true;
      continue;
    }
    const addUsd = dollars(adds);
    if (removes.length) {
      /* Taken out and put back in one transaction — a move of the range: neutral only within a sliver. */
      const removeUsd = dollars(removes);
      if (addUsd === null || removeUsd === null || Math.abs(addUsd - removeUsd) > Math.max(0.02 * Math.max(addUsd, removeUsd), 0.01)) changed = true;
      continue;
    }
    for (const event of adds) {
      x += event.x;
      y += event.y;
    }
    usd = usd === null || addUsd === null ? null : usd + addUsd;
    at ??= group[0]!.at;
  }
  if (at === null || !(x + y > 0)) return { status: "unknown", entry: null };
  const entry: DlmmEntry = { x, y, usd, claimedUsd, at };
  return { status: changed ? "changed" : "known", entry };
}

/** Meteora's historical events as the fold reads them; null for an answer that is not exactly that. */
export function dlmmEventsOf(body: unknown): DlmmEventRecord[] | null {
  if (!body || typeof body !== "object" || !Array.isArray((body as { events?: unknown }).events)) return null;
  const out: DlmmEventRecord[] = [];
  for (const item of (body as { events: unknown[] }).events) {
    if (!item || typeof item !== "object") return null;
    const v = item as Record<string, unknown>;
    const type = v.eventType;
    if (type !== "add" && type !== "remove" && type !== "claim_fee" && type !== "claim_reward") continue;
    const number = (value: unknown): number | null => {
      const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const x = number(v.amountX);
    const y = number(v.amountY);
    const at = number(v.blockTime);
    if (typeof v.signature !== "string" || x === null || y === null || at === null) return null;
    out.push({ signature: v.signature, at, type, x, y, usd: number(v.totalUsd) });
  }
  return out;
}

/** Whether a value read back from the database is a DLMM entry. */
export function isDlmmEntry(value: unknown): value is DlmmEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const finite = (key: string) => typeof v[key] === "number" && Number.isFinite(v[key] as number) && (v[key] as number) >= 0;
  return finite("x") && finite("y") && finite("claimedUsd") && finite("at") && (v.usd === null || finite("usd")) && (v.x as number) + (v.y as number) > 0;
}

/* ── the answer ──────────────────────────────────────────────────────────────────────────────────────────────────── */

export type ProEntryRow = Readonly<{ nftMint: string; status: EntryStatus; source: EntrySource | null; ledger: ProLedger | null }>;
export type DlmmEntryRow = Readonly<{ position: string; status: EntryStatus; source: EntrySource | null; entry: DlmmEntry | null }>;

/** `GET /api/city/earn/entries` — what went into each position asked for; one row for each, in the order asked. */
export type EntriesAnswer = Readonly<{ standard: typeof ENTRY_STANDARD; pro: readonly ProEntryRow[]; dlmm: readonly DlmmEntryRow[]; at: string }>;

/** The most positions of each kind one request asks about. */
export const ENTRIES_MOST = 24;

/** `pro=<nft>:<pool>,…` and `dlmm=<position>,…` of a request; null for anything else. */
export function entriesAsked(params: URLSearchParams): Readonly<{ pro: readonly Readonly<{ nftMint: string; pool: string }>[]; dlmm: readonly string[] }> | null {
  const list = (name: string) => (params.get(name) ?? "").split(",").filter(Boolean);
  const pro: { nftMint: string; pool: string }[] = [];
  for (const item of list("pro")) {
    const [nftMint, pool, rest] = item.split(":");
    if (!nftMint || !pool || rest !== undefined || !BASE58.test(nftMint) || !BASE58.test(pool)) return null;
    if (!pro.some((entry) => entry.nftMint === nftMint)) pro.push({ nftMint, pool });
  }
  const dlmm = [...new Set(list("dlmm"))];
  if (dlmm.some((position) => !BASE58.test(position))) return null;
  if (pro.length > ENTRIES_MOST || dlmm.length > ENTRIES_MOST || pro.length + dlmm.length === 0) return null;
  return { pro, dlmm };
}

/** An answer read back on the device; null for anything that is not one. */
export function readEntriesAnswer(body: unknown, isLedger: (value: unknown) => value is ProLedger): EntriesAnswer | null {
  if (!body || typeof body !== "object") return null;
  const v = body as Record<string, unknown>;
  if (v.standard !== ENTRY_STANDARD || !Array.isArray(v.pro) || !Array.isArray(v.dlmm) || typeof v.at !== "string") return null;
  const status = (value: unknown): value is EntryStatus => value === "known" || value === "changed" || value === "unknown";
  const source = (value: unknown): value is EntrySource | null => value === null || value === "chain" || value === "device";
  const pro: ProEntryRow[] = [];
  for (const item of v.pro as unknown[]) {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row.nftMint !== "string" || !status(row.status) || !source(row.source)) return null;
    const ledger = row.ledger === null ? null : isLedger(row.ledger) && row.ledger.nftMint === row.nftMint ? row.ledger : undefined;
    if (ledger === undefined) return null;
    pro.push({ nftMint: row.nftMint, status: row.status, source: row.source, ledger });
  }
  const dlmm: DlmmEntryRow[] = [];
  for (const item of v.dlmm as unknown[]) {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row.position !== "string" || !status(row.status) || !source(row.source)) return null;
    const entry = row.entry === null ? null : isDlmmEntry(row.entry) ? row.entry : undefined;
    if (entry === undefined) return null;
    dlmm.push({ position: row.position, status: row.status, source: row.source, entry });
  }
  return { standard: ENTRY_STANDARD, pro, dlmm, at: v.at };
}
