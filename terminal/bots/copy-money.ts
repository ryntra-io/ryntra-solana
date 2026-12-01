import { checkUnsigned, sameMessage } from '../../city/lib/bots/mandate-check.ts';
import { budgetFund } from '../../lib/mandate/budget.ts';
import { COPY_WORST_DAYS, copyBudgetOf } from '../../lib/wallet-watch/copy-agent.ts';
import { stuckWordOf, typedSol, type CopyForm } from './copy-view.ts';
import { MANDATE_INCOME } from '../../city/lib/bots/mandate.ts';

/**
 * «Copy a wallet» with money — her start, her stop and her freeze from the screen, loaded on the tap. The server
 * builds and relays (`/api/wallet-watch/copy/money/**`) and holds no key of hers; her wallet signs every transaction in one
 * prompt, on mainnet, through the city's one door to a signature. Before the wallet sees anything the transactions are read
 * from their own bytes — hers alone, nothing but her smart account, the token and system programs (`checkUnsigned`) — and
 * the numbers held against the card: her day, her trade, what moves into her vault, her worst day. What the wallet hands back
 * must be the same messages.
 *
 * A start that landed only in part comes back `partial` — «My bots» lists it as unfinished, to finish (one more
 * signature for what is missing, `finishWithMoney`) or to take home (`stopWithMoney` with its review). Her stop answers
 * `rest` while anything of hers still stands in her vault: «Take the rest».
 */

export const COPY_MONEY_PATH = '/api/wallet-watch/copy/money';
export const COPY_MONEY_CHAIN = 'solana:mainnet';
/** Her start: her account and budget, the buy's policy, a sale's policy for each group of five coins. */
export const MONEY_START_MAX = 4;
/** Her stop: the stop itself, up to ten of coins, up to ten of emptied accounts. */
export const MONEY_STOP_MAX = 21;

type Answer = Readonly<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
export type MoneyFetch = (url: string, init?: RequestInit) => Promise<Answer>;
export type MoneySign = (args: Readonly<{ wallet: string; address: string; unsignedWireBase64: readonly string[]; chain?: string }>) => Promise<Readonly<{ ok: true; signedWireBase64: readonly string[] }> | Readonly<{ ok: false; reason: string }>>;
export type MoneyDeps = Readonly<{ fetch: MoneyFetch; sign: MoneySign }>;
export type Who = Readonly<{ wallet: string; address: string }>;

/** A coin her stop leaves in her vault, and the engine's reason. */
export type Stuck = Readonly<{ mint: string; reason: string }>;

export type MoneyFailure = Readonly<{ kind: 'proof' }> | Readonly<{ kind: 'declined' }> | Readonly<{ kind: 'refused'; code: string }> | Readonly<{ kind: 'unreachable' }>;
export type MoneyStart = Readonly<{ kind: 'started'; coins: number; skipped: number }> | Readonly<{ kind: 'partial' }> | MoneyFailure;
/**
 * What her stop said of the budget's money, lamports: `back` — what came home (null — nothing, or not said);
 * `kept` — what of the copy stays in her vault beside her other bots, its own share when the server knows it, else all that
 * stayed (`mixed`); `held` — nothing came home now, its money stays there.
 */
export type StopMoney = Readonly<{ back: string | null; kept: string | null; held: boolean; mixed: boolean; spent: boolean }>;

export type MoneyStop = (Readonly<{ kind: 'stopped'; stuck: readonly Stuck[]; left: number; failed: number; rest: boolean }> & StopMoney) | Readonly<{ kind: 'nothing'; stuck: readonly Stuck[] }> | MoneyFailure;

type Called = Readonly<{ ok: true; value: Record<string, unknown> }> | Readonly<{ ok: false; status: number; code: string; value: Record<string, unknown> | null }>;

const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

async function call(fetcher: MoneyFetch, verb: string, body: unknown): Promise<Called> {
  try {
    const answer = await fetcher(`${COPY_MONEY_PATH}/${verb}`, { method: 'POST', body: JSON.stringify(body) });
    const value = obj(await answer.json().catch(() => null));
    if (answer.ok && value) return { ok: true, value };
    const code = obj(value?.error)?.code;
    return { ok: false, status: answer.status, code: typeof code === 'string' ? code : 'REFUSED', value };
  } catch {
    return { ok: false, status: 0, code: 'UNREACHABLE', value: null };
  }
}

const failureOf = (called: Extract<Called, { ok: false }>): MoneyFailure =>
  called.status === 401 ? { kind: 'proof' } : called.status === 0 || called.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', code: called.code };

const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : null);

export function stuckOf(value: unknown): Stuck[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const row = obj(item);
        return row && typeof row.mint === 'string' && typeof row.reason === 'string' ? [{ mint: row.mint, reason: row.reason.slice(0, 160) }] : [];
      })
    : [];
}

