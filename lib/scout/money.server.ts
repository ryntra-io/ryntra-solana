/**
 * The Scout with money at work — her book, the minute's pass, her start, her stop and her freeze. The decisions are
 * `./money.ts`'s; the chain's rules `../mandate/terms.ts`'s (`openCoins`, `openSalePolicyOf`); the agent's signature the
 * one signer of every agent of Ryntra's (`../mandate/signer.server.ts`), which judges every message again from its bytes.
 *
 * - **Her book** — the store every instance shares, the Scout's own collection (`agentScout`), compare-and-set:
 *   `money:<cluster>:<policy>` her budget, `money-review:<cluster>:<owner>:<review>` what a review built for her signature.
 * - **The pass** — one at a time on the network (a hold of 90 s); each budget's turn reads back an order on its way first,
 *   then her freeze and her policy, then makes at most one order: written down with its signature before the network sees
 *   it, sent once, its fate read from the chain.
 * - **Her start** — her unsigned transactions (one approval): a smart account of her own, her budget into the Scout's own
 *   vault, the agent's SOL for its fees, the buy's policy and the open sale's. Only the record the server built goes into
 *   the book, once the chain holds what it names.
 * - **Her stop** — her budget frozen first, then one approval: both policies off and the budget home in the first
 *   transaction, every coin of the vault home after, the emptied accounts closed to her last. A coin that cannot move now
 *   stays in her vault, named with its reason. Ryntra holds no key of hers and signs none of it.
 */

import { createHash, randomUUID } from "node:crypto";

import { PublicKey, type Connection, type TransactionInstruction, type VersionedTransaction } from "@solana/web3.js";

import type { GuardStore, GuardVersionedRecord } from "../guard/store.ts";
import type { KeySigner } from "../launch/signer/signer.server.ts";
import { AGENT_BOOK } from "../mandate/book.server.ts";
import { agentNetworkOf, budgetFund, budgetRefusal, type AgentBudget } from "../mandate/budget.ts";
import { freezeKey, isFrozen, type FreezeRow } from "../mandate/freeze.server.ts";
import { fits, planEnable, planStop, planWithdraw, unsignedTransaction, type Mandate } from "../mandate/human.ts";
import { heldIn } from "../mandate/result.ts";
import { agentTrade, fateOf, policyOf, type TradeOutcome } from "../mandate/run.server.ts";
import { storeScreen, type AgentScreen } from "../mandate/ryntra-coins.server.ts";
import { chainSeconds, feeWalletReady, onNetwork, type MandateGate } from "../mandate/service.server.ts";
import { mandateSigner, type AgentJournal } from "../mandate/signer.server.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, readPolicyHead, readProgramConfig, readSettings, refusalOf, ssaAddress } from "../mandate/ssa.ts";
import { SCOUT_VAULT_INDEX, heldAccountOf, proceedsAccountOf, slippageSigns } from "../mandate/terms.ts";
import { TOKEN_PROGRAMS, isTokenProgram } from "../mandate/token-2022.ts";
import { COPY_STOP_COIN_TRANSACTIONS, closeTransactions, coinHome, dropCopyLease, takeCopyLease, type CoinHome, type CopyVenue } from "../wallet-watch/copy-money.server.ts";
import type { ScoutDesk } from "./desk.ts";
import {
  SCOUT_MONEY,
  nextScoutStep,
  orderDue,
  parseScoutMoneyRow,
  scoutMandateOf,
  scoutMoneyKey,
  scoutMoneyPrefix,
  scoutRowOf,
  unsettledOrder,
  withOrders,
  type ScoutMoneyRow,
  type ScoutOrder,
} from "./money.ts";

const COLLECTION = "agentScout" as const;
type Row = GuardVersionedRecord & Record<string, unknown>;
const rows = (store: GuardStore) => store.versioned<Row>(COLLECTION);

export type ScoutCluster = "mainnet";

/* ------------------------------------------------------------- her book */

/** Her budgets with money on the network. Throws when the store does not answer. */
export async function listScoutRows(store: GuardStore, cluster: ScoutCluster): Promise<readonly ScoutMoneyRow[]> {
  return (await rows(store).valuesWithPrefix(scoutMoneyPrefix(cluster))).flatMap((raw) => {
    const row = parseScoutMoneyRow(raw);
    return row && row.cluster === cluster ? [row] : [];
  });
}

export async function readScoutRow(store: GuardStore, cluster: ScoutCluster, policy: string): Promise<ScoutMoneyRow | null> {
  const row = parseScoutMoneyRow(await rows(store).get(scoutMoneyKey(cluster, policy)));
  return row && row.mandate.policy === policy ? row : null;
}

