import { create } from 'zustand';
import { budgetFund, budgetIssue, budgetTotal, type AgentBudget } from '../../../lib/mandate/budget.ts';
import { stopOnly } from '../../../lib/core/stop-only.ts';

/**
 * The agent with a budget: the person writes her own numbers — a day, a trade, a term, any she likes — they stand in one line, and her wallet signs once: her smart
 * account, the budget in its vault and the agent's policy, held on chain. «Stop» is one more signature, and the rest
 * comes back to her wallet.
 *
 * The window shows this on mainnet: `NEXT_PUBLIC_RYNTRA_CITY_MANDATE` is the emergency stop alone
 * — `closed` (or the old `off`) shuts it, `devnet` keeps a rehearsal on devnet, anything else, unset included, is
 * mainnet. The engine's routes answer 404 while their own switch (`RYNTRA_AGENT_MANDATE`) is closed. On mainnet the
 * person names the coin the agent buys.
 *
 * The mandate is kept in this browser — its public addresses and numbers, never a key, apart for each network — and
 * read back from the chain while the window is open. The signing is `mandate-sign.ts` and its checks `mandate-check.ts`, loaded on the tap: the
 * frame's first load carries no transaction code.
 */

export type MandateNetwork = 'devnet' | 'mainnet';

/** The network a switch's value opens: `devnet` for a rehearsal, nothing for `closed` (or `off`), else mainnet. */
export function mandateNetwork(value: string | undefined): MandateNetwork | null {
  const said = value?.trim().toLowerCase();
  if (said === 'closed' || said === 'off') return null;
  return said === 'devnet' ? 'devnet' : 'mainnet';
}

/** A switch that only stops — the one rule both sides of a switch read (`lib/core/stop-only.ts`). */
export { stopOnly };

export const MANDATE_NET: MandateNetwork | null = mandateNetwork(process.env.NEXT_PUBLIC_RYNTRA_CITY_MANDATE);

/**
 * The agent sells on its own — the ticket shows its rules and the budget is signed with the sale's policy —
 * wherever the mandate is open, unless the deployment says `NEXT_PUBLIC_RYNTRA_AGENT_EXIT=closed` (the server's own
 * switch, `RYNTRA_AGENT_EXIT`, reads the same rule — `agentExitOn` — so the budget shown is the one built).
 */
export const MANDATE_EXIT = MANDATE_NET !== null && stopOnly(process.env.NEXT_PUBLIC_RYNTRA_AGENT_EXIT);
/**
 * Her income goes into her private balance by itself (the income policy, the same approval) — only on devnet,
 * where the deployment says `NEXT_PUBLIC_RYNTRA_AGENT_INCOME_PRIVATE=devnet` (the server's own switch is
 * `RYNTRA_AGENT_INCOME_PRIVATE`). Nothing here opens it on mainnet.
 */
export const MANDATE_INCOME = MANDATE_NET === 'devnet' && process.env.NEXT_PUBLIC_RYNTRA_AGENT_INCOME_PRIVATE === 'devnet';
/** The Wallet Standard chain the wallet signs for. */
export const MANDATE_CHAIN: 'solana:devnet' | 'solana:mainnet' = MANDATE_NET === 'mainnet' ? 'solana:mainnet' : 'solana:devnet';

/** The coin the agent buys on mainnet, as the person named it: a tower of the city, never SOL or USDC. */
export type MandateCoin = Readonly<{ mint: string; symbol: string; icon: string | null }>;

export type MandateRecord = Readonly<{
  owner: string;
  settings: string;
  vault: string;
  policy: string;
  budget: string;
  perTrade: string;
  perDay: string;
  expiresAt: string;
  /** The sale's policy, the coin the agent keeps and the most of it sold in a day, when it sells on its own. */
  salePolicy?: string;
  held?: string;
  heldProgram?: string;
  heldDaily?: string;
  /** The income policy and the owner hash of her private address it pins, when her income goes private by itself. */
  incomePolicy?: string;
  incomeHash?: string;
  /** The fee wallet her budget pays Ryntra's fee to, as the server built it; absent — a budget of before 2026-12-01. */
  feeWallet?: string;
}>;