/** Her transactions read, signed in one prompt, and handed back the same. */
async function signChecked(who: Who, wires: readonly string[], max: number, sign: MoneySign): Promise<Readonly<{ kind: 'ok'; items: readonly string[] }> | MoneyFailure> {
  const checked = checkUnsigned(wires, who.address, max);
  if (!checked.ok) return { kind: 'refused', code: 'CHECK' };
  const signed = await sign({ wallet: who.wallet, address: who.address, unsignedWireBase64: wires, chain: COPY_MONEY_CHAIN }).catch(() => ({ ok: false as const, reason: 'failed' }));
  if (!signed.ok) return { kind: 'declined' };
  if (signed.signedWireBase64.length !== wires.length || wires.some((wire, index) => !sameMessage(wire, signed.signedWireBase64[index]!))) return { kind: 'refused', code: 'CHANGED' };
  return { kind: 'ok', items: signed.signedWireBase64 };
}

/**
 * «Start with money»: her review, the numbers held against the card, one signature, then her copy into the book — only the
 * record the server kept for the review. A start whose answer was lost is asked once more without her transactions: they
 * are never signed twice.
 */
export async function startWithMoney(who: Who, leader: string, form: CopyForm, deps: MoneyDeps): Promise<MoneyStart> {
  const perDaySol = typedSol(form.day);
  if (perDaySol === null) return { kind: 'refused', code: 'BUDGET' };
  const budget = copyBudgetOf({ perDaySol, sharePct: form.share, days: form.days });
  // A sale's money into her private balance by itself — asked only where the deployment opens it (devnet).
  const income = MANDATE_INCOME ? await import('../../city/lib/bots/mandate-sign.ts').then((m) => m.incomeWanted(who.address)).catch(() => false) : false;
  // Her own stop, as her ticket shows it — the server keeps it with her review, and says it back.
  const stopPct = form.stop && form.stop > 0 ? form.stop : null;
  const built = await call(deps.fetch, 'review', { owner: who.address, leader, perDaySol, sharePct: form.share, days: form.days, boundPct: form.bound, ...(income ? { income: true } : {}), ...(stopPct === null ? {} : { stopPct }) });
  /* The review refuses the copy whole only when none of the wallet's coins is one the agent trades. */
  if (!built.ok) return built.status === 422 && built.code === 'REFUSED' ? { kind: 'refused', code: 'NO_COINS' } : failureOf(built);
  const v = built.value;
  const transactions = strings(v.transactions);
  const coins = strings(v.coins);
  if (!transactions || !coins || typeof v.policy !== 'string' || typeof v.review !== 'string') return { kind: 'refused', code: 'SHAPE' };
  /* The wallet is asked for exactly what the card says: her day, her trade, what moves into her vault, her worst day. */
  if (v.perDay !== budget.perDay.toString() || v.perTrade !== budget.perTrade.toString() || v.fundLamports !== budgetFund(budget).toString() || v.worstLamports !== (BigInt(COPY_WORST_DAYS) * budget.perDay).toString()) {
    return { kind: 'refused', code: 'SHOWN' };
  }
  /* And her stop — a copy is never signed for with another stop than her ticket's, or with none where it shows one. */
  if ((typeof v.stopPct === 'number' ? v.stopPct : null) !== stopPct) return { kind: 'refused', code: 'SHOWN' };
  /* Her income policy is one transaction more in the same approval. */
  const signed = await signChecked(who, transactions, MONEY_START_MAX + (income ? 1 : 0), deps.sign);
  if (signed.kind !== 'ok') return signed;
  const started = await relayStart(deps.fetch, { owner: who.address, policy: v.policy, review: v.review }, signed.items);
  if (started.kind !== 'started') return started;
  return { kind: 'started', coins: coins.length, skipped: stuckOf(v.skipped).length };
}

/**
 * Her signed start relayed, then the book; an answer lost is asked once more without her transactions — never signed twice.
 * A start the server says landed in part (`partial`) is listed as unfinished: said so, not as a failure.
 */
async function relayStart(fetcher: MoneyFetch, ask: Readonly<{ owner: string; policy: string; review: string }>, items: readonly string[] | null): Promise<Readonly<{ kind: 'started' }> | Readonly<{ kind: 'partial' }> | MoneyFailure> {
  let started = await call(fetcher, 'start', items ? { ...ask, items } : ask);
  if (!started.ok && (started.status === 0 || started.status >= 500)) started = await call(fetcher, 'start', ask);
  if (started.ok) return { kind: 'started' };
  /* Her bounds said as they are (one copy of a wallet, five at most) — her unfinished start is listed to take home. */
  if (started.value?.partial === true && started.status !== 401 && started.code !== 'ALREADY' && started.code !== 'LIMIT') return { kind: 'partial' };
  return failureOf(started);
}