/** One change by compare-and-set, re-read and re-applied on a lost race; null from `change` — none. Throws when not taken. */
export async function changeScoutRow(store: GuardStore, row: Pick<ScoutMoneyRow, "cluster" | "mandate">, change: (current: ScoutMoneyRow) => ScoutMoneyRow | null): Promise<ScoutMoneyRow> {
  const key = scoutMoneyKey(row.cluster, row.mandate.policy);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await readScoutRow(store, row.cluster, row.mandate.policy);
    if (!current) throw new Error("the budget is not in the book");
    const next = change(current);
    if (!next) return current;
    const written = { ...next, version: current.version + 1 };
    if (await rows(store).compareAndSet(key, current.version, written as unknown as Row)) return written;
  }
  throw new Error("the book did not take the budget's change");
}

/* ------------------------------------------------------------- the pass */

export type ScoutPassDeps = Readonly<{
  store: GuardStore;
  cluster: ScoutCluster;
  connection: Connection;
  /** The agent's key, as every agent of Ryntra's: it signs bytes and never hands its key out. */
  key: KeySigner;
  agent: PublicKey;
  journal: AgentJournal;
  venue: CopyVenue;
  /** The Scout's paper desk — its brain. */
  desk: () => Promise<ScoutDesk>;
  screen?: AgentScreen;
  now?: () => number;
  /** The one trade, end to end (`../mandate/run.server.ts` `agentTrade`); the tests hand in their own chain. */
  trade?: typeof agentTrade;
}>;

export type ScoutPassLine = Readonly<{ policy: string; did: "bought" | "sold" | "failed" | "refused" | "settled" | "waited" | "frozen" | "unread" | "stopped" | "idle" | "later" }>;

/** The order on its way, read back: settled, or still the chain's to answer. */
async function settle(deps: ScoutPassDeps, row: ScoutMoneyRow, order: ScoutOrder, mandate: Mandate): Promise<"settled" | "waited"> {
  const fate = await fateOf(deps.connection, order.signature!);
  if (fate.state === "unread") return "waited";
  let next: ScoutOrder;
  if (fate.state === "landed") {
    const receiver = order.side === "buy" ? await coinAccountOf(deps.connection, mandate, order.mint) : proceedsAccountOf(mandate.terms);
    const received = fate.ok && receiver ? await deps.venue.received(order.signature!, receiver).catch(() => null) : null;
    next = fate.ok ? { ...order, status: "ok", receivedRaw: received === null ? null : received.toString() } : { ...order, status: "failed", reason: refusalOf(fate.logs)?.reason ?? "failed on chain" };
  } else {
    /* None on chain: it may still land until its blockhash ends — then it never will. */
    const height = await deps.connection.getBlockHeight("confirmed").catch(() => null);
    if (height === null || order.validUntilHeight === undefined || height <= order.validUntilHeight) return "waited";
    next = { ...order, status: "failed", reason: "did not land" };
  }
  const iso = new Date((deps.now ?? Date.now)()).toISOString();
  await changeScoutRow(deps.store, row, (current) => ({ ...current, orders: current.orders.map((entry) => (entry.signature === order.signature && entry.status === "sent" ? next : entry)), updatedAt: iso }));
  return "settled";
}

/** The vault's own account of a coin, under the coin's program read from the chain; null — the coin did not read. */
async function coinAccountOf(connection: Pick<Connection, "getAccountInfo">, mandate: Mandate, mint: string): Promise<PublicKey | null> {
  const info = await connection.getAccountInfo(new PublicKey(mint), "confirmed").catch(() => null);
  return info && isTokenProgram(info.owner) ? heldAccountOf(mandate.vault, { mint: new PublicKey(mint), program: info.owner }) : null;
}

/** The book moved on while the order was signed — nothing is sent, and the minute is another pass's. */
class ScoutRaceLost extends Error {}

/** Why the book as it stands now no longer lets this order go out; null when it does. Read inside the write before the send. */
export function scoutRaceOf(current: ScoutMoneyRow, key: string, readLastOrderAt: number | undefined): string | null {
  if (current.status !== "working") return "the budget is stopped";
  if (current.frozen) return "the budget is frozen";
  if (unsettledOrder(current)) return "an order is on its way";
  if (current.lastOrderAt !== readLastOrderAt) return "another order went out meanwhile";
  if (current.orders.some((order) => order.key === key && (order.status === "ok" || order.status === "sent"))) return "this order is made already";
  return null;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 240);

/** What a sent order became, by the chain's answer. */
function settledOrder(order: ScoutOrder, outcome: TradeOutcome, received: bigint | null): ScoutOrder {
  switch (outcome.status) {
    case "landed":
      return outcome.ok ? { ...order, status: "ok", signature: outcome.signature, receivedRaw: received === null ? null : received.toString(), reason: null } : { ...order, status: "failed", signature: outcome.signature, reason: outcome.refusal?.reason ?? "failed on chain" };
    case "refused-in-simulation":
      return { ...order, status: "failed", reason: outcome.reason.slice(0, 240) };
    case "refused-by-agent":
      return { ...order, status: "refused", reason: outcome.reason.slice(0, 240) };
    case "unknown":
      return { ...order, status: "sent", signature: outcome.signature, validUntilHeight: outcome.validUntilHeight };
  }
}

