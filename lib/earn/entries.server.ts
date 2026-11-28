/**
 * The engine's answer of what went into pool positions: read from the chain, kept in the store
 * (`./entries-store.ts`), and — where the chain cannot say — the entry the opening device wrote with its proven wallet.
 *
 * - **DLMM Pro** (`readProEntry`). The position's account is derived from its NFT; its signatures, oldest first, are
 *   each read once and folded (`./entries.ts`). The fold is kept with where it was read to, so the next read lists only
 *   what landed since. The opening's swap sent as a transaction of its own is found just before the opening among the
 *   opener's own signatures. **Budgets**, so nobody's curiosity spends the node: a few pages of signatures, a few dozen
 *   transactions a read; a longer history is read over the next reads — listed down from where the last read stopped
 *   (`ProBack`), then folded up from its oldest — and until it is whole the answer says it is not known —
 *   never a part counted as the whole. A transaction the node does not give stops the read where it is: the fold never
 *   skips one.
 * - **DLMM** (`readDlmmEntry`). Meteora's index of the position's events, folded; kept only for a proven wallet's own
 *   positions.
 * - **A device's entry** (`acceptDeviceEntries`). Only the proven wallet's own, only for positions it holds now on the
 *   chain, only in the shape the device keeps. It never replaces the chain's; it answers only where the chain's read
 *   says nothing.
 *
 * What the chain is asked through is handed in (`ProChain`, `DlmmHistory`), so the tests run on their own chain; the
 * deployed wiring is `./entries-node.server.ts`. Reads only: nothing here signs or sends, and no key is held.
 */

import { isProLedger, type ProLedger } from "../portfolio/pool-result.ts";
import {
  asProFold,
  ENTRIES_MOST,
  ENTRY_STANDARD,
  foldDlmm,
  foldProPreSwap,
  foldProTx,
  isDlmmEntry,
  isProFold,
  proEntryOf,
  proFoldStart,
  settleProMove,
  type DlmmEntry,
  type DlmmEntryRow,
  type DlmmEventRecord,
  type EntriesAnswer,
  type EntryStatus,
  type ProEntryRow,
  type ProEventRecord,
  type ProFold,
  type ProTxRecord,
} from "./entries.ts";
import { DEVICE_TOUCH_MS, type EntryNetwork, type EntryStore, type StoredEntry } from "./entries-store.ts";

/** A signature as the node's list gives it, newest first. */
export type ChainListing = Readonly<{ signature: string; slot: number; err: unknown }>;

