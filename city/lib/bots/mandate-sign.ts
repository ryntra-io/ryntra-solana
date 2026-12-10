import { citySigner } from '../app-bridge/route.ts';
import { agentNetworkOf, budgetFund, type AgentBudget } from '../../../lib/mandate/budget.ts';
import { exitText } from '../../../lib/mandate/exit.ts';
import { exitRulesOf } from '../../../lib/bots/money/gates.ts';
import { planFrom } from '../../../lib/mandate/plans.ts';
import { SLIPPAGE_DEFAULT_BPS, slippageOfRecord } from '../../../lib/mandate/terms.ts';
import type { StrategyId } from '../../../lib/mandate/strategy.ts';
import { forgetAgents } from './agents.ts';
import { checkUnsigned, sameMessage, slippageSigned } from './mandate-check.ts';
import { MANDATE_CHAIN, MANDATE_EXIT, MANDATE_INCOME, MANDATE_NET, useMandate, type MandateRecord, type MandateStatus } from './mandate.ts';

/**
 * Turning the agent on and stopping it from the browser — loaded on the tap, never in the city's first frame.
 *
 * The person's wallet signs every transaction, in one prompt, on the deployment's network, through the city's one door
 * to a signature (`app-bridge/route.ts`; the Ryntra app's wallet signs on mainnet only, so on devnet it refuses). The server builds and relays;
 * it holds no key. Before the wallet sees anything, the transactions are read here from their own bytes
 * (`checkUnsigned`); what the wallet hands back must be the same messages.
 */

export type SignMany = typeof citySigner.signTransactions;
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export type Who = Readonly<{ wallet: string; owner: string }>;
/**
 * `kept` — lamports of this bot a stop left in her vault where her other bots still work (`/api/bots/mandate/stop`);
 * `held` — nothing came home now; `mixed` — its own share is not known, `kept` is all that stayed.
 */
export type MandateResult = Readonly<{ kind: 'on' | 'stopped'; kept?: string; held?: true; mixed?: true }> | Readonly<{ kind: 'walletNo' | 'refused'; reason: string }> | Readonly<{ kind: 'unreachable' }>;

/**
 * What a stop's own transaction brings home, as the route built it, before her wallet signs: SOL into her wallet
 * (`returnLamports`; null — not said), or wrapped in her own account (`homeWrapped`, another bot's sale pays into it).
 * What rides along with the stop (`terminal/agents/income-along.ts`) never asks for more than this: it reads the stop's
 * answer for the same mandate the moment her wallet is asked (`stopAnswerOf`), the stop's own signer untouched.
 */
export type StopAnswer = Readonly<{ returnLamports: string | null; homeWrapped: boolean }>;

const stopAnswers = new Map<string, StopAnswer>();

/** The newest stop's answer built in this window for this mandate's policy; null — none yet. */
export const stopAnswerOf = (policy: string): StopAnswer | null => stopAnswers.get(policy) ?? null;

const lamportsSaid = (value: unknown): bigint | null => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : null);

/** The wallet proven to Ryntra (one signed message, no transaction) — `../trade/proof.ts` `proveWallet`'s answer. */
export type ProveWho = (who: Who) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; state: 'declined' | 'failed'; message: string }>>;
export const proveWho: ProveWho = async (who) => (await import('../trade/proof.ts')).proveWallet({ wallet: who.wallet, address: who.owner });

const HEADERS = { 'Content-Type': 'application/json' };

export async function post<T>(fetcher: Fetcher, url: string, body: unknown): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; status: number; reason: string }>> {
  try {
    const response = await fetcher(url, { method: 'POST', headers: HEADERS, body: JSON.stringify(body), cache: 'no-store' });
    const value = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
    if (!response.ok || !value) return { ok: false, status: response.status, reason: value?.error?.message ?? 'Refused.' };
    return { ok: true, value };
  } catch {
    return { ok: false, status: 0, reason: 'Unreachable.' };
  }
}

/** The server's transactions → the check → the wallet's one prompt → the same messages back → the relay. */
export async function signAndRelay(who: Who, transactions: readonly string[], deps: Readonly<{ fetch: Fetcher; sign: SignMany; max?: number }>): Promise<MandateResult | null> {
  const checked = checkUnsigned(transactions, who.owner, deps.max);
  if (!checked.ok) return { kind: 'refused', reason: checked.reason };
  const signed = await deps.sign({ wallet: who.wallet, address: who.owner, unsignedWireBase64: [...transactions], chain: MANDATE_CHAIN });
  if (!signed.ok) return { kind: 'walletNo', reason: signed.reason };
  if (signed.signedWireBase64.length !== transactions.length || transactions.some((wire, index) => !sameMessage(wire, signed.signedWireBase64[index]!))) return { kind: 'refused', reason: 'The wallet changed the transaction.' };
  const sent = await post<{ signatures: string[] }>(deps.fetch, '/api/bots/mandate/submit', { owner: who.owner, items: signed.signedWireBase64 });
  if (!sent.ok) return sent.status === 0 || sent.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason: sent.reason };
  return null;
}