/** One budget's turn: at most one order. */
export async function scoutTurn(deps: ScoutPassDeps, row: ScoutMoneyRow): Promise<ScoutPassLine["did"]> {
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const mandate = scoutMandateOf(row, deps.agent);
  const sent = unsettledOrder(row);
  if (sent) return settle(deps, row, sent, mandate);
  /* Her switch: frozen — or not read, which is never taken as off. */
  if (row.frozen === true || (await isFrozen(deps.store, deps.cluster, row.mandate.policy).catch(() => true))) return "frozen";
  /* Her buy's policy gone from the chain: she stopped — marked so. A read that failed says nothing. */
  const standing = await deps.connection.getAccountInfo(mandate.policy, "confirmed").then((info) => ({ info }), () => null);
  if (!standing) return "unread";
  if (!standing.info) {
    await changeScoutRow(deps.store, row, (current) => ({ ...current, status: "stopped", updatedAt: iso() }));
    return "stopped";
  }
  if (!orderDue(row, now())) return "waited";
  const desk = await deps.desk().catch(() => null);
  if (!desk) return "unread";
  const step = nextScoutStep(row, desk, now());
  if (!step) return "idle";
  const base = { key: step.key, side: step.kind, mint: step.mint, at: now(), signature: null, receivedRaw: null, reason: null } as const;
  /* An order that cannot go out now is written as refused — a buy is never tried again, a sale counts a try. */
  const refuse = async (reason: string, amount = 0n, status: ScoutOrder["status"] = "refused") => {
    await changeScoutRow(deps.store, row, (current) => (current.orders.some((order) => order.key === step.key && order.at === base.at) ? null : withOrders(current, [{ ...base, amountRaw: amount.toString(), ...(step.kind === "sell" ? { shareBps: step.shareBps } : {}), status, reason: reason.slice(0, 240) }], iso())));
    return status === "failed" ? ("failed" as const) : ("refused" as const);
  };
  const coinInfo = await deps.connection.getAccountInfo(new PublicKey(step.mint), "confirmed").then((info) => ({ info }), () => null);
  if (!coinInfo) return "unread";
  if (!coinInfo.info || !isTokenProgram(coinInfo.info.owner)) return refuse("the coin is not a mint of the token programs");
  const coin = new PublicKey(step.mint);
  const vaultCoin = heldAccountOf(mandate.vault, { mint: coin, program: coinInfo.info.owner });
  let amount: bigint;
  let built;
  if (step.kind === "buy") {
    const budget = await deps.connection.getAccountInfo(mandate.budgetAccount, "confirmed").then((info) => heldIn(info?.data), () => null);
    if (budget === null) return "unread";
    amount = step.amount < budget ? step.amount : budget;
    if (amount < SCOUT_MONEY.buyMinLamports) return refuse("the budget is spent");
    try {
      built = await deps.venue.buy(mandate, amount, vaultCoin, coin);
    } catch (error) {
      return refuse(reasonOf(error));
    }
  } else {
    const held = await deps.connection.getAccountInfo(vaultCoin, "confirmed").then((info) => heldIn(info?.data), () => null);
    if (held === null) return "unread";
    amount = step.shareBps >= 10_000 ? held : (held * BigInt(step.shareBps)) / 10_000n;
    /* Nothing of the coin in her vault: the sale is done — nothing to sell. */
    if (amount <= 0n) return refuse("nothing of the coin is in the vault", 0n, "ok");
    try {
      built = await deps.venue.sell(mandate, amount, coin);
    } catch (error) {
      return refuse(reasonOf(error), amount, "failed");
    }
  }
  const pending: ScoutOrder = { ...base, amountRaw: amount.toString(), ...(step.kind === "sell" ? { shareBps: step.shareBps } : {}), status: "sent" };
  const signer = mandateSigner(deps.key, { mandate, policy: policyOf(mandate), journal: deps.journal, screen: deps.screen ?? storeScreen(deps.store, deps.cluster) });
  let outcome: TradeOutcome;
  try {
    outcome = await (deps.trade ?? agentTrade)({
      connection: deps.connection,
      mandate,
      signer,
      venueInstruction: built.instruction,
      promisedOut: built.promisedOut,
      feeSides: built.feeSides,
      fee: built.fee,
      setup: built.setup,
      lookupTables: built.lookupTables ?? [],
      coin: built.coin,
      epoch: built.epoch,
      side: step.kind,
      ...(step.kind === "sell" ? { salePolicy: mandate.openSalePolicy! } : {}),
      /* Written down with its signature before the network sees it: a book that does not take it, or moved on, sends nothing. */
      beforeSend: async ({ signature, validUntilHeight }) =>
        void (await changeScoutRow(deps.store, row, (current) => {
          const lost = scoutRaceOf(current, step.key, row.lastOrderAt);
          if (lost) throw new ScoutRaceLost(lost);
          return { ...withOrders(current, [{ ...pending, signature, validUntilHeight }], iso()), lastOrderAt: now() };
        })),
    });
  } catch (error) {
    if (error instanceof ScoutRaceLost) return "waited";
    throw error;
  }
  const receiver = step.kind === "buy" ? vaultCoin : proceedsAccountOf(mandate.terms);
  const received = outcome.status === "landed" && outcome.ok ? await deps.venue.received(outcome.signature, receiver).catch(() => null) : null;
  const final = settledOrder(pending, outcome, received);
  await changeScoutRow(deps.store, row, (current) => {
    const mine = (entry: ScoutOrder) => entry.key === final.key && entry.at === final.at && entry.status === "sent";
    if (current.orders.some(mine)) return { ...current, orders: current.orders.map((entry) => (mine(entry) ? { ...final, validUntilHeight: entry.validUntilHeight ?? final.validUntilHeight } : entry)), updatedAt: iso() };
    /* Refused before the network: written now, and the minute counts — no retry of a refusal in a loop. */
    return { ...withOrders(current, [final], iso()), lastOrderAt: now() };
  });
  if (final.status === "refused") return "refused";
  if (final.status === "failed") return "failed";
  return step.kind === "buy" ? "bought" : "sold";
}

