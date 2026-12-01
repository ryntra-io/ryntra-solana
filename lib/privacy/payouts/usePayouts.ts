/**
 * «Payouts» for the screen: the list the person brings, what the ring knows about its recipients and the private
 * balance's parts, the payout under way, and the person's own record. Every rule is pure and lives beside this file
 * (`list.ts`, `check.ts`, `plan.ts`, `fee.ts`, `../ledger/ledger.ts`); every step on the ring is `run.ts`; links are the
 * private balance's own (`usePrivate().makeLink`) — no new mechanism.
 *
 * The private balance itself — on or off, its keys, its sum — is `usePrivate`'s; this store reads the same sealed keys
 * to follow the balance's parts with a book of its own (until `usePrivate` hands its book out), and asks
 * `usePrivate` to read again after a payout, so the Portfolio shows the new sum.
 *
 * Money safety, as in `usePrivate`:
 * - a step that landed is written to the record at once, with its signature; a failed read after it changes nothing;
 * - a step whose answer was lost after the wallet signed is «not known», never «not paid»: «Repeat» offers only lines
 *   that surely did not go, so nobody is paid twice;
 * - one payout at a time; a second press does nothing while one runs.
 */

import { create } from 'zustand';
import { keyCopyFile } from '../codes.ts';
import { PrivateError, openBook, ownKeys, sync, type Book, type Ctx, type WalletKeys } from '../flows.ts';
import { PRIVATE_NET, RING_SOL, privateNetwork } from '../network.ts';
import { loadPrivate } from '../sdk.client.ts';
import { usePrivate } from '../usePrivate.ts';
import { heldKeys, keysId, unseal, type StoredKeys } from '../vault.client.ts';
import { walletSigner } from '../wallet.client.ts';
import { paidCount, recordId, settle, type LedgerLine, type PayoutRecord } from '../ledger/ledger.ts';
import { copyLine, readLedger, readRepeats, restoreFrom, writePayout, writeRepeat } from '../ledger/store.client.ts';
import { unitsText, type CheckedRow, type NameRead, type NoPrivateWay } from './check.ts';
import { repeatFrom, repeatNow, standing, stopRepeat, type Repeat, type RepeatMark } from './repeat.ts';
import type { FeeRule } from './fee.ts';
import type { PayCoin } from './list.ts';
import { SIGNATURES, feeOfLanded, type Plan, type PlanStep } from './plan.ts';
import { abilities, merge, mergeIsOn, partsOf, payOpen, readRegistered, transferPack, turnMergeOn, type Abilities, type Stage, type StepCtx } from './run.ts';

const NETWORK = PRIVATE_NET;

/** How a payout ended: all paid; stopped (the wallet said no, or a step did not go — nothing of it moved); not known. */
export type PayEnd = 'done' | 'stopped' | 'unknown';

export type PayRun = Readonly<{ record: PayoutRecord; step: number; steps: number; signed: number; signatures: number; stage: Stage }>;

export type PayResult = Readonly<{
  record: PayoutRecord;
  end: PayEnd;
  /** Why it stopped: the wallet did not sign, or the step did not go. */
  why: 'refused' | 'failed' | null;
  /** Links made in this payout, by the record's line, to hand to their people. */
  links: readonly Readonly<{ line: number; url: string }>[];
}>;

type State = Readonly<{
  wallet: string | null;
  owner: string | null;
  /** The list as the person wrote or pasted it. */
  text: string;
  way: NoPrivateWay;
  registered: ReadonlyMap<string, boolean>;
  /** The private balance's spendable parts in the coin `partsOf` names; null until read. */
  parts: readonly bigint[] | null;
  /** The coin (the ring's mint) the parts are of. */
  partsMint: string;
  /** Look-alike addresses the person said are the ones they meant (`check.ts`, `lookalike`), for this list. */
  accepted: ReadonlySet<string>;
  /** What the engine said of each `.skr` name the list names (`lib/solana/skr.client.ts`). */
  names: ReadonlyMap<string, NameRead>;
  mergeOn: boolean;
  can: Abilities | null;
  reading: boolean;
  readFailed: boolean;
  ledger: readonly PayoutRecord[];
  /** «Monthly» payouts of this wallet (`repeat.ts`), from the same sealed record. */
  repeats: readonly Repeat[];
  /** The month the list on screen pays, when it came from a monthly payout's «Pay». */
  due: RepeatMark | null;
  run: PayRun | null;
  result: PayResult | null;
}>;