/** The budget as the review route takes it: lamports as text, the term in days. */
export const budgetBody = (budget: AgentBudget) => ({ perDay: budget.perDay.toString(), perTrade: budget.perTrade.toString(), days: budget.days });

/**
 * Whether her income goes into her private balance by itself — her word in her bots' settings, read for this
 * very wallet, else the terminal's «Private» switch. Not read — not asked.
 */
export async function incomeWanted(owner: string): Promise<boolean> {
  try {
    const [{ readSettings }, { incomePrivate }, { MODE_KEY, readMode }] = await Promise.all([import('../../../terminal/agents/drive/read.ts'), import('../../../lib/privacy/income/model.ts'), import('../../../terminal/ui/private-mode.ts')]);
    const kept = await readSettings(false).catch(() => null);
    const said = kept?.ok && kept.value.owner === owner ? kept.value.incomePrivate : null;
    let mode = false;
    try {
      mode = readMode(window.localStorage.getItem(MODE_KEY)) === 'private';
    } catch {
      mode = false;
    }
    return incomePrivate(said, mode);
  } catch {
    return false;
  }
}

/** «Sign»: the agent on, with the person's own budget — one wallet prompt. */
export async function enableAgent(
  who: Who,
  budget: AgentBudget,
  smartAccount: string | null,
  deps: Readonly<{ fetch?: Fetcher; sign?: SignMany; coin?: string | null; exit?: boolean; exitOpen?: boolean; plan?: string | null; prove?: ProveWho; income?: boolean; incomeOpen?: boolean; /** The slippage she picked; absent — 1 %. */ slippageBps?: number }> = {},
): Promise<Readonly<{ result: MandateResult; record: MandateRecord | null }>> {
  const fetcher = deps.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sign = deps.sign ?? citySigner.signTransactions;
  // The agent sells on its own only when the ticket showed its rules and she signs that ticket — never by default.
  // `exitOpen` — the deployment's switch (`MANDATE_EXIT`), handed in only by the tests.
  const exit = deps.exit === true && (deps.exitOpen ?? MANDATE_EXIT);
  // Every budget joins the agent's book only from her proven wallet — proven before her signature (no
  // prompt when it already is), so a budget she signs never waits outside the book for a proof.
  const proven = await (deps.prove ?? proveWho)(who).catch(() => ({ ok: false as const, state: 'failed' as const, message: 'Unreachable.' }));
  if (!proven.ok) return { result: proven.state === 'declined' ? { kind: 'walletNo', reason: proven.message } : { kind: 'refused', reason: proven.message }, record: null };
  // Mainnet: the coin the person named; devnet's agent buys its pool's coin and is sent none.
  // The plan travels to the review — a bot's budget is refused before her signature where its money is closed.
  // Her income into her private balance by itself — asked only where the deployment opens it (devnet); the
  // server builds it only when her wallet has a private balance and the ring takes the coin, else the budget as it was.
  const income = deps.income === true && (deps.incomeOpen ?? MANDATE_INCOME);
  const slippage = deps.slippageBps ?? SLIPPAGE_DEFAULT_BPS;
  const body = { owner: who.owner, ...budgetBody(budget), smartAccount, ...(deps.coin ? { coin: deps.coin } : {}), ...(exit ? { exit: true } : {}), ...(deps.plan ? { plan: deps.plan } : {}), ...(income ? { income: true } : {}), ...(slippage !== SLIPPAGE_DEFAULT_BPS ? { slippageBps: slippage } : {}) };
  const built = await post<{ record: MandateRecord; transactions: string[]; fundLamports?: string; networkLamports?: string }>(fetcher, '/api/bots/mandate/review', body);
  if (!built.ok) return { result: built.status === 0 || built.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason: built.reason }, record: null };
  if (built.value.record.owner !== who.owner) return { result: { kind: 'refused', reason: 'Another wallet.' }, record: null };
  // The wallet is asked for exactly what the card said: the vault's part and the agent's fees, the card's own numbers.
  if (built.value.record.perDay !== budget.perDay.toString() || built.value.record.perTrade !== budget.perTrade.toString() || built.value.fundLamports !== budgetFund(budget).toString() || built.value.networkLamports !== agentNetworkOf(budget).toString()) {
    return { result: { kind: 'refused', reason: 'The budget is not the one shown.' }, record: null };
  }
  // A sale she was not shown is not signed; one she was shown sells the coin she named. The server's switch
  // off, the budget comes back without a sale — not the ticket she saw, so it is refused rather than signed as a budget
  // that only holds.
  const record = built.value.record;
  // The slippage her policy holds is the one she picked — in the record, and in the very bytes her wallet signs —
  // or nothing is signed.
  if (slippageOfRecord(record as Readonly<{ slippageBps?: string }>) !== slippage || !slippageSigned(built.value.transactions, slippage)) return { result: { kind: 'refused', reason: 'The budget is not the one shown.' }, record: null };
  const selling = Boolean(record.salePolicy || record.held || record.heldDaily);
  if (exit !== selling || (exit && (!record.salePolicy || !record.held || !record.heldDaily)) || (selling && deps.coin && record.held !== deps.coin)) return { result: { kind: 'refused', reason: 'The budget is not the one shown.' }, record: null };
  // An income policy only when she asked for it — never one she was not shown.
  if (!income && (record.incomePolicy || record.incomeHash)) return { result: { kind: 'refused', reason: 'The budget is not the one shown.' }, record: null };
  const failed = await signAndRelay(who, built.value.transactions, { fetch: fetcher, sign, ...(record.incomePolicy ? { max: 4 } : {}) });
  return failed ? { result: failed, record: null } : { result: { kind: 'on' }, record: built.value.record };
}