/** The budgets one pass takes at most, and past this since its start, ms, it starts no new turn. */
export const SCOUT_PASS_MAX = 40;
export const SCOUT_PASS_MS = 40_000;
/** How long a pass holds the network, ms — past the cron's own minute, so a pass cut off frees it a minute on. */
export const SCOUT_PASS_LEASE_MS = 90_000;
export const scoutPassKey = (cluster: string) => `scout-money-pass:${cluster}`;

/** One pass over her budgets with money: each its turn, one that throws never stops the others. Null — another pass holds the network. */
export async function runScoutMoneyPass(deps: ScoutPassDeps): Promise<readonly ScoutPassLine[] | null> {
  const now = deps.now ?? Date.now;
  const key = scoutPassKey(deps.cluster);
  const holder = randomUUID();
  if (!(await takeCopyLease(deps.store, key, holder, now(), SCOUT_PASS_LEASE_MS))) return null;
  try {
    const started = now();
    const working = (await listScoutRows(deps.store, deps.cluster)).filter((row) => row.status === "working");
    /* The turn moves on by a budget every minute, so none waits behind the same others every time. */
    const offset = working.length ? Math.floor(started / SCOUT_MONEY.orderEveryMs) % working.length : 0;
    const ordered = [...working.slice(offset), ...working.slice(0, offset)];
    /* One read of the desk for the whole pass. */
    let desk: Promise<ScoutDesk> | null = null;
    const once = { ...deps, desk: () => (desk ??= deps.desk()) };
    const lines: ScoutPassLine[] = [];
    for (const [at, row] of ordered.entries()) {
      if (at >= SCOUT_PASS_MAX || now() - started >= SCOUT_PASS_MS) {
        lines.push({ policy: row.mandate.policy, did: "later" });
        continue;
      }
      const did = await scoutTurn(once, row).catch(() => "unread" as const);
      lines.push({ policy: row.mandate.policy, did });
    }
    return lines;
  } finally {
    await dropCopyLease(deps.store, key, holder).catch(() => undefined);
  }
}

/* ------------------------------------------------------------- her freeze */

/** Her freeze: on — the budget starts no new order (the switch every agent's signer reads, and her record's own mark); off — it works again. */
export async function setScoutFrozen(store: GuardStore, input: Readonly<{ cluster: ScoutCluster; owner: string; policy: string; frozen: boolean }>, now: () => number = Date.now): Promise<Readonly<{ ok: true; frozen: boolean; row: ScoutMoneyRow }> | Readonly<{ ok: false; code: "NOT_FOUND" }>> {
  const row = await readScoutRow(store, input.cluster, input.policy);
  if (!row || row.owner !== input.owner) return { ok: false, code: "NOT_FOUND" };
  const switches = store.collection<FreezeRow>(AGENT_BOOK);
  const key = freezeKey(input.cluster, input.policy);
  const iso = new Date(now()).toISOString();
  if (input.frozen) {
    /* The switch first, then the record: either one frozen holds the budget. */
    await switches.set(key, { v: 1, kind: "freeze", cluster: input.cluster, policy: input.policy, owner: input.owner, at: now() });
    const written = await changeScoutRow(store, row, (current) => (current.frozen ? null : { ...current, frozen: true, updatedAt: iso }));
    return { ok: true, frozen: true, row: written };
  }
  /* The record first, then the switch: a switch left on holds the budget frozen, never the other way round. */
  const written = await changeScoutRow(store, row, ({ frozen, ...current }) => (frozen ? { ...current, updatedAt: iso } : null));
  await switches.delete(key);
  return { ok: true, frozen: false, row: written };
}