/** The chain as the Pro reader asks it. */
export type ProChain = Readonly<{
  /** The account of a position's NFT. */
  positionOf(nftMint: string): string;
  /**
   * Of these NFTs, those whose position stands on the chain, and the pool it names — one read for all. A history is
   * walked only where it names the pool asked: a mint at random or a pool not its own costs the node nothing more.
   * Without it (the tests' own chain), every position asked is taken to stand.
   */
  pools?(nftMints: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** One page of an address's signatures, newest first. */
  list(address: string, options: Readonly<{ limit: number; before?: string; until?: string }>): Promise<readonly ChainListing[]>;
  /** A landed transaction cut to one position's events and its pool's swaps; null — the node does not keep it. */
  record(signature: string, position: Readonly<{ nftMint: string; pool: string }>): Promise<ProTxRecord | null>;
}>;

/** A DLMM Pro event as the venue's decoder gives it (`events.decode`): its name, its plain fields, a swap's signer. */
export type ProChainEvent = Readonly<{ name: string; data: Readonly<Record<string, unknown>>; user: string | null }>;

/**
 * A DLMM position's events from Meteora's index, oldest first; null — the index did not answer. With `at` — when the
 * index said it (a kept answer is as old as its asking); events alone are taken as said when asked.
 */
export type DlmmHistory = (position: string, options?: Readonly<{ fresh?: boolean }>) => Promise<readonly DlmmEventRecord[] | DlmmIndexed | null>;
export type DlmmIndexed = Readonly<{ events: readonly DlmmEventRecord[]; at: number }>;

const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" || typeof value === "bigint" ? String(value) : "0");

/**
 * A landed transaction cut to one position: its own events, the swaps of its pool, the network's fee and who paid it,
 * and — for the transaction that opened it — what the position, its NFT and the NFT's account hold.
 */
export function proRecordOf(
  tx: Readonly<{ signature: string; slot: number; blockTime: number | null; fee: number; keys: readonly string[]; postBalances: readonly number[] }>,
  events: readonly ProChainEvent[],
  position: Readonly<{ nftMint: string; pool: string; account: string }>,
  nftAccountOf: (nftMint: string, owner: string) => string,
): ProTxRecord {
  const out: ProEventRecord[] = [];
  let rentLamports: string | null = null;
  for (const event of events) {
    const data = event.data as Record<string, unknown>;
    if (data.pool !== position.pool) continue;
    if (event.name === "evtSwap") {
      const fee = ["mmFee", "protocolFee", "limitOrderFee", "hostFee", "partnerFee"].reduce((sum, key) => sum + (/^\d+$/.test(text(data[key])) ? BigInt(text(data[key])) : 0n), 0n);
      out.push({ name: "swap", user: event.user, feeRaw: fee.toString(), feeOnX: data.feesOnTokenX === true, sqrtPrice: text(data.preSqrtPrice) });
      continue;
    }
    if (data.nftMint !== position.nftMint) continue;
    if (event.name === "evtOpenPosition" && typeof data.owner === "string") {
      out.push({ name: "open", owner: data.owner });
      const at = (address: string) => {
        const index = tx.keys.indexOf(address);
        return index >= 0 ? (tx.postBalances[index] ?? 0) : 0;
      };
      rentLamports = String(at(position.account) + at(position.nftMint) + at(nftAccountOf(position.nftMint, data.owner)));
    } else if (event.name === "evtAddLiquidity" || event.name === "evtRemoveLiquidity" || event.name === "evtClaimFee") {
      out.push({ name: event.name === "evtAddLiquidity" ? "add" : event.name === "evtRemoveLiquidity" ? "remove" : "claim", xRaw: text(data.amountX), yRaw: text(data.amountY), sqrtPrice: text(data.currentSqrtPrice) });
    }
  }
  return { signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime, feeLamports: tx.fee, feePayer: tx.keys[0] ?? null, events: out, ...(rentLamports !== null ? { rentLamports } : {}) };
}

export type ProLimits = Readonly<{
  /** Signatures in one page of the node's list (its most is 1 000). */
  page: number;
  /** Pages listed in one read (two at least, `walkPro`): a longer history is listed down over the next reads. */
  pages: number;
  /** Transactions one read of one position reads. */
  reads: number;
  /** Transactions read at once. */
  concurrency: number;
  /** How close before the opening its swap may stand, slots (about a minute). */
  swapSlots: number;
}>;

export const PRO_LIMITS: ProLimits = { page: 1_000, pages: 3, reads: 40, concurrency: 4, swapSlots: 150 };

/** A position read whole and read again only after this; at once where the person just acted (`fresh`). */
export const FRESH_MS = 120_000;
/** A history that said nothing yet (Meteora's index a few seconds behind, a read cut short) is asked again sooner. */
export const UNKNOWN_FRESH_MS = 20_000;

/**
 * Where a history longer than one read's pages is listed down to, kept between reads with the fold: the node
 * lists an account's signatures newest first only, so a history of thousands since the cursor is walked down a few pages
 * a read, and then folded up from its oldest, one page's stretch at a time.
 *
 * `marks` — signatures newer than the cursor, newest first: each the last of a full page listed from the one before it
 * (the first — from the newest). The next stretch to fold is what stands between the last mark and the cursor.
 * `bottom` — that stretch is known to reach down to the cursor; else the next read goes on down from the last mark.
 * `page` — the page the marks were laid with: a mark stands for a full page of exactly that many, so marks laid
 * with another page (a release that changed `PRO_LIMITS.page`) are listed again, never trusted.
 * `to` — read to: the newest transaction gone through above the fold's cursor. A failed transaction folds
 * nothing and never moves the cursor, so a long run of them would be listed again on every read; the listing goes on from
 * here instead. null — the cursor is where it was read to.
 */
export type ProBack = Readonly<{ marks: readonly string[]; bottom: boolean; page: number; to: ProPlace | null }>;

/** A transaction's place in the position's history. */
export type ProPlace = Readonly<{ signature: string; slot: number }>;

export type ProWalk = Readonly<{ fold: ProFold; complete: boolean; back: ProBack | null }>;

/** The most marks kept: past them (a hundred pages behind the cursor) a history is not walked, and stays not known. */
export const BACK_MARKS_MOST = 100;
const SIGNATURE = /^[0-9A-Za-z]{1,100}$/;

/**
 * Whether a value read back from the database is where a walk stopped — and, given the fold's `cursor`, where a walk of
 * that fold stopped: what it was read to never stands below the cursor, so a pair that does not belong
 * together is not taken — listed from there, it would fold again what the fold already holds.
 */
export function isProBack(value: unknown, cursor: ProPlace | null = null): value is ProBack {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const to = v.to as Record<string, unknown> | null | undefined;
  const toOk = to === null || (!!to && typeof to === "object" && typeof to.signature === "string" && SIGNATURE.test(to.signature) && typeof to.slot === "number" && Number.isSafeInteger(to.slot) && to.slot >= 0 && !(cursor !== null && to.slot < cursor.slot));
  return (
    Array.isArray(v.marks) &&
    v.marks.length <= BACK_MARKS_MOST &&
    v.marks.every((mark) => typeof mark === "string" && SIGNATURE.test(mark)) &&
    typeof v.bottom === "boolean" &&
    typeof v.page === "number" &&
    Number.isSafeInteger(v.page) &&
    v.page > 0 &&
    toOk &&
    (v.marks.length > 0 || to !== null)
  );
}

const failed = (row: ChainListing) => row.err !== null && row.err !== undefined;
const placeOf = (row: ChainListing): ProPlace => ({ signature: row.signature, slot: row.slot });

/**
 * Reads what landed on a position's account since `start` was folded, oldest first, within the limits; `back` — where
 * the last read stopped listing and what it read to. `complete` — everything up to the newest was gone through; otherwise
 * the fold stands where the read stopped, `back` says where the listing stands, and the next read goes on from there —
 * down a history longer than one read's pages, never from the newest again. A failed transaction is gone through without
 * a read: it folds nothing.
 */
export async function walkPro(start: ProFold, chain: ProChain, limits: ProLimits = PRO_LIMITS, inTime: () => boolean = () => true, handed: ProBack | null = null): Promise<ProWalk> {
  const address = chain.positionOf(start.nftMint);
  /* Where a walk stopped below this fold's cursor is not this fold's: listed again from the newest. */
  const back = handed?.to && start.cursor && handed.to.slot < start.cursor.slot ? null : handed;
  /* Marks laid with another page are not this page's: listed again. Where the history was read to stands whatever the page. */
  const same = back !== null && back.page === limits.page;
  const marks = same ? [...back.marks] : [];
  let bottom = same ? back.bottom : false;
  let to: ProPlace | null = back?.to ?? null;
  let fold = start;
  let lists = 0;
  let reads = 0;
  /*
   * At least two listings a read: a full page from the newest may be exactly what stands above the cursor, and only a
   * second listing below it shows that — with one, such a read would lay the same mark again on every read and never end.
   */
  const most = Math.max(limits.pages, 2);
  const backOf = (): ProBack | null => (marks.length || to ? { marks: [...marks], bottom: marks.length > 0 && bottom, page: limits.page, to } : null);
  const stopped = (): ProWalk => ({ fold, complete: false, back: backOf() });
  /* Where the history was read to: past the failed ones above the cursor, else the cursor. */
  const floorOf = (): ProPlace | null => to ?? fold.cursor;
  /* The pages listed in this read, by the mark they were listed from ("" — the newest): the stretch above a mark folded. */
  const pages = new Map<string, readonly ChainListing[]>();
  for (;;) {
    const before = marks.at(-1);
    let rows = pages.get(before ?? "");
    if (!rows) {
      /* Past the read's pages or the answer's budget the read stops where it is: what was folded stands. */
      if (lists >= most || reads >= limits.reads || ((lists > 0 || reads > 0) && !inTime())) return stopped();
      const until = floorOf()?.signature;
      try {
        rows = await chain.list(address, { limit: limits.page, ...(before ? { before } : {}), ...(until ? { until } : {}) });
      } catch (error) {
        /* A node that refused: what this read already went through is kept; one that never answered is the caller's. */
        if (lists === 0 && reads === 0) throw error;
        return stopped();
      }
      lists += 1;
      pages.set(before ?? "", rows);
      /*
       * A full page: more may stand below it, so the listing goes on down — except below a mark whose stretch is known to
       * reach the cursor (then a full page is that stretch). From the newest, something may have landed since: down again.
       */
      if (rows.length >= limits.page && !(bottom && before !== undefined)) {
        /* A history past the marks kept is not walked: never a part counted as the whole. */
        if (marks.length >= BACK_MARKS_MOST) return stopped();
        marks.push(rows[rows.length - 1]!.signature);
        bottom = false;
        continue;
      }
    }
    /*
     * The stretch between this mark (or the newest) and where the history was read to, oldest first. A page kept from
     * earlier in this read may reach below where the read has since got to (a mark laid again from a newer listing): it is
     * cut there — by its place in the page, not by slot, since two transactions of one slot are told apart only by order.
     */
    bottom = true;
    const floor = floorOf();
    const cut = floor ? rows.findIndex((row) => row.signature === floor.signature) : -1;
    const stretch = (cut >= 0 ? rows.slice(0, cut) : rows).filter((row) => !(floor && (row.slot < floor.slot || row.signature === floor.signature))).reverse();
    for (let at = 0; at < stretch.length; ) {
      /* A failed transaction folds nothing: gone through — read to it, the next read lists from above it. */
      if (failed(stretch[at]!)) {
        to = placeOf(stretch[at]!);
        at += 1;
        continue;
      }
      if (reads >= limits.reads || (reads > 0 && !inTime())) return stopped();
      /* The next few that landed, with the failed among them, in their order. */
      const room = Math.min(limits.concurrency, limits.reads - reads);
      const batch: ChainListing[] = [];
      for (let landed = 0; at + batch.length < stretch.length && landed < room; ) {
        const row = stretch[at + batch.length]!;
        batch.push(row);
        if (!failed(row)) landed += 1;
      }
      const wanted = batch.filter((row) => !failed(row));
      /* A record the node refused (a 429 among them) is one it did not give: the read stops there, what went before is kept. */
      const records = await Promise.all(wanted.map((row) => chain.record(row.signature, { nftMint: start.nftMint, pool: start.pool }).catch(() => null)));
      reads += wanted.length;
      const bySignature = new Map(wanted.map((row, index) => [row.signature, records[index] ?? null] as const));
      for (const row of batch) {
        at += 1;
        if (failed(row)) {
          to = placeOf(row);
          continue;
        }
        const record = bySignature.get(row.signature) ?? null;
        /* The node did not give it: the fold stops here and never skips one. */
        if (!record) return stopped();
        const opening = fold.opener === null && record.events.some((event) => event.name === "open");
        let next = foldProTx(fold, record);
        if (opening && next.opener !== null && !record.events.some((event) => event.name === "swap" && event.user === next.opener)) {
          /*
           * The opening's swap could not be looked for (the node refused, its share spent, a candidate not
           * given): the read stops before the opening — folded without it, its costs would be short for good.
           */
          const withSwap = await withPreSwap(next, record, chain, limits).catch(() => null);
          if (!withSwap) return stopped();
          next = withSwap;
        }
        fold = next;
        /* Folded: the cursor is where it was read to — unless the record named another place than its listing. */
        to = fold.cursor?.signature === row.signature ? null : placeOf(row);
      }
    }
    /* The stretch from the newest gone through whole: read to today. Else the stretch above the mark is next. */
    if (before === undefined) return { fold, complete: true, back: backOf() };
    marks.pop();
  }
}

/**
 * The opening's swap sent just before it, by the opener in the same pool: its fees are the opening's costs. null — it
 * could not be looked for whole (a candidate the node did not give); a list the node refused throws. Either is the
 * caller's to stop on: only a look that went through every candidate says there was no such swap.
 */
async function withPreSwap(fold: ProFold, opening: ProTxRecord, chain: ProChain, limits: ProLimits): Promise<ProFold | null> {
  const before = await chain.list(fold.opener!, { limit: 4, before: opening.signature });
  for (const row of before) {
    if (opening.slot - row.slot > limits.swapSlots) break;
    if (row.err !== null && row.err !== undefined) continue;
    const record = await chain.record(row.signature, { nftMint: fold.nftMint, pool: fold.pool });
    if (!record) return null;
    if (record.events.some((event) => event.name === "swap" && event.user === fold.opener)) return foldProPreSwap(fold, record);
  }
  return fold;
}

type ProPayload = ProWalk;
const proPayloadOf = (row: StoredEntry | undefined, nftMint: string, pool: string): ProPayload | null => {
  const payload = row?.payload as { fold?: unknown; complete?: unknown; back?: unknown } | null | undefined;
  if (!payload || !isProFold(payload.fold, nftMint) || payload.fold.pool !== pool || typeof payload.complete !== "boolean") return null;
  /*
   * Where the listing stood is kept only with the fold it was listed for; anything else is listed again. A fold kept
   * under the standard before this one is read as it is and kept again under this one (`asProFold`).
   */
  return { fold: asProFold(payload.fold), complete: payload.complete, back: isProBack(payload.back, payload.fold.cursor) ? payload.back : null };
};

export type EntriesDeps = Readonly<{
  /** The DLMM Pro network served here; null — DLMM Pro is closed, its positions are answered from the store alone. */
  proNetwork: EntryNetwork | null;
  /** Whether DLMM positions are read here (mainnet's, from Meteora's index). */
  dlmmOpen: boolean;
  store: EntryStore;
  chain: ProChain | null;
  dlmmHistory: DlmmHistory | null;
  /** Which side of a pool SOL is on; null — not a pool of SOL. */
  solIsXOf: (pool: string) => Promise<boolean | null>;
  now?: () => number;
  limits?: ProLimits;
  /** How long one answer may spend reading the chain, ms (`ANSWER_BUDGET_MS`). */
  budgetMs?: number;
  /**
   * When each Pro position (`<nft>:<pool>`) was last walked without coming to a figure — kept by the process: such a
   * position is walked again no sooner than `ATTEMPT_MS`, whoever asks. Without it, every ask may walk.
   */
  attempts?: Map<string, number>;
  /**
   * What the proven wallet holds now on the chain: the index's DLMM rows are kept only for its own positions —
   * asked once an answer, and only where a row would be kept. Without it, no DLMM row is kept; the index still answers.
   */
  holdings?: Holdings | null;
  /**
   * Runs work after the answer has left (the route hands Next's `after`): what the proven wallet holds is read
   * and its DLMM rows kept there, never within the answer's budget. Without it, that is waited for within what is left.
   */
  later?: ((task: () => Promise<void>) => void) | null;
}>;

/** How long the work after the answer waits for what the wallet holds. */
export const HOLDINGS_LATER_MS = 12_000;

/** A Pro position whose walk came to no figure is walked again no sooner than this. */
export const ATTEMPT_MS = 60_000;
const ATTEMPTS_MOST = 5_000;

const age = (row: StoredEntry | undefined, now: number) => (row ? now - row.checkedAt : Infinity);

/** What the device's row says, where it is the device's shape. */
const deviceProOf = (row: StoredEntry | undefined, nftMint: string, owner: string | null): ProLedger | null => (row && owner !== null && row.owner === owner && isProLedger(row.payload) && row.payload.nftMint === nftMint && !row.payload.lost ? row.payload : null);
const deviceDlmmOf = (row: StoredEntry | undefined, owner: string | null): DlmmEntry | null => (row && owner !== null && row.owner === owner && isDlmmEntry(row.payload) ? row.payload : null);

/** How long one answer may spend reading the chain: past it, a position not kept yet is answered as not known. */
export const ANSWER_BUDGET_MS = 15_000;
/** `fresh` from a wallet that did not prove itself reads a position again no sooner than this after its last read. */
export const FRESH_FLOOR_MS = 15_000;
/** What was kept answers as today's no longer than this without a read that went through: older, it is not known today. */
export const KEPT_MOST_MS = 10 * 60_000;
/** DLMM positions read from Meteora's index at once: its quota is the deployment's, not this request's. */
export const DLMM_AT_ONCE = 4;

/*
 * What the store keeps is only what was seen: a Pro fold that saw its opening — or that went on through the history of
 * a position the chain says stands in the pool asked — and a DLMM entry the index gave. A position that says nothing —
 * a mint at random, a pool that is not its own — is answered as not known and kept nowhere, so nobody's request writes
 * rows for positions that do not exist. A walk that came to no figure is not tried again for `ATTEMPT_MS`, whoever asks.
 */

/** One Pro position: the store's fold where fresh, else the chain read on from where it stopped. */
async function readProEntry(asked: Readonly<{ nftMint: string; pool: string }>, rows: readonly StoredEntry[], deps: EntriesDeps, now: number, fresh: boolean, writes: Omit<StoredEntry, "checkedAt">[], owner: string | null, inTime: () => boolean, stands: boolean, confirmed: boolean): Promise<ProEntryRow> {
  const chainRow = rows.find((row) => row.kind === "pro" && row.position === asked.nftMint && row.source === "chain");
  const deviceRow = rows.find((row) => row.kind === "pro" && row.position === asked.nftMint && row.source === "device");
  let kept = proPayloadOf(chainRow, asked.nftMint, asked.pool);
  /*
   * A fold kept before a keeper's move in two transactions was known (no `moving` in it) took such a move for a
   * withdrawal: one that says `changed` is walked once more from the start — within the same budgets, a long history on
   * from where it stops over the next reads, not known till it is whole. The fold walked again carries `moving` and is
   * never walked so again.
   */
  const before402 = kept !== null && kept.fold.changed && !("moving" in kept.fold);
  const window = kept?.complete && proEntryOf(kept.fold).status !== "unknown" && !before402 ? FRESH_MS : UNKNOWN_FRESH_MS;
  const attemptKey = `${asked.nftMint}:${asked.pool}`;
  const tried = deps.attempts?.get(attemptKey);
  const resting = tried !== undefined && now - tried < ATTEMPT_MS;
  const rest = () => {
    if (!deps.attempts) return;
    if (deps.attempts.size >= ATTEMPTS_MOST) deps.attempts.delete(deps.attempts.keys().next().value!);
    deps.attempts.set(attemptKey, now);
  };
  /*
   * `fresh` asks for today: what was kept from before the person's action answers it only where a walk read to today. And
   * what was kept answers as today's only while it is young (`KEPT_MOST_MS`) — older, only after a read that went through.
   */
  let today = !fresh && age(chainRow, now) < KEPT_MOST_MS;
  /* Walked only where a position of the pool asked stands on the chain, and not again soon after a walk that came to nothing. */
  if (deps.chain && stands && !resting && inTime() && (!kept || fresh || age(chainRow, now) >= window)) {
    try {
      const solIsX = kept?.fold.solIsX ?? (await deps.solIsXOf(asked.pool));
      if (solIsX !== null) {
        const start = kept && !before402 ? kept.fold : proFoldStart(asked.nftMint, asked.pool, solIsX);
        const read = await walkPro(start, deps.chain, deps.limits ?? PRO_LIMITS, inTime, kept && !before402 ? kept.back : null);
        /* Read to today: a move's «out» whose «in» never came within its window is a withdrawal. */
        const walked: ProWalk = read.complete ? { ...read, fold: settleProMove(read.fold, now) } : read;
        /*
         * A walk that could not read to today — a history too long to list, the node's share spent — leaves the position
         * not known: the figure from before is never told as today's. The fold stands where it was read to.
         */
        kept = walked;
        today = walked.complete;
        if (walked.fold.opener !== null || confirmed) writes.push({ kind: "pro", position: asked.nftMint, source: "chain", status: walked.complete ? proEntryOf(walked.fold).status : "unknown", payload: walked, owner: null });
        const figure = walked.complete && walked.fold.opener !== null && proEntryOf(walked.fold).status !== "unknown";
        /*
         * A move's «out» read to today, its «in» not landed yet: not a walk that came to nothing — it is read
         * again as soon as anything not known (`UNKNOWN_FRESH_MS`), never rested a minute on every move of the range.
         */
        const moving = walked.complete && walked.fold.opener !== null && !walked.fold.changed && !!walked.fold.moving;
        if (figure || moving) deps.attempts?.delete(attemptKey);
        else rest();
      }
    } catch {
      /* The node did not answer: what was kept stands as kept — never as today's to a `fresh` ask. */
      rest();
    }
  }
  /* Only a history that shows its opening says what went in: a later deposit alone is no record of it. */
  if (today && kept?.complete && kept.fold.opener !== null) {
    const { status, ledger } = proEntryOf(kept.fold);
    if (status !== "unknown") return { nftMint: asked.nftMint, status, source: "chain", ledger };
  }
  const device = deviceProOf(deviceRow, asked.nftMint, owner);
  return device ? { nftMint: asked.nftMint, status: "known", source: "device", ledger: device } : { nftMint: asked.nftMint, status: "unknown", source: null, ledger: null };
}

/** One DLMM position: the store's entry where fresh, else Meteora's index folded again. */
async function readDlmmEntry(position: string, rows: readonly StoredEntry[], deps: EntriesDeps, now: number, fresh: boolean, writes: Omit<StoredEntry, "checkedAt">[], owner: string | null): Promise<DlmmEntryRow> {
  const chainRow = rows.find((row) => row.kind === "dlmm" && row.position === position && row.source === "chain");
  const deviceRow = rows.find((row) => row.kind === "dlmm" && row.position === position && row.source === "device");
  let status: EntryStatus = chainRow?.status ?? "unknown";
  let entry: DlmmEntry | null = chainRow && isDlmmEntry(chainRow.payload) ? dlmmEntryOnly(chainRow.payload) : null;
  const window = chainRow && status !== "unknown" ? FRESH_MS : UNKNOWN_FRESH_MS;
  /* `fresh` asks for today: what was kept answers it only where the index was read now; and as today's only while young. */
  let today = !fresh && age(chainRow, now) < KEPT_MOST_MS;
  if (deps.dlmmHistory && (!chainRow || fresh || age(chainRow, now) >= window)) {
    const askedAt = (deps.now ?? Date.now)();
    const said = await deps.dlmmHistory(position, { fresh }).catch(() => null);
    const indexed: DlmmIndexed | null = said === null ? null : Array.isArray(said) ? { events: said, at: askedAt } : (said as DlmmIndexed);
    if (indexed) {
      ({ status, entry } = foldDlmm(indexed.events));
      today = true;
      /*
       * Kept for a wallet that proved itself, and of those only the positions it holds (`entriesAnswer` asks once): a
       * proven wallet naming addresses at random writes nothing. Anyone's read is answered from the index, not stored.
       * The row carries when the index said it (`readAt`): a write that comes late never covers a newer one.
       */
      if (entry !== null && owner !== null) writes.push({ kind: "dlmm", position, source: "chain", status, payload: { ...entry, readAt: indexed.at }, owner: null });
    }
  }
  if (today && status !== "unknown" && entry) return { position, status, source: "chain", entry };
  const device = deviceDlmmOf(deviceRow, owner);
  return device ? { position, status: "known", source: "device", entry: device } : { position, status: "unknown", source: null, entry: null };
}

/**
 * What went into each position asked for. A store that did not answer is passed over — the chain is read; a chain that
 * did not answer leaves what was kept; neither leaves the position unknown, never zero. `owner` — the wallet that proved
 * itself to this request, or null: a device's entry answers only for that wallet, and `fresh` from anyone else waits
 * `FRESH_FLOOR_MS` after a position's last read.
 */
export async function entriesAnswer(asked: Readonly<{ pro: readonly Readonly<{ nftMint: string; pool: string }>[]; dlmm: readonly string[]; fresh?: boolean; owner?: string | null }>, deps: EntriesDeps): Promise<EntriesAnswer> {
  const now = (deps.now ?? Date.now)();
  const started = Date.now();
  const budget = deps.budgetMs ?? ANSWER_BUDGET_MS;
  const inTime = () => Date.now() - started < budget;
  const owner = asked.owner ?? null;
  const pro = asked.pro.slice(0, ENTRIES_MOST);
  const dlmm = asked.dlmm.slice(0, ENTRIES_MOST);
  const read = async (network: EntryNetwork, keys: readonly Readonly<{ kind: "pro" | "dlmm"; position: string }>[]) => (keys.length ? deps.store.read(network, keys).catch(() => [] as readonly StoredEntry[]) : []);
  const proRows = deps.proNetwork ? await read(deps.proNetwork, pro.map((item) => ({ kind: "pro" as const, position: item.nftMint }))) : [];
  const dlmmRows = deps.dlmmOpen ? await read("mainnet", dlmm.map((position) => ({ kind: "dlmm" as const, position }))) : [];
  /* `fresh` reads again at once for the proven wallet; for anyone else, not sooner than the floor after the last read. */
  const freshFor = (kind: "pro" | "dlmm", position: string, rows: readonly StoredEntry[]) =>
    asked.fresh === true && (owner !== null || age(rows.find((row) => row.kind === kind && row.position === position && row.source === "chain"), now) >= FRESH_FLOOR_MS);
  const proWrites: Omit<StoredEntry, "checkedAt">[] = [];
  const dlmmWrites: Omit<StoredEntry, "checkedAt">[] = [];
  /* DLMM from Meteora's index beside the chain's Pro reads, a few at a time. */
  const dlmmOutAll = (async () => {
    const out: DlmmEntryRow[] = [];
    for (let at = 0; at < dlmm.length; at += DLMM_AT_ONCE) {
      const batch = dlmm.slice(at, at + DLMM_AT_ONCE);
      /* Past the answer's budget the index is not asked: what was kept answers. */
      const asked = at === 0 || inTime() ? deps : { ...deps, dlmmHistory: null };
      out.push(...(await Promise.all(batch.map((position) => (deps.dlmmOpen ? readDlmmEntry(position, dlmmRows, asked, now, freshFor("dlmm", position, dlmmRows), dlmmWrites, owner) : Promise.resolve<DlmmEntryRow>({ position, status: "unknown", source: null, entry: null }))))));
    }
    return out;
  })();
  /* Which of the Pro positions asked stand on the chain under the pool asked — one read; a node that does not answer walks none. */
  const standing = deps.proNetwork && deps.chain && pro.length ? (deps.chain.pools ? await deps.chain.pools(pro.map((item) => item.nftMint)).catch(() => new Map<string, string>()) : null) : new Map<string, string>();
  /* `confirmed` — the chain said it stands in the pool asked; without the read (the tests' own chain) it is only taken to. */
  const confirmed = (item: Readonly<{ nftMint: string; pool: string }>) => standing !== null && standing.get(item.nftMint) === item.pool;
  const stands = (item: Readonly<{ nftMint: string; pool: string }>) => standing === null || confirmed(item);
  /* One position after another: the node's budget is the deployment's, not this request's. */
  const proOut: ProEntryRow[] = [];
  for (const item of pro) proOut.push(deps.proNetwork ? await readProEntry(item, proRows, deps, now, freshFor("pro", item.nftMint, proRows), proWrites, owner, inTime, stands(item), confirmed(item)) : { nftMint: item.nftMint, status: "unknown", source: null, ledger: null });
  const dlmmOut = await dlmmOutAll;
  if (deps.proNetwork && proWrites.length) await deps.store.write(deps.proNetwork, proWrites).catch(() => undefined);
  /*
   * A device's rows of the positions asked about are marked so, once a day at most: the broom lets go of what
   * nobody asks about, and a device's row of a position still asked about — one the index keeps no row of — stays.
   */
  const stale = (rows: readonly StoredEntry[]) => rows.filter((row) => row.source === "device" && age(row, now) >= DEVICE_TOUCH_MS).map((row) => ({ kind: row.kind, position: row.position }));
  if (deps.store.touch) {
    const proStale = deps.proNetwork ? stale(proRows) : [];
    const dlmmStale = stale(dlmmRows);
    if (deps.proNetwork && proStale.length) await deps.store.touch(deps.proNetwork, proStale).catch(() => undefined);
    if (dlmmStale.length) await deps.store.touch("mainnet", dlmmStale).catch(() => undefined);
  }
  /*
   * The DLMM rows of the proven wallet's own positions only: one read of what it holds, none where nothing is to be kept.
   * Where the deployment runs work after the answer (`later`), the read and the write go there — the answer
   * never waits for them; else they are waited for only within what is left of the answer's budget — past it nothing is
   * kept now, the next read keeps it.
   */
  if (dlmmWrites.length && owner !== null && deps.holdings) {
    const holdings = deps.holdings;
    const keep = async (ms: number) => {
      const held = await within(holdings(owner), ms);
      const own = held ? dlmmWrites.filter((row) => held.dlmm.has(row.position)) : [];
      if (own.length) await keepNewestDlmm(deps.store, "mainnet", own).catch(() => undefined);
    };
    if (deps.later) deps.later(() => keep(HOLDINGS_LATER_MS).catch(() => undefined));
    else if (inTime()) await keep(budget - (Date.now() - started));
  }
  return { standard: ENTRY_STANDARD, pro: proOut, dlmm: dlmmOut, at: new Date(now).toISOString() };
}

/** A DLMM entry as the answer gives it: its own fields, never what the row keeps beside them. */
const dlmmEntryOnly = (entry: DlmmEntry): DlmmEntry => ({ x: entry.x, y: entry.y, usd: entry.usd, claimedUsd: entry.claimedUsd, at: entry.at });

/** When the index said what a chain's DLMM row keeps: its own `readAt`; a row from before it — when it was written. */
const readAtOf = (row: Readonly<{ payload: unknown; checkedAt?: number }>): number => {
  const at = (row.payload as { readAt?: unknown } | null)?.readAt;
  return typeof at === "number" && Number.isFinite(at) ? at : (row.checkedAt ?? 0);
};

/* The DLMM rows being kept in this process, by position: the writes of one position go one after another. */
const keeping = new Map<string, Promise<void>>();

/**
 * The chain's DLMM rows written after the answer has left, never over a newer one. A request's work after
 * the answer may end seconds later (what the wallet holds is slow to read), after a later request — the person acted,
 * `fresh` — already wrote what the index says now: written then, the older figure would answer as known for minutes on
 * every device. So the rows are read again just before the write, and a position whose kept row the index said later
 * than this one's is left as it is; a store that did not answer that read is written nothing. In the process, writes of
 * one position wait for the one before, so the read again sees it. Between instances only the moment between that read
 * and the write is left open.
 */
export function keepNewestDlmm(store: EntryStore, network: EntryNetwork, rows: readonly Omit<StoredEntry, "checkedAt">[]): Promise<void> {
  const keys = [...new Set(rows.map((row) => `${network}:${row.position}`))];
  const before = Promise.all(keys.map((key) => keeping.get(key)));
  const mine = before.then(async () => {
    const kept = await store.read(network, rows.map((row) => ({ kind: "dlmm" as const, position: row.position })));
    const newer = (row: Omit<StoredEntry, "checkedAt">) => kept.some((other) => other.kind === "dlmm" && other.source === "chain" && other.position === row.position && readAtOf(other) > readAtOf(row));
    const out = rows.filter((row) => !newer(row));
    if (out.length) await store.write(network, out);
  });
  const settled = mine.catch(() => undefined);
  for (const key of keys) keeping.set(key, settled);
  void settled.then(() => {
    for (const key of keys) if (keeping.get(key) === settled) keeping.delete(key);
  });
  return mine;
}

/** A promise's answer if it comes within `ms`, else null; one that fails is null too. What was asked goes on unwaited. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  return Promise.race([promise.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/* ── the device's entries ────────────────────────────────────────────────────────────────────────────────────────── */

/** What the proven wallet holds now on the chain: its DLMM Pro positions' NFTs and its DLMM positions. */
export type Holdings = (owner: string) => Promise<Readonly<{ pro: ReadonlySet<string>; dlmm: ReadonlySet<string> }>>;

export type DeviceEntries = Readonly<{ pro: readonly ProLedger[]; dlmm: readonly Readonly<{ position: string; entry: DlmmEntry }>[] }>;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A device's body: its Pro positions' ledgers and its DLMM positions' entries, each in the shape the device keeps; null for anything else. */
export function deviceEntriesOf(body: unknown): DeviceEntries | null {
  if (!body || typeof body !== "object") return null;
  const v = body as Record<string, unknown>;
  const proList = v.pro ?? [];
  const dlmmList = v.dlmm ?? [];
  if (!Array.isArray(proList) || !Array.isArray(dlmmList) || proList.length > ENTRIES_MOST || dlmmList.length > ENTRIES_MOST) return null;
  /* Each kept in the device's own shape and nothing more: known fields, addresses as addresses, one per position. */
  const pro = new Map<string, ProLedger>();
  for (const ledger of proList) {
    if (!isProLedger(ledger) || ledger.lost || !ADDRESS.test(ledger.nftMint) || !ADDRESS.test(ledger.pool) || !(ledger.openedAt >= 0) || BigInt(ledger.in.lamports) <= 0n) return null;
    const { nftMint, pool, openedAt, addedLamports, collectedLamports, costsLamports, rentLamports } = ledger;
    pro.set(nftMint, { nftMint, pool, openedAt, in: { xRaw: ledger.in.xRaw, yRaw: ledger.in.yRaw, lamports: ledger.in.lamports }, addedLamports, collectedLamports, costsLamports, rentLamports, lost: false });
  }
  const dlmm = new Map<string, { position: string; entry: DlmmEntry }>();
  for (const item of dlmmList) {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row.position !== "string" || !ADDRESS.test(row.position) || !isDlmmEntry(row.entry)) return null;
    const { x, y, usd, claimedUsd, at } = row.entry;
    dlmm.set(row.position, { position: row.position, entry: { x, y, usd, claimedUsd, at } });
  }
  return { pro: [...pro.values()], dlmm: [...dlmm.values()] };
}

/**
 * The device's entries of `owner` — the wallet the request proved — kept where the wallet holds the position now. An
 * entry of a position the wallet does not hold is dropped: nobody writes what went into someone else's position.
 */
export async function acceptDeviceEntries(owner: string, entries: DeviceEntries, deps: Readonly<{ proNetwork: EntryNetwork | null; dlmmOpen: boolean; store: EntryStore; holdings: Holdings }>): Promise<Readonly<{ kept: number }>> {
  const held = await deps.holdings(owner);
  const pro = deps.proNetwork ? entries.pro.filter((ledger) => held.pro.has(ledger.nftMint)) : [];
  const dlmm = deps.dlmmOpen ? entries.dlmm.filter((item) => held.dlmm.has(item.position)) : [];
  if (deps.proNetwork && pro.length) await deps.store.write(deps.proNetwork, pro.map((ledger) => ({ kind: "pro", position: ledger.nftMint, source: "device", status: "known", payload: ledger, owner })));
  if (dlmm.length) await deps.store.write("mainnet", dlmm.map((item) => ({ kind: "dlmm", position: item.position, source: "device", status: "known", payload: item.entry, owner })));
  return { kept: pro.length + dlmm.length };
}
