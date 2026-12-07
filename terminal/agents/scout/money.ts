import { checkUnsigned, sameMessage } from '../../../city/lib/bots/mandate-check.ts';
import { agentNetworkOf, budgetFund, type AgentBudget } from '../../../lib/mandate/budget.ts';

/**
 * The Scout with money from the screen — her start, her stop and her freeze, loaded on the tap. The server builds and
 * relays (`/api/scout/money/**`) and holds no key of hers; her wallet signs every transaction in one prompt, on mainnet,
 * through the city's one door to a signature. Before the wallet sees anything the transactions are read from their own
 * bytes — hers alone, nothing but her smart account, the token and system programs (`checkUnsigned`) — and the numbers held
 * against the card: her day, her trade, what moves into the Scout's vault, the agent's SOL. What the wallet hands back must
 * be the same messages.
 */

export const SCOUT_MONEY_PATH = '/api/scout/money';
export const SCOUT_MONEY_CHAIN = 'solana:mainnet';
/** Her start: her account and budget with the buy's policy, the open sale's policy. */
export const START_MAX = 3;
/** Her stop: the stop itself, up to ten of coins, up to ten of emptied accounts. */
export const STOP_MAX = 21;

type Answer = Readonly<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
export type ScoutFetch = (url: string, init?: RequestInit) => Promise<Answer>;
export type ScoutSign = (args: Readonly<{ wallet: string; address: string; unsignedWireBase64: readonly string[]; chain?: string }>) => Promise<Readonly<{ ok: true; signedWireBase64: readonly string[] }> | Readonly<{ ok: false; reason: string }>>;
export type ScoutDeps = Readonly<{ fetch: ScoutFetch; sign: ScoutSign }>;
export type Who = Readonly<{ wallet: string; address: string }>;

export type ScoutFailure = Readonly<{ kind: 'proof' }> | Readonly<{ kind: 'declined' }> | Readonly<{ kind: 'refused'; code: string }> | Readonly<{ kind: 'unreachable' }>;
export type ScoutStart = Readonly<{ kind: 'started' }> | Readonly<{ kind: 'partial' }> | ScoutFailure;
export type ScoutStop = Readonly<{ kind: 'stopped'; stuck: number; failed: number; rest: boolean }> | Readonly<{ kind: 'nothing' }> | ScoutFailure;

type Called = Readonly<{ ok: true; value: Record<string, unknown> }> | Readonly<{ ok: false; status: number; code: string; value: Record<string, unknown> | null }>;

const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

async function call(fetcher: ScoutFetch, verb: string, body: unknown): Promise<Called> {
  try {
    const answer = await fetcher(`${SCOUT_MONEY_PATH}/${verb}`, { method: 'POST', body: JSON.stringify(body) });
    const value = obj(await answer.json().catch(() => null));
    if (answer.ok && value) return { ok: true, value };
    const code = obj(value?.error)?.code;
    return { ok: false, status: answer.status, code: typeof code === 'string' ? code : 'REFUSED', value };
  } catch {
    return { ok: false, status: 0, code: 'UNREACHABLE', value: null };
  }
}

const failureOf = (called: Extract<Called, { ok: false }>): ScoutFailure =>
  called.status === 401 ? { kind: 'proof' } : called.status === 0 || called.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', code: called.code };

const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : null);

/** Her transactions read, signed in one prompt, and handed back the same. */
async function signChecked(who: Who, wires: readonly string[], max: number, sign: ScoutSign): Promise<Readonly<{ kind: 'ok'; items: readonly string[] }> | ScoutFailure> {
  const checked = checkUnsigned(wires, who.address, max);
  if (!checked.ok) return { kind: 'refused', code: 'CHECK' };
  const signed = await sign({ wallet: who.wallet, address: who.address, unsignedWireBase64: wires, chain: SCOUT_MONEY_CHAIN }).catch(() => ({ ok: false as const, reason: 'failed' }));
  if (!signed.ok) return { kind: 'declined' };
  if (signed.signedWireBase64.length !== wires.length || wires.some((wire, index) => !sameMessage(wire, signed.signedWireBase64[index]!))) return { kind: 'refused', code: 'CHANGED' };
  return { kind: 'ok', items: signed.signedWireBase64 };
}

const solOf = (lamports: bigint): number => Number(lamports) / 1e9;

/**
 * «Start with money»: her review, the numbers held against the card, one signature, then her budget into the book — only
 * the record the server kept for the review. A start whose answer was lost is asked once more without her transactions:
 * they are never signed twice.
 */