/* ------------------------------------------------------------- her start */

const toBase64 = (tx: VersionedTransaction) => Buffer.from(tx.serialize()).toString("base64");
const addressOf = (text: string | undefined | null): PublicKey | null => {
  try {
    return text ? new PublicKey(text) : null;
  } catch {
    return null;
  }
};

/** What a review built for her signature, as the server keeps it, and when. */
type ScoutReviewRecord = GuardVersionedRecord & Readonly<{ schema: "ryntra.scout.money-review"; review: string; row: ScoutMoneyRow; at: number }>;
export const scoutReviewKey = (cluster: string, owner: string, review: string) => `money-review:${cluster}:${owner}:${review}`;
/** How long a review whose budget is not on chain is taken, ms; one whose budget stands on chain is taken at any age. */
export const SCOUT_REVIEW_KEPT_MS = 15 * 60_000;

export type ScoutReview =
  | Readonly<{ ok: true; review: string; row: ScoutMoneyRow; transactions: readonly string[]; fundLamports: string; agentLamports: string }>
  | Readonly<{ ok: false; code: string; reason: string }>;

/**
 * Her budget, unsigned, for one approval: a smart account of her own, her budget moved into the Scout's own vault of it, the
 * agent's SOL for its fees, the buy's policy (her trade, her day — the chain's limit — her term, Jupiter only, a coin only
 * into the vault) and the open sale's (any coin of the vault, the money only into her own wallet). Her numbers are hers:
 * only what the chain cannot hold is refused (`budgetIssue`). The record is kept by the server; only it ever goes into the book.
 */
export async function reviewScoutEnable(
  input: Readonly<{ owner: string; budget: AgentBudget; /** The slippage she picks; absent — 1 %. */ slippageBps?: number }>,
  gate: Extract<MandateGate, { open: true; network: "mainnet" }>,
  connection: Connection,
  deps: Readonly<{ store: GuardStore; now?: () => number }>,
): Promise<ScoutReview> {
  const owner = addressOf(input.owner);
  if (!owner || owner.equals(gate.agent)) return { ok: false, code: "VALIDATION_ERROR", reason: "Not a wallet address." };
  const issue = budgetRefusal(input.budget);
  if (issue) return { ok: false, code: "BUDGET", reason: issue };
  const slippageBps = input.slippageBps ?? SCOUT_MONEY.slippageBps;
  if (!slippageSigns(slippageBps)) return { ok: false, code: "VALIDATION_ERROR", reason: "Not a slippage: a whole number of basis points under the whole trade." };
  if (!(await onNetwork(connection, gate.network))) return { ok: false, code: "WRONG_NETWORK", reason: "Not mainnet." };
  const feeWallet = await feeWalletReady(connection);
  if (!feeWallet.ok) return feeWallet;
  const nowMs = (deps.now ?? Date.now)();
  const seconds = BigInt((await chainSeconds(connection)) ?? Math.floor(nowMs / 1000));
  const config = await connection.getAccountInfo(ssaAddress.programConfig());
  if (!config) return { ok: false, code: "UNAVAILABLE", reason: "The smart account program is not readable." };
  const fund = budgetFund(input.budget);
  let plan;
  try {
    plan = planEnable({
      cluster: "mainnet",
      terms: {
        human: owner,
        agent: gate.agent,
        budgetMint: NATIVE_MINT,
        perTrade: input.budget.perTrade,
        perDay: input.budget.perDay,
        slippageBps,
        expiresAt: seconds + BigInt(input.budget.days) * 86_400n,
        venue: { kind: "jupiter" },
        openCoins: { vaultIndex: SCOUT_VAULT_INDEX },
        feeWallet: feeWallet.wallet,
      },
      account: { kind: "absent", config: readProgramConfig(config.data) },
      fund,
      nowSeconds: seconds,
      agentFeeLamports: agentNetworkOf(input.budget),
    });
  } catch (error) {
    return { ok: false, code: "REFUSED", reason: reasonOf(error) };
  }
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const row = scoutRowOf({ owner: input.owner, mandate: plan.mandate, fund, nowMs });
  const review = createHash("sha256").update(JSON.stringify({ mandate: row.mandate, owner: row.owner, at: nowMs })).digest("hex").slice(0, 32);
  const record: ScoutReviewRecord = { schema: "ryntra.scout.money-review", version: 1, review, row, at: nowMs };
  try {
    await rows(deps.store).set(scoutReviewKey(row.cluster, row.owner, review), record as unknown as Row);
  } catch {
    return { ok: false, code: "UNAVAILABLE", reason: "The book is not writable." };
  }
  return { ok: true, review, row, transactions: plan.transactions.map((instructions) => toBase64(unsignedTransaction(owner, instructions, blockhash))), fundLamports: fund.toString(), agentLamports: agentNetworkOf(input.budget).toString() };
}