export type MandateStatus = Readonly<{ active: boolean; budgetLamports: string | null }>;
/**
 * `reason` — the engine's own words when it stopped before the wallet: a screen says it in the person's language.
 * `kept` — lamports of this bot her stop left in her vault, where her other bots still work (its last trade, or
 * all of it when nothing could come home now — then `held`); `mixed` — this bot's own share is not known, and `kept` is
 * all that stayed, her other bots' money with it.
 */
export type MandateNote = Readonly<{ kind: 'on' | 'stopped' | 'walletNo' | 'refused' | 'unreachable'; at: number; reason?: string; kept?: string; held?: true; mixed?: true }> | null;

/** Devnet keeps the key it always had; mainnet's mandates are never read as devnet's, nor devnet's as mainnet's. */
export const keyFor = (network: MandateNetwork | null): string => (network === 'mainnet' ? 'ryntra.city.mandate.mainnet.v1' : 'ryntra.city.mandate.v1');
const KEY = keyFor(MANDATE_NET);
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DIGITS = /^\d{1,20}$/;

export const isMandateRecord = (value: unknown): value is MandateRecord => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (['owner', 'settings', 'vault', 'policy', 'budget'] as const).every((k) => typeof v[k] === 'string' && ADDRESS.test(v[k] as string)) && (['perTrade', 'perDay', 'expiresAt'] as const).every((k) => typeof v[k] === 'string' && DIGITS.test(v[k] as string));
};

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const kept = (): Kept | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

type MandateState = {
  /** The person's numbers, once they make a budget the agent takes; null — not written yet. */
  budget: AgentBudget | null;
  /** Mainnet: the coin the agent buys; null — not named yet. */
  coin: MandateCoin | null;
  /** Kept per wallet: a wallet sees its own mandate only. */
  records: Readonly<Record<string, MandateRecord>>;
  status: Readonly<Record<string, MandateStatus>>;
  busy: 'enable' | 'stop' | null;
  note: MandateNote;
  hydrated: boolean;
  setBudget: (budget: AgentBudget | null) => void;
  setCoin: (coin: MandateCoin | null) => void;
  hydrate: () => void;
  keep: (record: MandateRecord) => void;
  setStatus: (policy: string, status: MandateStatus) => void;
  setBusy: (busy: MandateState['busy']) => void;
  say: (note: MandateNote) => void;
};

export function createMandateStore(options: Readonly<{ storage?: () => Kept | null }> = {}) {
  const store = options.storage ?? kept;
  return create<MandateState>((set, get) => ({
    budget: null,
    coin: null,
    records: {},
    status: {},
    busy: null,
    note: null,
    hydrated: false,
    setBudget: (budget) => set({ budget: budget && budgetIssue(budget) === null ? budget : null }),
    setCoin: (coin) => set({ coin }),
    hydrate: () => {
      if (get().hydrated) return;
      let records: Record<string, MandateRecord> = {};
      try {
        const parsed: unknown = JSON.parse(store()?.getItem(KEY) ?? '{}');
        if (typeof parsed === 'object' && parsed !== null) records = Object.fromEntries(Object.entries(parsed).filter(([owner, record]) => isMandateRecord(record) && record.owner === owner)) as Record<string, MandateRecord>;
      } catch {
        records = {};
      }
      set({ hydrated: true, records });
    },
    keep: (record) => {
      const records = { ...get().records, [record.owner]: record };
      set({ records });
      try {
        store()?.setItem(KEY, JSON.stringify(records));
      } catch {
        /* Not kept: the mandate stands on chain all the same; this browser forgets where. */
      }
    },
    setStatus: (policy, status) => set({ status: { ...get().status, [policy]: status } }),
    setBusy: (busy) => set({ busy }),
    say: (note) => set({ note }),
  }));
}

export const useMandate = createMandateStore();

/**
 * A budget as the windows show it (lamports → SOL): what goes into the vault, all the signature takes with the agent's
 * network fees, the day, the trade and the term.
 */
export function budgetLimits(budget: AgentBudget): Readonly<{ budget: number; total: number; perTrade: number; perDay: number; days: number }> {
  return { budget: Number(budgetFund(budget)) / 1e9, total: Number(budgetTotal(budget)) / 1e9, perTrade: Number(budget.perTrade) / 1e9, perDay: Number(budget.perDay) / 1e9, days: budget.days };
}

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __mandate: useMandate });