type PayInput = Readonly<{ rows: readonly CheckedRow[]; plan: Plan; coin: PayCoin; fee: FeeRule; repeat?: RepeatMark }>;

type Actions = Readonly<{
  follow: (wallet: string | null, owner: string | null) => void;
  setText: (text: string) => void;
  /** Adds lines under the list. */
  add: (text: string) => void;
  /** Takes one line of the list out. */
  drop: (line: number) => void;
  setWay: (way: NoPrivateWay) => void;
  /** Reads the recipients not read yet, and the balance's parts in `mint` — again when `fresh` (the balance moved). */
  prepare: (addresses: readonly string[], fresh?: boolean, mint?: string) => Promise<void>;
  /** The person says a look-alike address is the one they meant. */
  accept: (address: string) => void;
  /** What the engine said of `.skr` names, kept for this list. */
  setNames: (names: ReadonlyMap<string, NameRead>) => void;
  /** `repeat` — the monthly payout (`repeat.ts`) and the month this payout pays, when it is one. */
  pay: (input: PayInput) => Promise<void>;
  /** Back to an empty list after a payout; `text` — start from these lines instead. */
  again: (text?: string) => void;
  /** The key copy with the payout record in it, for the file the person saves; null when there are no keys here. */
  keyCopyFile: (title: string) => Promise<string | null>;
  restore: (text: string) => Promise<number | null>;
  /** «Monthly» from a payout that went: the same list every month from now. */
  startRepeat: (record: PayoutRecord) => Promise<Repeat | null>;
  stopRepeat: (id: string) => Promise<void>;
  /** The month's list into the panel, to check and pay as any payout. */
  payMonth: (repeat: Repeat, window: number) => void;
}>;

let ctx: Ctx | null = null;
let book: Book | null = null;
/** Reads under way; «checking» shows until the last one ends. */
let reads = 0;
/** A payout or a «Monthly» being made in this tab: a second press does nothing. */
let paying = false;
let repeating = false;

/**
 * Runs `work` while this wallet's payout lock is held in every tab of this browser (Web Locks); when another tab holds
 * it, nothing runs. Without Web Locks, this tab's own guard stands alone.
 */