/** The review the server kept for her, when it is hers; null — none. */
export async function readScoutReview(store: GuardStore, input: Readonly<{ cluster: ScoutCluster; owner: string; review: string }>): Promise<Readonly<{ row: ScoutMoneyRow; at: number }> | null> {
  if (!/^[0-9a-f]{32}$/.test(input.review)) return null;
  const raw = (await rows(store).get(scoutReviewKey(input.cluster, input.owner, input.review))) as unknown as ScoutReviewRecord | undefined;
  const row = parseScoutMoneyRow(raw?.row);
  return raw && raw.schema === "ryntra.scout.money-review" && row && row.owner === input.owner && Number.isFinite(raw.at) ? { row, at: raw.at } : null;
}

/** Her reviews the server keeps, each with its name. Throws when the store does not answer. */
export async function listScoutReviews(store: GuardStore, cluster: ScoutCluster, owner: string): Promise<readonly Readonly<{ review: string; row: ScoutMoneyRow; at: number }>[]> {
  const prefix = scoutReviewKey(cluster, owner, "");
  return (await rows(store).valuesWithPrefix(prefix)).flatMap((raw) => {
    const record = raw as unknown as ScoutReviewRecord | undefined;
    const row = parseScoutMoneyRow(record?.row);
    const review = record?.review;
    return record && record.schema === "ryntra.scout.money-review" && row && row.owner === owner && typeof review === "string" && /^[0-9a-f]{32}$/.test(review) && Number.isFinite(record.at) ? [{ review, row, at: record.at }] : [];
  });
}

export async function dropScoutReview(store: GuardStore, cluster: ScoutCluster, owner: string, review: string): Promise<void> {
  await rows(store).delete(scoutReviewKey(cluster, owner, review));
}

const u64Bytes = (value: bigint): Buffer => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(value);
  return out;
};

/**
 * Why her record is not what stands on chain; null when it is: her smart account, the Scout's own vault of it and its
 * budget account; the buy's policy and the open sale's at their seeds, this agent's alone; the buy's carrying her day, her
 * trade and her budget; the sale's paying her own account.
 */
export async function scoutChainRefusal(row: ScoutMoneyRow, agent: PublicKey, connection: Pick<Connection, "getMultipleAccountsInfo">): Promise<string | null> {
  const mandate = scoutMandateOf(row, agent);
  if (!ssaAddress.vault(mandate.settings, SCOUT_VAULT_INDEX).equals(mandate.vault)) return "not the Scout's own vault of her account";
  if (!mandate.budgetAccount.equals(heldAccountOf(mandate.vault, { mint: NATIVE_MINT, program: TOKEN_PROGRAMS[0]! }))) return "the budget is not the vault's own account of its token";
  const policies = [mandate.policy, mandate.openSalePolicy!];
  const [settings, ...live] = await connection.getMultipleAccountsInfo([mandate.settings, ...policies], "confirmed");
  if (!settings || !settings.owner.equals(SSA_PROGRAM_ID) || !readSettings(settings.data).signers.some((signer) => signer.key.equals(mandate.terms.human))) return "not the person's smart account";
  for (const [at, policy] of policies.entries()) {
    const info = live[at];
    if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return "a policy of the budget is not on chain";
    let head;
    try {
      head = readPolicyHead(info.data);
    } catch {
      return "a policy of the budget is not readable";
    }
    if (!head.settings.equals(mandate.settings) || head.seed !== mandate.policySeed + BigInt(at) || !ssaAddress.policy(mandate.settings, head.seed).equals(policy)) return "a policy of the budget is not at its seed";
    if (head.signers.length !== 1 || !head.signers[0]!.key.equals(agent)) return "a policy of the budget is not for this agent";
    const data = Buffer.from(info.data);
    if (at === 0 && (!data.includes(u64Bytes(mandate.terms.perDay)) || !data.includes(u64Bytes(mandate.terms.perTrade)) || !data.includes(mandate.budgetAccount.toBuffer()))) return "the buy's policy does not carry her numbers";
    if (at === 1 && !data.includes(proceedsAccountOf(mandate.terms).toBuffer())) return "the sale's policy does not pay her own account";
  }
  return null;
}