/** «Stop»: the policy removed and the rest back to her wallet — one wallet prompt. */
export async function stopAgent(who: Who, record: MandateRecord, deps: Readonly<{ fetch?: Fetcher; sign?: SignMany }> = {}): Promise<MandateResult> {
  const fetcher = deps.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sign = deps.sign ?? citySigner.signTransactions;
  // Her income policy goes with the stop, and the income vault comes home to her — the same approval.
  const built = await post<{ transactions: string[]; returnLamports?: string; keptLamports?: string; keptOwnLamports?: string; homeWrapped?: boolean }>(fetcher, '/api/bots/mandate/stop', { owner: who.owner, settings: record.settings, policy: record.policy, ...(record.incomePolicy ? { incomePolicy: record.incomePolicy } : {}) });
  if (!built.ok) return built.status === 0 || built.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason: built.reason };
  const returned = lamportsSaid(built.value.returnLamports);
  stopAnswers.set(record.policy, { returnLamports: returned === null ? null : returned.toString(), homeWrapped: built.value.homeWrapped === true });
  // What of this bot stays in her vault where her other bots work — said under the stop, never promised home now.
  // The bot's own share when the route knows it; all that stayed when it does not.
  const keptAll = lamportsSaid(built.value.keptLamports) ?? 0n;
  const keptOwn = lamportsSaid(built.value.keptOwnLamports);
  const shown = keptOwn ?? keptAll;
  const kept = keptAll > 0n && shown > 0n ? { kept: shown.toString(), ...(returned === 0n ? { held: true as const } : {}), ...(keptOwn === null ? { mixed: true as const } : {}) } : {};
  return (await signAndRelay(who, built.value.transactions, { fetch: fetcher, sign })) ?? { kind: 'stopped', ...kept };
}

/**
 * A bot already at work: its income into her private balance by itself from now on, one wallet prompt. Its
 * rules are written again with the income vault as their payee and the income policy beside them; the budget stays where
 * it is. The new rules are read before the wallet: the same budget, caps, end and coin — or nothing is signed. Once they
 * landed, the agent's book carries the bot over to them.
 */