async function withPayoutLock(owner: string, work: () => Promise<void>): Promise<boolean> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks;
  if (!locks?.request) {
    await work();
    return true;
  }
  let ran = false;
  await locks.request(`ryntra.payout.${NETWORK}.${owner}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    ran = true;
    await work();
  });
  return ran;
}

async function bookFor(c: Ctx, owner: string): Promise<Book | null> {
  // Keys the wallet gave in this tab come first (the private balance checked them against the ring's record); older
  // sealed keys only when there are none.
  const fromWallet = heldKeys<WalletKeys>(NETWORK, owner);
  if (fromWallet) {
    if (book && book.owner === owner && book.keys === fromWallet) return book;
    book = openBook(c, owner, fromWallet);
    return book;
  }
  if (book && book.owner === owner) return book;
  const stored = await unseal<StoredKeys>(keysId(NETWORK, owner));
  if (!stored) return null;
  book = openBook(c, owner, ownKeys(c, owner, { viewing: Uint8Array.from(stored.viewing), nullifier: Uint8Array.from(stored.nullifier) }));
  return book;
}

/** The record's lines, in the order the rows stand; `index` finds a row's line. */
function linesOf(rows: readonly CheckedRow[], coin: PayCoin): { lines: LedgerLine[]; index: Map<string, number> } {
  const index = new Map<string, number>();
  const lines: LedgerLine[] = [];
  for (const row of rows) {
    if (!row.address || row.units === null || !row.route) continue;
    index.set(row.id, lines.length);
    lines.push({ name: row.name, to: row.address, amount: unitsText(row.units, coin.decimals), coin: coin.symbol, note: row.note, how: row.route, state: 'waiting', signature: null, link: null });
  }
  return { lines, index };
}

/** Which lines a step pays. */
function stepLines(step: PlanStep, plan: Plan, index: ReadonlyMap<string, number>): Set<number> {
  const ids = step.kind === 'transfer' ? plan.batches[step.batch].payments.map((p) => p.id) : step.kind === 'open' || step.kind === 'link' ? [step.payment.id] : [];
  return new Set(ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined));
}

export const usePayouts = create<State & Actions>((set, get) => {
  async function reloadLedger(owner: string): Promise<void> {
    try {
      const ledger = await readLedger(NETWORK, owner);
      if (get().owner === owner) set({ ledger });
    } catch {
      /* the record is the browser's; an unreadable store shows no history */
    }
  }

  async function reloadRepeats(owner: string): Promise<void> {
    try {
      const repeats = await readRepeats(NETWORK, owner);
      if (get().owner === owner) set({ repeats });
    } catch {
      /* as the record: an unreadable store shows none */
    }
  }

  async function readParts(owner: string, mint: string = get().partsMint): Promise<void> {
    ctx ??= await loadPrivate();
    const b = await bookFor(ctx, owner);
    if (!b) return set({ parts: null });
    await sync(ctx, b);
    const mergeOn = await mergeIsOn(ctx, owner);
    // Another wallet (or another coin) came meanwhile: these parts are not its.
    if (get().owner !== owner || get().partsMint !== mint) return;
    set({ parts: partsOf(b, mint === RING_SOL ? String(ctx.sdk.SOL_MINT) : mint), mergeOn, can: abilities(ctx) });
  }

  /** One payout, step by step — `pay` runs it under the wallet's payout lock. */
  async function payNow(wallet: string, owner: string, { rows, plan, coin, fee, repeat }: PayInput): Promise<void> {
    if (get().run || get().owner !== owner) return;
    ctx ??= await loadPrivate();
    const b = await bookFor(ctx, owner);
    if (!b) return;
    const { lines, index } = linesOf(rows, coin);
    // The month this payout pays: handed in, or the one «Pay» of a monthly payout put on screen.
    const month = repeat ?? get().due ?? undefined;
    if (month) {
      // The record as it is now in this browser — another tab may have paid this month since this one read it: the
      // month is paid only while it is still the one due, and still the window of today.
      const [fresh, repeats] = await Promise.all([readLedger(NETWORK, owner), readRepeats(NETWORK, owner)]).catch(() => [null, null] as const);
      if (get().owner !== owner) return;
      const monthly = repeats ? standing(repeats).find((r) => r.id === month.id) : undefined;
      const now = fresh && monthly ? repeatNow(monthly, fresh, Date.now()) : null;
      if (fresh) set({ ledger: fresh });
      if (repeats) set({ repeats });
      if (!now || now.kind !== 'due' || now.window !== month.window) {
        // Paid already (or no longer this month's): the month's list leaves the panel, so it is not paid again by hand.
        set({ due: null, text: '' });
        return;
      }
    }
    const at = Date.now();
    let record: PayoutRecord = { v: 1, id: recordId(at, crypto.getRandomValues(new Uint32Array(1))[0]), at, network: NETWORK, coin: coin.symbol, fee: unitsText(0n, coin.decimals), lines, ...(month ? { repeat: month } : {}) };
    // Ryntra's fee is written as each transfer carrying it lands — never the whole plan's before the signatures.
    const landedBatches: number[] = [];
    const links: { line: number; url: string }[] = [];
    let stage: Stage = 'proving';
    let signed = 0;
    let done = 0;
    const show = () => set({ run: { record, step: Math.min(done + 1, plan.steps.length), steps: plan.steps.length, signed, signatures: plan.signatures, stage } });
    const save = async () => {
      await writePayout(NETWORK, owner, record).catch(() => undefined);
      set({ ledger: [record, ...get().ledger.filter((r) => r.id !== record.id)] });
    };
    // The first write must hold before anything is signed: a payout the record does not keep — a month's mark above all
    // — would be offered again after a reload, and its people paid twice.
    try {
      await writePayout(NETWORK, owner, record);
    } catch {
      // Nothing was signed: the list and its month stay in the panel, the line says the record could not be written.
      set({ readFailed: true });
      return;
    }
    set({ ledger: [record, ...get().ledger.filter((r) => r.id !== record.id)] });
    show();
    const step: StepCtx = {
      ctx,
      book: b,
      wallet: walletSigner(wallet, owner),
      mint: coin.mint === RING_SOL ? String(ctx.sdk.SOL_MINT) : coin.mint,
      on: (next) => {
        stage = next;
        show();
      },
    };

    let end: PayEnd = 'done';
    let why: PayResult['why'] = null;
    let unsure = new Set<number>();
    for (let cursor = 0; cursor < plan.steps.length; ) {
      const s = plan.steps[cursor];
      if (s.kind === 'transfer') {
        // Pack consecutive private-transfer steps so lists > 15 recipients sign together under one Wallet Standard approval.
        const runSteps: Extract<PlanStep, { kind: 'transfer' }>[] = [];
        while (cursor < plan.steps.length && plan.steps[cursor].kind === 'transfer') {
          runSteps.push(plan.steps[cursor] as Extract<PlanStep, { kind: 'transfer' }>);
          cursor += 1;
        }
        stage = 'proving';
        show();
        const outcome = await transferPack(
          step,
          runSteps.map((rs) => plan.batches[rs.batch]),
          fee.to,
          {
            onBatchLanded: async (k, doneLanded) => {
              const rs = runSteps[k];
              if (!rs) return;
              const ids = stepLines(rs, plan, index);
              landedBatches.push(rs.batch);
              record = { ...settle(record, ids, 'paid', doneLanded.signature), fee: unitsText(feeOfLanded(plan, landedBatches), coin.decimals) };
              signed += SIGNATURES.transfer;
              done += 1;
              await save();
              show();
            },
          },
        );
        if (outcome.error !== null) {
          const code = outcome.error instanceof PrivateError ? outcome.error.code : null;
          for (const k of outcome.failed) {
            const rs = runSteps[k];
            if (rs) record = settle(record, stepLines(rs, plan, index), 'failed', null);
          }
          if (outcome.unknown !== null) {
            const rs = runSteps[outcome.unknown];
            end = 'unknown';
            why = null;
            unsure = rs ? stepLines(rs, plan, index) : new Set();
          } else {
            end = outcome.sure ? 'stopped' : 'unknown';
            why = code === 'WALLET_REFUSED' ? 'refused' : outcome.sure ? 'failed' : null;
          }
          break;
        }
        continue;
      }
      cursor += 1;
      const ids = stepLines(s, plan, index);
      stage = s.kind === 'link' ? 'signing' : 'proving';
      show();
      try {
        if (s.kind === 'mergeOn') await turnMergeOn(step);
        else if (s.kind === 'merge') await merge(step);
        else if (s.kind === 'open') {
          const landed = await payOpen(step, s.payment);
          record = settle(record, ids, 'paid', landed.signature);
        } else {
          // A link is the private balance's own: it reads its balance after our spends first.
          const priv = usePrivate.getState();
          await priv.refresh();
          const url = await usePrivate.getState().makeLink(
            s.payment.units,
            coin.mint === RING_SOL ? undefined : coin.mint,
            { symbol: coin.symbol, decimals: coin.decimals },
          );
          if (!url) {
            const code = usePrivate.getState().failure?.code;
            throw new PrivateError(code === 'WALLET_REFUSED' ? 'WALLET_REFUSED' : 'SEND_FAILED', code ?? 'link');
          }
          const made = usePrivate.getState().links.find((l) => l.url === url);
          const i = [...ids][0];
          if (i !== undefined) links.push({ line: i, url });
          record = settle(record, ids, 'paid', null, made?.address ?? null);
          // The link's steps spent from the private balance: this book reads them before the next spend.
          await sync(ctx, b).catch(() => undefined);
        }
        signed += SIGNATURES[s.kind];
        done += 1;
        await save();
        show();
      } catch (error) {
        const code = error instanceof PrivateError ? error.code : null;
        // Before the wallet signed — or the wallet said no — nothing of this step moved. After it signed, not known.
        const sure = code === 'WALLET_REFUSED' || code === 'WALLET_CHANGED_MESSAGE' || stage === 'proving';
        end = sure ? 'stopped' : 'unknown';
        why = code === 'WALLET_REFUSED' ? 'refused' : sure ? 'failed' : null;
        if (sure) record = settle(record, ids, 'failed', null);
        else unsure = ids;
        break;
      }
    }
    // Lines no step reached are surely not paid; only the lines of a step whose answer was lost stay «not known».
    record = { ...record, lines: record.lines.map((l, i) => (l.state === 'waiting' && !unsure.has(i) ? { ...l, state: 'failed' } : l)) };
    if (end === 'done' && paidCount(record) !== record.lines.length) end = 'stopped';
    await save();
    set({ run: null, due: null, result: { record, end, why, links } });
    // The balance moved: its parts and the Portfolio's sum are read again.
    void readParts(owner).catch(() => undefined);
    void usePrivate.getState().refresh();
  }

  return {
    wallet: null,
    owner: null,
    text: '',
    way: 'link',
    registered: new Map(),
    parts: null,
    partsMint: RING_SOL,
    accepted: new Set(),
    names: new Map(),
    mergeOn: false,
    can: null,
    reading: false,
    readFailed: false,
    ledger: [],
    repeats: [],
    due: null,
    run: null,
    result: null,

    follow: (wallet, owner) => {
      if (!privateNetwork()) return;
      if (wallet === get().wallet && owner === get().owner) return;
      book = null;
      set({ wallet, owner, registered: new Map(), parts: null, partsMint: RING_SOL, accepted: new Set(), names: new Map(), can: null, readFailed: false, ledger: [], repeats: [], due: null, result: null });
      if (owner) {
        void reloadLedger(owner);
        void reloadRepeats(owner);
      }
    },

    // A list written anew (the template «as last time») is no longer the month's list. Lines added to the month's list
    // or taken out of it keep the month: it is marked paid by whatever went — a month skipped is seen, a month paid twice
    // is money gone.
    setText: (text) => set({ text, due: null }),
    add: (text) => {
      const now = get().text.replace(/\s+$/, '');
      set({ text: now ? `${now}\n${text.replace(/^\s+/, '')}` : text });
    },
    drop: (line) => set({ text: get().text.split(/\r?\n/).filter((_, i) => i !== line - 1).join('\n') }),
    setWay: (way) => set({ way }),
    accept: (address) => set({ accepted: new Set([...get().accepted, address]) }),
    setNames: (names) => set({ names }),

    prepare: async (addresses, fresh = false, mint = get().partsMint) => {
      const owner = get().owner;
      if (!owner || get().run) return;
      // What the ring says of an address is a fact, whichever read asked first: every answer for this wallet is kept.
      reads += 1;
      set({ reading: true, readFailed: false });
      try {
        ctx ??= await loadPrivate();
        const unknown = addresses.filter((a) => !get().registered.has(a));
        if (unknown.length) {
          const read = await readRegistered(ctx, unknown);
          if (get().owner !== owner) return;
          set({ registered: new Map([...get().registered, ...read]) });
        }
        // Another coin: the parts of the one before say nothing of it.
        if (mint !== get().partsMint) set({ parts: null, partsMint: mint });
        if (fresh || get().parts === null) await readParts(owner, mint);
      } catch {
        if (get().owner === owner) set({ readFailed: true });
      } finally {
        reads -= 1;
        if (reads === 0) set({ reading: false });
      }
    },

    pay: async (input) => {
      const { wallet, owner } = get();
      if (paying || !wallet || !owner || get().run || !input.plan.steps.length || input.plan.short > 0n || input.plan.stuck) return;
      paying = true;
      try {
        // One payout at a time for this wallet in this browser: another tab's run holds the lock until it ends.
        await withPayoutLock(owner, () => payNow(wallet, owner, input));
      } finally {
        paying = false;
      }
    },

    // A new payout asks the ring again about every address it said had no private balance (Ryntra's fee address too):
    // one may have turned it on since. A «yes» stays — a private balance is never turned off.
    again: (text = '') => set({ result: null, text, due: null, accepted: new Set(), registered: new Map([...get().registered].filter(([, has]) => has)) }),

    keyCopyFile: async (title) => {
      const owner = get().owner;
      if (!owner) return null;
      const copy = await usePrivate.getState().keyCopy();
      if (!copy) return null;
      const line = await copyLine(NETWORK, owner);
      return keyCopyFile(copy.code, title, [...copy.links, ...(line ? [line] : [])]);
    },

    restore: async (text) => {
      const owner = get().owner;
      if (!owner) return null;
      const added = await restoreFrom(text, NETWORK, owner);
      await reloadLedger(owner);
      return added;
    },

    startRepeat: async (record) => {
      const owner = get().owner;
      if (!owner || repeating) return null;
      repeating = true;
      try {
        // What the record holds now, not what this tab read: another tab may have made it monthly already.
        const kept = await readRepeats(NETWORK, owner).catch(() => get().repeats);
        if (get().owner !== owner) return null;
        set({ repeats: kept });
        const repeat = repeatFrom(record, recordId(Date.now(), crypto.getRandomValues(new Uint32Array(1))[0]));
        if (!repeat || kept.some((r) => r.from === record.id && r.stopped === null)) return null;
        await writeRepeat(NETWORK, owner, repeat);
        if (get().owner === owner) set({ repeats: [...get().repeats, repeat] });
        return repeat;
      } finally {
        repeating = false;
      }
    },

    stopRepeat: async (id) => {
      const owner = get().owner;
      if (!owner) return;
      const was = get().repeats;
      const next = stopRepeat(was, id, Date.now());
      for (const r of next) if (r.stopped !== null && was.find((w) => w.id === r.id)?.stopped === null) await writeRepeat(NETWORK, owner, r);
      if (get().owner === owner) set({ repeats: next });
    },

    payMonth: (repeat, window) => {
      if (get().run) return;
      set({ result: null, text: repeat.text, due: { id: repeat.id, window }, accepted: new Set() });
    },
  };
});