/** One start of hers written at a time. */
export const scoutOwnerKey = (cluster: string, owner: string) => `scout-money-owner:${cluster}:${owner}`;

/** Her budget into the book — only the record the server built for her signature, only once the chain holds it. One budget of hers works at a time. */
export async function registerScout(
  input: Readonly<{ cluster: ScoutCluster; owner: string; review: string }>,
  agent: PublicKey,
  deps: Readonly<{ store: GuardStore; connection: Pick<Connection, "getMultipleAccountsInfo">; now?: () => number }>,
): Promise<Readonly<{ ok: true; row: ScoutMoneyRow }> | Readonly<{ ok: false; code: "REFUSED" | "ALREADY" | "BUSY"; reason: string }>> {
  const now = (deps.now ?? Date.now)();
  const reviewed = await readScoutReview(deps.store, input);
  if (!reviewed) return { ok: false, code: "REFUSED", reason: "No such budget to start — review it again." };
  const refusal = await scoutChainRefusal(reviewed.row, agent, deps.connection);
  if (refusal) return { ok: false, code: "REFUSED", reason: now - reviewed.at > SCOUT_REVIEW_KEPT_MS ? "The review is too old — review it again." : `Not a budget for this agent: ${refusal}.` };
  const ownerKey = scoutOwnerKey(input.cluster, input.owner);
  const holder = randomUUID();
  if (!(await takeCopyLease(deps.store, ownerKey, holder, now, 20_000))) return { ok: false, code: "BUSY", reason: "Another start of yours is being written — try again." };
  try {
    const working = (await listScoutRows(deps.store, input.cluster)).filter((row) => row.owner === input.owner && row.status === "working" && row.mandate.policy !== reviewed.row.mandate.policy);
    if (working.length) return { ok: false, code: "ALREADY", reason: "The Scout works with your money already." };
    const iso = new Date(now).toISOString();
    const row: ScoutMoneyRow = { ...reviewed.row, since: now, createdAt: iso, updatedAt: iso };
    const written = await rows(deps.store).compareAndSet(scoutMoneyKey(row.cluster, row.mandate.policy), null, row as unknown as Row);
    if (!written) {
      const kept = await readScoutRow(deps.store, row.cluster, row.mandate.policy);
      if (kept && kept.owner === input.owner) return { ok: true, row: kept };
      return { ok: false, code: "REFUSED", reason: "The budget is in the book already." };
    }
    await rows(deps.store).delete(scoutReviewKey(input.cluster, input.owner, input.review)).catch(() => undefined);
    return { ok: true, row };
  } finally {
    await dropCopyLease(deps.store, ownerKey, holder).catch(() => undefined);
  }
}

/* ------------------------------------------------------------- her stop */

/** Her stop's transactions at most: the stop itself, the coins, the emptied accounts. */
export const SCOUT_STOP_MAX = 1 + COPY_STOP_COIN_TRANSACTIONS + 10;

export type ScoutStopReview =
  | Readonly<{ ok: true; transactions: readonly string[]; skipped: readonly Readonly<{ mint: string; reason: string }>[]; left: number; returnLamports: string }>
  | Readonly<{ ok: false; code: string; reason: string; skipped?: readonly Readonly<{ mint: string; reason: string }>[] }>;

const notRead = (what: string): ScoutStopReview => ({ ok: false, code: "UNAVAILABLE", reason: `${what} did not read — tap stop again.` });

/**
 * Her stop, one approval: her budget frozen first (no order of it goes out that could land before her stop); then the first
 * transaction takes both policies off and the budget home — all of it, unwrapped; then every coin of the Scout's vault home
 * to her, each in its own transaction unless nothing can stop it moving; then the emptied accounts closed to her. A coin
 * that cannot move now stays, named with its reason; `left` — coins her next stop takes. A read that failed is no stop.
 */