/**
 * «Finish»: her unfinished start's missing transactions, built from the server's record of her review — read
 * from their own bytes as every start's, one signature — then her start writes the book. Nothing missing: only the book.
 */
export async function finishWithMoney(who: Who, policy: string, review: string, deps: MoneyDeps): Promise<MoneyStart> {
  const built = await call(deps.fetch, 'finish', { owner: who.address, policy, review });
  if (!built.ok) return failureOf(built);
  const transactions = strings(built.value.transactions);
  if (!transactions) return { kind: 'refused', code: 'SHAPE' };
  let items: readonly string[] | null = null;
  if (transactions.length) {
    const signed = await signChecked(who, transactions, MONEY_START_MAX + (MANDATE_INCOME ? 1 : 0), deps.sign); // A start may carry the income policy
    if (signed.kind !== 'ok') return signed;
    items = signed.items;
  }
  const started = await relayStart(deps.fetch, { owner: who.address, policy, review }, items);
  return started.kind === 'started' ? { kind: 'started', coins: 0, skipped: 0 } : started;
}

/**
 * «Stop»: her copy frozen and her stop built — the first transaction takes every policy off and the budget home, the rest
 * take the coins home and close what they emptied — one signature, then relayed. A coin that cannot move stays in her vault
 * and comes back named with its reason; she declines — the copy stays frozen until she turns it back on.
 * `review` — her unfinished start, stopped from the server's record of it; `rest` — something still stands in her vault.
 */
export async function stopWithMoney(who: Who, policy: string, deps: MoneyDeps, review: string | null = null): Promise<MoneyStop> {
  const named = { owner: who.address, policy, ...(review ? { review } : {}) };
  const built = await call(deps.fetch, 'stop', named);
  if (!built.ok) return built.code === 'NOTHING' ? { kind: 'nothing', stuck: stuckOf(built.value?.skipped) } : failureOf(built);
  const transactions = strings(built.value.transactions);
  if (!transactions) return { kind: 'refused', code: 'SHAPE' };
  const stuck = stuckOf(built.value.skipped);
  const left = typeof built.value.left === 'number' ? built.value.left : 0;
  const said = stopMoneyOf(built.value);
  const signed = await signChecked(who, transactions, MONEY_STOP_MAX, deps.sign);
  if (signed.kind !== 'ok') return signed;
  const sent = await call(deps.fetch, 'stop/send', { ...named, items: signed.items });
  if (!sent.ok) return failureOf(sent);
  const failed = typeof sent.value.failed === 'number' ? sent.value.failed : 0;
  /*
   * Not said — taken as something left: «Take the rest» rather than a vault said empty that is not. A coin that
   * stays with another bot of hers is that bot's — no «Take the rest» for it; her money held (its books not read) — there is.
   */
  const rest = sent.value.rest !== false || stuck.some((coin) => stuckWordOf(coin.reason) !== 'whyShared') || left > 0 || failed > 0 || said.held;
  /* A transaction that did not land: the sum is not said as back. */
  const money = failed > 0 ? { ...said, back: null, spent: false } : said;
  return { kind: 'stopped', stuck, left, failed, rest, ...money };
}

const lamportsSaid = (value: unknown): bigint | null => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : null);

/**
 * Her stop's answer of the budget's money, as the bots' stop reads it (`city/lib/bots/mandate-sign.ts`
 * `stopAgent`): what comes home; what of the copy stays beside her other bots — its own share when said, all that stayed
 * when not; nothing home and something kept — held. Zero, broken or absent figures say nothing.
 */
export function stopMoneyOf(answer: Readonly<Record<string, unknown>>): StopMoney {
  const returned = lamportsSaid(answer.returnLamports);
  const keptAll = lamportsSaid(answer.keptLamports) ?? 0n;
  const keptOwn = lamportsSaid(answer.keptOwnLamports);
  const shown = keptOwn ?? keptAll;
  const kept = keptAll > 0n && shown > 0n ? shown.toString() : null;
  /* Nothing came home and nothing of it stays: its budget was spent. */
  return { back: returned !== null && returned > 0n ? returned.toString() : null, kept, held: kept !== null && returned === 0n, mixed: kept !== null && keptOwn === null, spent: returned === 0n && kept === null };
}

/** «Freeze» / «Resume»: her switch over the copy's new orders. */
export async function freezeWithMoney(who: Who, policy: string, frozen: boolean, deps: Pick<MoneyDeps, 'fetch'>): Promise<Readonly<{ kind: 'done' }> | MoneyFailure> {
  const turned = await call(deps.fetch, 'freeze', { owner: who.address, policy, frozen });
  return turned.ok ? { kind: 'done' } : failureOf(turned);
}