export async function startScout(who: Who, budget: AgentBudget, deps: ScoutDeps): Promise<ScoutStart> {
  const built = await call(deps.fetch, 'review', { owner: who.address, perDaySol: solOf(budget.perDay), perTradeSol: solOf(budget.perTrade), days: budget.days });
  if (!built.ok) return failureOf(built);
  const v = built.value;
  const transactions = strings(v.transactions);
  if (!transactions || typeof v.review !== 'string') return { kind: 'refused', code: 'SHAPE' };
  /* The wallet is asked for exactly what the card says: her day, her trade, what moves into the vault, the agent's SOL. */
  if (v.perDay !== budget.perDay.toString() || v.perTrade !== budget.perTrade.toString() || v.fundLamports !== budgetFund(budget).toString() || v.agentLamports !== agentNetworkOf(budget).toString()) {
    return { kind: 'refused', code: 'SHOWN' };
  }
  const signed = await signChecked(who, transactions, START_MAX, deps.sign);
  if (signed.kind !== 'ok') return signed;
  const ask = { owner: who.address, review: v.review };
  let started = await call(deps.fetch, 'start', { ...ask, items: signed.items });
  if (!started.ok && (started.status === 0 || started.status >= 500)) started = await call(deps.fetch, 'start', ask);
  if (started.ok) return { kind: 'started' };
  if (started.value?.partial === true && started.status !== 401 && started.code !== 'ALREADY') return { kind: 'partial' };
  return failureOf(started);
}

/**
 * «Stop»: her budget frozen and her stop built — the first transaction takes both policies off and the budget home, the
 * rest take the coins home and close what they emptied — one signature, then relayed. She declines — the budget stays
 * frozen until she turns it back on. `review` — her start that landed in part, taken back from the server's record of it.
 */
export async function stopScout(who: Who, policy: string, deps: ScoutDeps, review: string | null = null): Promise<ScoutStop> {
  const named = { owner: who.address, policy, ...(review ? { review } : {}) };
  const built = await call(deps.fetch, 'stop', named);
  if (!built.ok) return built.code === 'NOTHING' ? { kind: 'nothing' } : failureOf(built);
  const transactions = strings(built.value.transactions);
  if (!transactions) return { kind: 'refused', code: 'SHAPE' };
  const stuck = Array.isArray(built.value.skipped) ? built.value.skipped.length : 0;
  const left = typeof built.value.left === 'number' ? built.value.left : 0;
  const signed = await signChecked(who, transactions, STOP_MAX, deps.sign);
  if (signed.kind !== 'ok') return signed;
  const sent = await call(deps.fetch, 'stop/send', { ...named, items: signed.items });
  if (!sent.ok) return failureOf(sent);
  const failed = typeof sent.value.failed === 'number' ? sent.value.failed : 0;
  /* Not said — taken as something left: «Take the rest» rather than a vault said empty that is not. */
  const rest = sent.value.rest !== false || stuck > 0 || left > 0 || failed > 0;
  return { kind: 'stopped', stuck, failed, rest };
}

/** «Pause» / «Resume»: her switch over the Scout's new orders. */
export async function freezeScout(who: Who, policy: string, frozen: boolean, deps: Pick<ScoutDeps, 'fetch'>): Promise<Readonly<{ kind: 'done' }> | ScoutFailure> {
  const turned = await call(deps.fetch, 'freeze', { owner: who.address, policy, frozen });
  return turned.ok ? { kind: 'done' } : failureOf(turned);
}

/** Her budget as the screen draws it — read from `GET /api/scout/money`. */
export type ScoutBudgetCard = Readonly<{
  policy: string;
  status: 'working' | 'stopped';
  frozen: boolean;
  rest: boolean;
  pending: boolean;
  review: string | null;
  perDay: string;
  perTrade: string;
  expiresAt: string;
  spent: string;
  back: string;
  bought: number;
  holding: readonly string[];
  /** The key of each buy that landed: `b:<mint>:<openedAt>`, an entry of the Scout's desk. */
  buys: readonly string[];
}>;

const DIGITS = /^\d{1,20}$/;

/** The budgets the server read for her, each checked for its shape; one that is not is left out. */
export function budgetCardsOf(value: unknown): ScoutBudgetCard[] {
  const list = obj(value)?.budgets;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const r = obj(item);
    if (!r || typeof r.policy !== 'string' || (r.status !== 'working' && r.status !== 'stopped')) return [];
    for (const field of ['perDay', 'perTrade', 'expiresAt', 'spent', 'back'] as const) if (typeof r[field] !== 'string' || !DIGITS.test(r[field] as string)) return [];
    return [
      {
        policy: r.policy,
        status: r.status,
        frozen: r.frozen === true,
        rest: r.rest === true,
        pending: r.pending === true,
        review: typeof r.review === 'string' ? r.review : null,
        perDay: r.perDay as string,
        perTrade: r.perTrade as string,
        expiresAt: r.expiresAt as string,
        spent: r.spent as string,
        back: r.back as string,
        bought: typeof r.bought === 'number' ? r.bought : 0,
        holding: strings(r.holding) ?? [],
        buys: strings(r.buys) ?? [],
      },
    ];
  });
}

/** The card her screen leads with: a budget at work, else one that landed in part, else one with something left to take home. */
export function leadCard(cards: readonly ScoutBudgetCard[]): ScoutBudgetCard | null {
  return cards.find((card) => card.status === 'working' && !card.pending) ?? cards.find((card) => card.pending) ?? cards.find((card) => card.rest) ?? null;
}