export async function reviewScoutStop(
  row: ScoutMoneyRow,
  agent: PublicKey,
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getAccountInfo" | "getTokenAccountsByOwner" | "getLatestBlockhash">,
  deps: Readonly<{ store?: GuardStore; now?: () => number }> = {},
): Promise<ScoutStopReview> {
  let book: ScoutMoneyRow | null = row;
  if (deps.store) {
    const frozen = await setScoutFrozen(deps.store, { cluster: row.cluster, owner: row.owner, policy: row.mandate.policy, frozen: true }, deps.now).catch(() => null);
    book = frozen?.ok ? frozen.row : null;
  }
  const mandate = scoutMandateOf(row, agent);
  const human = mandate.terms.human;
  const moving = book ? unsettledOrder(book)?.mint ?? null : null;
  const policies = [mandate.policy, mandate.openSalePolicy!];
  let live: readonly unknown[];
  let budget: Readonly<{ data: Uint8Array }> | null;
  try {
    [live, budget] = await Promise.all([connection.getMultipleAccountsInfo(policies, "confirmed"), connection.getAccountInfo(mandate.budgetAccount, "confirmed")]);
  } catch {
    return notRead("Your budget's policies");
  }
  const standing = policies.filter((_policy, at) => live[at] !== null);
  const balance = budget ? heldIn(budget.data) : 0n;
  const first = [...(standing.length ? planStop({ ...mandate, policy: standing[0]!, openSalePolicy: standing[1] }) : []), ...(budget ? planWithdraw(mandate, balance) : [])];
  let accounts: Readonly<{ pubkey: PublicKey; program: PublicKey; data: Uint8Array }>[];
  try {
    const reads = await Promise.all(TOKEN_PROGRAMS.map((programId) => connection.getTokenAccountsByOwner(mandate.vault, { programId }, "confirmed")));
    accounts = reads.flatMap((read, at) => read.value.map(({ pubkey, account }) => ({ pubkey, program: TOKEN_PROGRAMS[at]!, data: account.data })));
  } catch {
    return notRead("The coins in your vault");
  }
  accounts = accounts.filter((account) => !account.pubkey.equals(mandate.budgetAccount) && account.data.length >= 165);
  const mintOf = (account: Readonly<{ data: Uint8Array }>) => new PublicKey(account.data.subarray(0, 32));
  const mints = [...new Set(accounts.map((account) => mintOf(account).toBase58()))].map((mint) => new PublicKey(mint));
  const mintInfo = new Map<string, Readonly<{ owner: PublicKey; data: Uint8Array }> | null>();
  try {
    for (let at = 0; at < mints.length; at += 100) {
      const part = mints.slice(at, at + 100);
      const infos = await connection.getMultipleAccountsInfo(part, "confirmed");
      part.forEach((mint, index) => mintInfo.set(mint.toBase58(), infos[index] ?? null));
    }
  } catch {
    return notRead("The coins in your vault");
  }
  /* The coins the Scout bought for her first; any other anyone sent, after. */
  const own = new Set((book ?? row).orders.filter((order) => order.side === "buy").map((order) => order.mint));
  accounts.sort((a, b) => Number(!own.has(mintOf(a).toBase58())) - Number(!own.has(mintOf(b).toBase58())));
  const skipped: { mint: string; reason: string }[] = [];
  const groups: TransactionInstruction[][] = [];
  const closes: CoinHome["close"][] = [];
  let shared: TransactionInstruction[] | null = null;
  let left = 0;
  for (const account of accounts) {
    const mint = mintOf(account).toBase58();
    const home = coinHome(mandate, account, mintInfo.get(mint) ?? null, own.has(mint));
    if ("reason" in home) {
      skipped.push({ mint, reason: home.reason });
      continue;
    }
    /* The coin of an order on its way may still move — it goes alone; so does every coin when her record did not read. */
    const sure = home.sure && mint !== moving && book !== null;
    if (!home.move.length) closes.push(home.close);
    else if (sure && shared && fits(human, [...shared, ...home.move])) {
      shared.push(...home.move);
      closes.push(home.close);
    } else if (groups.length >= COPY_STOP_COIN_TRANSACTIONS) left += 1;
    else {
      const group = [...home.move];
      groups.push(group);
      closes.push(home.close);
      shared = sure ? group : shared;
    }
  }
  const closing = closeTransactions(mandate, closes);
  const transactions = [...(first.length ? [first] : []), ...groups, ...closing.transactions];
  if (!transactions.length) return { ok: false, code: "NOTHING", reason: "Nothing left to stop.", skipped };
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return { ok: true, transactions: transactions.map((instructions) => toBase64(unsignedTransaction(human, instructions, blockhash))), skipped, left: left + closing.left, returnLamports: balance.toString() };
}

/** What of her budget still stands on chain: its policies, its budget's account, and whether anything is left in the vault. */
export async function scoutStanding(
  row: ScoutMoneyRow,
  agent: PublicKey,
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getTokenAccountsByOwner">,
): Promise<Readonly<{ policies: number; buy: boolean; account: boolean; rest: boolean }> | null> {
  const mandate = scoutMandateOf(row, agent);
  try {
    const [buy, sale, budget] = await connection.getMultipleAccountsInfo([mandate.policy, mandate.openSalePolicy!, mandate.budgetAccount], "confirmed");
    const reads = await Promise.all(TOKEN_PROGRAMS.map((programId) => connection.getTokenAccountsByOwner(mandate.vault, { programId }, "confirmed")));
    const coins = reads.some((read) => read.value.some(({ pubkey }) => !pubkey.equals(mandate.budgetAccount)));
    const policies = Number(buy !== null) + Number(sale !== null);
    return { policies, buy: buy !== null, account: budget !== null, rest: policies > 0 || budget !== null || coins };
  } catch {
    return null;
  }
}