export async function incomeOn(
  who: Who,
  record: MandateRecord,
  deps: Readonly<{ fetch?: Fetcher; sign?: SignMany; incomeOpen?: boolean; prove?: ProveWho; refresh?: () => Promise<unknown> }> = {},
): Promise<Readonly<{ result: MandateResult; record: MandateRecord | null }>> {
  if (!(deps.incomeOpen ?? MANDATE_INCOME) || record.incomePolicy) return { result: { kind: 'refused', reason: 'Not here.' }, record: null };
  const fetcher = deps.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sign = deps.sign ?? citySigner.signTransactions;
  const proven = await (deps.prove ?? proveWho)(who).catch(() => ({ ok: false as const, state: 'failed' as const, message: 'Unreachable.' }));
  if (!proven.ok) return { result: proven.state === 'declined' ? { kind: 'walletNo', reason: proven.message } : { kind: 'refused', reason: proven.message }, record: null };
  const built = await post<{ record: MandateRecord; transactions: string[] }>(fetcher, '/api/bots/mandate/income', { action: 'review', owner: who.owner, policy: record.policy });
  if (!built.ok) return { result: built.status === 0 || built.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason: built.reason }, record: null };
  const next = built.value.record;
  const same = (['owner', 'settings', 'vault', 'budget', 'perTrade', 'perDay', 'expiresAt', 'held', 'heldProgram', 'heldDaily'] as const).every((field) => next[field] === record[field]);
  if (!same || !next.incomePolicy || !next.incomeHash || Boolean(next.salePolicy) !== Boolean(record.salePolicy)) return { result: { kind: 'refused', reason: 'The budget is not the one shown.' }, record: null };
  const failed = await signAndRelay(who, built.value.transactions, { fetch: fetcher, sign, max: 5 });
  if (failed) return { result: failed, record: null };
  // Her new rules stand on chain either way: the record is hers to keep. The book is asked to carry the bot over a few
  // times (the chain may answer a moment late); if the session proof lapsed during signing, refresh it once and retry.
  let carried = await post<{ status: string }>(fetcher, '/api/bots/mandate/income', { action: 'carry', from: record.policy, record: next });
  if (!carried.ok && (carried.status === 401 || carried.status === 403)) {
    await (deps.refresh ?? (async () => (await import('../../../lib/account/wallet-proof-store.client.ts')).revalidateWalletFact({ fresh: true })))().catch(() => undefined);
    const reProven = await (deps.prove ?? proveWho)(who).catch(() => ({ ok: false as const }));
    if (reProven.ok) carried = await post<{ status: string }>(fetcher, '/api/bots/mandate/income', { action: 'carry', from: record.policy, record: next });
  }
  for (let tries = 1; !carried.ok && carried.status !== 401 && carried.status !== 403 && tries < 3; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    carried = await post<{ status: string }>(fetcher, '/api/bots/mandate/income', { action: 'carry', from: record.policy, record: next });
  }
  return { result: carried.ok ? { kind: 'on' } : carried.status === 0 || carried.status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason: carried.reason }, record: next };
}

/** «Income — private» switched on, for the bot she has running here: one prompt; the window keeps its new record. */
export async function tapIncome(who: Who): Promise<MandateResult | null> {
  const st = useMandate.getState();
  const record = st.records[who.owner];
  if (!MANDATE_INCOME || !record || record.incomePolicy || st.busy) return null;
  st.setBusy('enable');
  try {
    const { result, record: next } = await incomeOn(who, record);
    if (next) {
      useMandate.getState().keep(next);
      forgetAgents(who.owner);
    }
    return result;
  } finally {
    useMandate.getState().setBusy(null);
  }
}

/** What stands on chain now; null — not read this time. */
export async function readStatus(record: MandateRecord, fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<MandateStatus | null> {
  try {
    const response = await fetcher(`/api/bots/mandate/status?policy=${record.policy}&vault=${record.vault}`, { cache: 'no-store' });
    if (!response.ok) return null;
    const value = (await response.json()) as Partial<MandateStatus>;
    return typeof value.active === 'boolean' ? { active: value.active, budgetLamports: typeof value.budgetLamports === 'string' ? value.budgetLamports : null } : null;
  } catch {
    return null;
  }
}

/**
 * The signed mandate joins the agent's book: from then on the agent trades by itself, on the strategy the
 * person chose. The server checks the mandate on chain before it takes it; a miss here leaves the mandate standing and
 * the next open of the window asks again.
 */
export async function joinAgent(
  record: MandateRecord,
  ask: AgentAskOf & Readonly<{ coin?: string | null }>,
  fetcher: Fetcher = (url, init) => fetch(url, init),
  again: Readonly<{ who: Who; prove?: ProveWho; refresh?: () => Promise<unknown> }> | null = null,
): Promise<boolean> {
  /* The strategy's plan travels as its text; the steady one without numbers is sent as before. */
  const plan = ask.plan && ask.plan !== 'steady' ? { plan: ask.plan } : {};
  /* A budget signed with the sale's policy joins with the rules the ticket showed. */
  /* The rules her ticket showed — a grid's stop alone, or the Trader's. */
  /* Or a stock's — the stop alone, hers where her plan names one (`ask.stock`, the ticket's own word). */
  const exit = record.salePolicy ? { exit: exitText(exitRulesOf(ask.plan ? planFrom(ask.plan) : null, ask.stock === true, ask.scout === true)) } : {};
  const body = ask.coin ? { record, strategy: ask.strategy, said: ask.said, coin: ask.coin, ...plan, ...exit } : { record, strategy: ask.strategy, said: ask.said, ...plan, ...exit };
  const joined = await post<{ status: string }>(fetcher, '/api/bots/mandate/agent', body);
  if (joined.ok || !again || (joined.status !== 401 && joined.status !== 403)) return joined.ok;
  // Her budget is signed and funded, and the book wants her wallet's proof — the proof this browser held has
  // lapsed on the server. It is read afresh, proven once more (one message, only if needed), and the join asked again.
  await (again.refresh ?? (async () => (await import('../../../lib/account/wallet-proof-store.client.ts')).revalidateWalletFact({ fresh: true })))().catch(() => undefined);
  const proven = await (again.prove ?? proveWho)(again.who).catch(() => ({ ok: false as const }));
  if (!proven.ok) return false;
  return (await post<{ status: string }>(fetcher, '/api/bots/mandate/agent', body)).ok;
}

/** The window's taps: busy while the wallet is out, one line after. `said` — the person's words, when asked in words. */
/**
 * The strategy the person chose: its id and its plan's text (`lib/mandate/plans.ts` `planText`).
 * `exit` — the ticket showed the agent's own exit and she signs it; absent — the agent buys and holds, as before.
 * `stock` — the ticket's coin is a tokenized stock: the exit it showed, and the one that joins the book, is
 * the stock's (`lib/bots/money/gates.ts` `exitRulesOf`).
 */
type AgentAskOf = Readonly<{ strategy: StrategyId; plan?: string; said: string | null; exit?: boolean; stock?: boolean; /** The Scout's coin — the Scout's exits, as its ticket showed. */ scout?: boolean; /** The slippage she picked. */ slippageBps?: number }>;

export async function tapEnable(who: Who, ask: AgentAskOf = { strategy: 'steady', said: null }): Promise<MandateRecord | null> {
  const st = useMandate.getState();
  if (st.busy) return null;
  st.setBusy('enable');
  st.say(null);
  try {
    const previous = st.records[who.owner];
    const coin = MANDATE_NET === 'mainnet' ? (st.coin?.mint ?? null) : null;
    if (MANDATE_NET === 'mainnet' && !coin) {
      st.say({ kind: 'refused', at: Date.now() });
      return null;
    }
    if (!st.budget) {
      st.say({ kind: 'refused', at: Date.now() });
      return null;
    }
    const income = MANDATE_INCOME ? await incomeWanted(who.owner) : false;
    const { result, record } = await enableAgent(who, st.budget, previous?.settings ?? null, { coin, exit: ask.exit === true, plan: ask.plan ?? null, income, ...(ask.slippageBps !== undefined ? { slippageBps: ask.slippageBps } : {}) });
    if (record) {
      await joinAgent(record, { ...ask, coin }, undefined, { who });
      forgetAgents(who.owner);
      useMandate.getState().keep(record);
      useMandate.getState().setStatus(record.policy, { active: true, budgetLamports: null });
      const status = await readStatus(record);
      if (status) useMandate.getState().setStatus(record.policy, status);
    }
    useMandate.getState().say({ kind: result.kind, at: Date.now(), ...(result.kind === 'refused' ? { reason: result.reason } : {}) });
    return record;
  } finally {
    useMandate.getState().setBusy(null);
  }
}

/** `deps.sign` — the wallet's signer for this stop (one approval with the private deposit alongside); absent — the city's own. */
export async function tapStop(who: Who, record: MandateRecord, deps: Readonly<{ sign?: SignMany }> = {}): Promise<void> {
  const st = useMandate.getState();
  if (st.busy) return;
  st.setBusy('stop');
  st.say(null);
  try {
    const result = await stopAgent(who, record, deps);
    forgetAgents(who.owner);
    if (result.kind === 'stopped') useMandate.getState().setStatus(record.policy, { active: false, budgetLamports: null });
    useMandate.getState().say({ kind: result.kind, at: Date.now(), ...(result.kind === 'stopped' && result.kept ? { kept: result.kept, ...(result.held ? { held: true as const } : {}), ...(result.mixed ? { mixed: true as const } : {}) } : {}) });
  } finally {
    useMandate.getState().setBusy(null);
  }
}
