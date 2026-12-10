/**
 * The agent's budget behind the city's window, on devnet and on mainnet.
 *
 * The window asks for three things and each is a transaction the person's wallet signs and this server only relays:
 * turn the agent on with a budget (`review`), stop it and take the rest back (`stop`), and what stands now (`status`).
 * This server holds no key and signs nothing; the agent's own key and its trading are the engine's (`./run.server.ts`).
 *
 * The switch goes by the release protocol, as the ladder's does: devnet → a release with a point to roll
 * back to → the operator tries it himself. Mainnet is this change of code, merged after the
 * audit of Squads' policy layer; before it, no value of the switch opened mainnet.
 * - `RYNTRA_AGENT_MANDATE` — `devnet` or `mainnet` opens the routes; anything else closes them (they answer 404).
 * - `RYNTRA_AGENT_MANDATE_POOL` — the devnet DLMM pool the agent buys in (Jupiter is not deployed on devnet).
 * - `RYNTRA_AGENT_MANDATE_AGENT` — the agent's public address: the policy's one signer. On mainnet the address is the
 *   registry's (`solana-agent-signer`, its key in Google Cloud KMS) and nothing else; this, when set, must name it.
 * The chain is asked first, every time: an endpoint that is not the gate's network builds, relays and trades nothing.
 */

import { Connection, PublicKey, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";

import { ATTRIBUTION_REGISTRY } from "../attribution/registry.ts";
import { resolveEndpoint } from "../solana/rpc.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import { onDevnet } from "../bots/ladder/connection.server.ts";
import { fits, planEnable, planIncomeWithdraw, planStop, planWithdraw, planWithdrawHeld, planWithdrawPart, tokenAccountOf, unsignedTransaction, type HeldBalance, type IncomeHoldings, type Mandate } from "./human.ts";
import { RING_PROGRAM_ID, RING_SOL_INTERFACE, incomeAccountOf, incomeTermsOf, incomeVaultOf, ringCoinVault, userRecordOf, type IncomeTerms } from "./income.ts";
import type { SideFacts } from "../core/fee-policy.ts";
import { pairFeeBps } from "./fee-rates.ts";
import { agentFeeAccount, currentAgentFeeWallet, feeAccountRefusal } from "./fee.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, readPolicyHead, readProgramConfig, readSettings, settingsSyncInstruction, ssaAddress, SSA_PROGRAM_ID } from "./ssa.ts";
import { readShelfCoin, stocksOf, type StockShelf } from "./stocks.server.ts";
import { EXTENSION, TOKEN_2022_PROGRAM_ID, USDC_MINTS, isTokenProgram, mintExtensions, pausedNow, readCoin, type Coin } from "./token-2022.ts";
import { agentNetworkOf, budgetFund, budgetRefusal, type AgentBudget } from "./budget.ts";
import { heldIn } from "./result.ts";
import { HELD_SALE_WHOLE, SLIPPAGE_DEFAULT_BPS, heldAccountOf, proceedsAccountOf, slippageSigns } from "./terms.ts";
import { NO_TIDY, tidyIsEmpty, withTidy, type Tidy } from "./tidy.ts";
import { names, selfShareOf, sharedAccountAtStop, vaultNeighbours, type BooksOf, type Neighbours } from "./shared-vault.server.ts";
import { getGuardRuntime } from "../guard/runtime.ts";
import type { GuardStore } from "../guard/store.ts";
import { storeScreen, type CoinOrigin } from "./ryntra-coins.server.ts";
import { mandateOf, readEntry, rememberFund, rememberHeldDaily } from "./book.server.ts";
import { termsRefusal } from "./terms.ts";

export const MANDATE_ENV = "RYNTRA_AGENT_MANDATE";
export const MANDATE_POOL_ENV = "RYNTRA_AGENT_MANDATE_POOL";
export const MANDATE_AGENT_ENV = "RYNTRA_AGENT_MANDATE_AGENT";
/**
 * Her income into her private balance by itself: `devnet` opens it on devnet.
 * A mandate written with it keeps working on its own records (`./book.server.ts` `mandateOf`); only new ones need it.
 */
export const MANDATE_INCOME_ENV = "RYNTRA_AGENT_INCOME_PRIVATE";

export function incomeOpen(network: "devnet" | "mainnet", env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return network === "devnet" && env[MANDATE_INCOME_ENV]?.trim() === "devnet";
}

type Env = Readonly<Record<string, string | undefined>>;

const addressOf = (value: string | undefined): PublicKey | null => {
  const text = value?.trim();
  if (!text) return null;
  try {
    const key = new PublicKey(text);
    return key.toBase58() === text ? key : null;
  } catch {
    return null;
  }
};

export type MandateNetwork = "devnet" | "mainnet";

export type MandateGate =
  | Readonly<{ open: true; network: "devnet"; pool: PublicKey; agent: PublicKey }>
  | Readonly<{ open: true; network: "mainnet"; pool: null; agent: PublicKey }>
  | Readonly<{ open: false }>;

/** The agent's one address on mainnet: the registry's open `AGENT_SIGNER` row, whose key lives in Google Cloud KMS. */
export function registryAgent(rows = ATTRIBUTION_REGISTRY): PublicKey | null {
  const open = rows.filter((row) => row.role === "AGENT_SIGNER" && row.network === "solana" && row.end === null);
  return open.length === 1 ? addressOf(open[0]!.address ?? undefined) : null;
}

/** The server's switch: devnet with its pool and its agent, mainnet with the registry's agent, or closed. */
export function mandateGate(env: Env): MandateGate {
  const network = env[MANDATE_ENV]?.trim();
  if (network === "mainnet") {
    const agent = registryAgent();
    const named = env[MANDATE_AGENT_ENV]?.trim();
    return agent && (!named || named === agent.toBase58()) ? { open: true, network: "mainnet", pool: null, agent } : { open: false };
  }
  if (network !== "devnet") return { open: false };
  const pool = addressOf(env[MANDATE_POOL_ENV]);
  const agent = addressOf(env[MANDATE_AGENT_ENV]);
  return pool && agent ? { open: true, network: "devnet", pool, agent } : { open: false };
}

/** Mainnet's genesis hash: the chain itself says which network an endpoint serves. */
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

const onMainnetKnown = new WeakMap<object, true>();

/** Whether a connection really serves the network: asked of the chain, a yes kept per connection. */
export async function onNetwork(connection: Pick<Connection, "getGenesisHash">, network: MandateNetwork): Promise<boolean> {
  if (network === "devnet") return onDevnet(connection);
  if (onMainnetKnown.has(connection)) return true;
  const ok = await connection.getGenesisHash().then((hash) => hash === MAINNET_GENESIS, () => false);
  if (ok) onMainnetKnown.set(connection, true);
  return ok;
}

const notNetwork = (network: MandateNetwork) => ({ ok: false as const, code: network === "devnet" ? "NOT_DEVNET" : "NOT_MAINNET", reason: `The endpoint is not ${network}.` });

const cached = new Map<MandateNetwork, { url: string; connection: Connection }>();
export function mandateConnection(network: MandateNetwork = "devnet"): Connection {
  const url = resolveEndpoint(network);
  const kept = cached.get(network);
  if (kept && kept.url === url) return kept.connection;
  const connection = new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true });
  cached.set(network, { url, connection });
  return connection;
}

const toBase64 = (tx: VersionedTransaction) => Buffer.from(tx.serialize()).toString("base64");

/** The mandate as the window keeps it: public addresses and the terms' numbers. */
export type MandateRecord = Readonly<{
  owner: string;
  settings: string;
  vault: string;
  policy: string;
  budget: string;
  perTrade: string;
  perDay: string;
  expiresAt: string;
  /**
   * The sale's own policy, the coin the agent keeps in the vault (its token program when not Token's), and the
   * most of it the sale's policy lets out in a day, base units (`./terms.ts` `heldDailyMax`; `HELD_SALE_WHOLE` from now on).
   */
  salePolicy?: string;
  held?: string;
  heldProgram?: string;
  heldDaily?: string;
  /**
   * The income policy and her private address's owner hash (hex) it pins — her income goes into her private
   * balance by itself. The income vault is the smart account's vault `INCOME_VAULT_INDEX` (`./income.ts`); the view tag is her wallet.
   */
  incomePolicy?: string;
  incomeHash?: string;
  /**
   * The fee wallet of 2026-12-01: the fee wallet whose accounts the mandate's policy pins for Ryntra's fee, as she signed
   * it (`./terms.ts` `feeWallet`). Absent — a mandate of before 2026-12-01, which pays the wallet of 2026-10.
   */
  feeWallet?: string;
  /**
   * The slippage her policy holds, basis points as digits (`./terms.ts` `slippageOfRecord`), when she picked
   * another than 1 %; absent — 1 %, as every budget before. The policy holds it on chain at every trade.
   */
  slippageBps?: string;
}>;

export const recordOf = (mandate: Mandate): MandateRecord => ({
  owner: mandate.terms.human.toBase58(),
  settings: mandate.settings.toBase58(),
  vault: mandate.vault.toBase58(),
  policy: mandate.policy.toBase58(),
  budget: mandate.budgetAccount.toBase58(),
  perTrade: mandate.terms.perTrade.toString(),
  perDay: mandate.terms.perDay.toString(),
  expiresAt: mandate.terms.expiresAt.toString(),
  ...(mandate.salePolicy && mandate.terms.heldCoin
    ? {
        salePolicy: mandate.salePolicy.toBase58(),
        held: mandate.terms.heldCoin.mint.toBase58(),
        ...(mandate.terms.heldCoin.program.equals(TOKEN_PROGRAM_ID) ? {} : { heldProgram: mandate.terms.heldCoin.program.toBase58() }),
        heldDaily: mandate.terms.heldCoin.dailyMax.toString(),
      }
    : {}),
  ...(mandate.incomePolicy && mandate.terms.income ? { incomePolicy: mandate.incomePolicy.toBase58(), incomeHash: Buffer.from(mandate.terms.income.ownerHash).toString("hex") } : {}),
  ...(mandate.terms.feeWallet ? { feeWallet: mandate.terms.feeWallet.toBase58() } : {}),
  ...(mandate.terms.slippageBps !== SLIPPAGE_DEFAULT_BPS ? { slippageBps: String(mandate.terms.slippageBps) } : {}),
});

/** `fundLamports` — what the signature moves into her vault; `networkLamports` — what it gives the agent for its fees. */
/** `incomeSkipped` — she asked for her income to go private and the budget is written without it: why. */
export type ReviewResult =
  | Readonly<{ ok: true; record: MandateRecord; transactions: readonly string[]; fundLamports: string; networkLamports?: string; incomeSkipped?: string; keptLamports?: string; keptOwnLamports?: string; homeWrapped?: true }>
  | Readonly<{ ok: false; code: string; reason: string }>;

/**
 * The chain's clock, in seconds, at its newest confirmed slot — or null when the node cannot say. A node often has no
 * block for the very newest slot yet («Block not available for slot», -32004) and throws rather than answering null;
 * that is the same «cannot say» as a null, and the caller's wall-clock fallback stands for both (a budget's
 * review was refused on this throw).
 */
export async function chainSeconds(connection: Pick<Connection, "getSlot" | "getBlockTime">): Promise<number | null> {
  try {
    return await connection.getBlockTime(await connection.getSlot("confirmed"));
  } catch {
    return null;
  }
}

/** The token the pool sells for SOL — what the agent buys for her; the DLMM SDK reads the pool (loaded on use). */
export async function poolOtherToken(connection: Connection, pool: PublicKey): Promise<PublicKey> {
  const DLMM = (await import("@meteora-ag/dlmm")).default;
  const read = await DLMM.create(connection, pool, { cluster: "devnet" });
  return read.tokenX.publicKey.equals(NATIVE_MINT) ? read.tokenY.publicKey : read.tokenX.publicKey;
}

/** One side's facts as a person's swap reads them (`../core/solana-swap/fee-route.server.ts`), loaded on first use. */
const swapSide = async (mint: string): Promise<SideFacts | null> => (await import("../core/solana-swap/fee-route.server.ts")).readSideFacts(mint);

const sentence = (reason: string): string => `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`;

type BuyDependencies = Readonly<{ sides?: (mint: string) => Promise<SideFacts | null>; stocks?: StockShelf }>;

/** How much of the coin `lamports` of SOL buy at the venue now, base units — the venue's own quote; throws when not read. */
export type DayCoins = (coin: PublicKey, lamports: bigint) => Promise<bigint>;

/**
 * The coin as the agent will buy it for a budget, or why it will not — asked before she signs anything, by the very
 * reading every buy goes by (`./jupiter.server.ts` `jupiterVenue`, `./agent-service.server.ts` `dlmmVenue`): the mint read
 * from the chain, a coin of the token programs with every feature on the agent's list (`./token-2022.ts`) — a stock
 * only one the engine itself finds on the shelf, with its switches open (`./stocks.server.ts`) — and, on mainnet, a pair
 * Ryntra's table names a router fee for. A budget signed for a coin the agent then refuses at every buy gives it her
 * SOL for the network's fees and buys nothing.
 */
export async function coinForBudget(
  coin: PublicKey,
  network: MandateNetwork,
  connection: Pick<Connection, "getAccountInfo" | "getEpochInfo">,
  dependencies: BuyDependencies = {},
): Promise<Readonly<{ ok: true; coin: Coin }> | Readonly<{ ok: false; code: "UNAVAILABLE" | "REFUSED"; reason: string }>> {
  const info = await connection.getAccountInfo(coin).catch(() => null);
  if (!info) return { ok: false, code: "UNAVAILABLE", reason: "The coin the agent buys is not readable." };
  /* A transfer fee's rate is the epoch's; a coin of Token has none. */
  let epoch: bigint | undefined;
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    const read = await Promise.resolve()
      .then(() => connection.getEpochInfo("confirmed"))
      .then((answer) => BigInt(answer.epoch), () => null);
    if (read === null) return { ok: false, code: "UNAVAILABLE", reason: "The chain's epoch is not readable." };
    epoch = read;
  }
  const reading = network === "mainnet" ? await readShelfCoin(coin, info, epoch, dependencies.stocks ?? stocksOf(network)) : readCoin(coin, info, epoch);
  if (!reading.ok) return { ok: false, code: "REFUSED", reason: sentence(reading.reason) };
  /* Devnet's coin is one no catalogue reads: the table prices it by its mint alone, and always names a rate. */
  if (network === "mainnet") {
    const read = dependencies.sides ?? swapSide;
    const budget = NATIVE_MINT.toBase58();
    const [input, output] = await Promise.all([read(budget), read(coin.toBase58())]).catch(() => [null, null]);
    if (!output) return { ok: false, code: "UNAVAILABLE", reason: "The coin's facts are not readable." };
    if (pairFeeBps(budget, coin.toBase58(), { input, output, nowMs: Date.now() }) === null) return { ok: false, code: "REFUSED", reason: "The agent does not trade this pair: Ryntra's table names no router fee for it." };
  }
  return { ok: true, coin: reading.coin };
}

/**
 * The fee wallet of 2026-12-01 — the fee wallet a mandate signed now names (`./fee.ts` `currentAgentFeeWallet`), once its
 * account of the budget's mint (SOL) is on chain: every buy of the agent pays into it, and the signer and the venue refuse a
 * trade whose fee account is not there (`./fee.ts` `feeAccountRefusal`). Not there yet — said before her signature.
 */
export async function feeWalletReady(
  connection: Pick<Connection, "getAccountInfo">,
  budgetMint: PublicKey = NATIVE_MINT,
): Promise<Readonly<{ ok: true; wallet: PublicKey }> | Readonly<{ ok: false; code: "UNAVAILABLE"; reason: string }>> {
  let wallet: PublicKey;
  try {
    wallet = currentAgentFeeWallet();
  } catch {
    return { ok: false, code: "UNAVAILABLE", reason: "Ryntra's fee wallet is not named." };
  }
  const info = await Promise.resolve()
    .then(() => connection.getAccountInfo(agentFeeAccount(budgetMint, wallet), "confirmed"))
    .catch(() => undefined);
  if (info === undefined) return { ok: false, code: "UNAVAILABLE", reason: "Ryntra's fee account is not readable." };
  const refusal = feeAccountRefusal(info, budgetMint, wallet);
  if (!refusal) return { ok: true, wallet };
  return { ok: false, code: "UNAVAILABLE", reason: info === null ? "Ryntra's fee account is not open yet — try again shortly." : sentence(refusal) };
}

/** How long her review waits for the fund ticket to be kept — a slow store costs her no more than this. */
export const FUND_TICKET_WAIT_MS = 1_500;

/** The promise, or — past `ms` — nothing more is waited for (it goes on, its answer unheard). */
async function withinMs(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn the agent on: the person's unsigned transactions (one approval), for her own budget — the day's cap, the trade's
 * and the term she wrote (no ceiling of Ryntra's, `./budget.ts`) — on her smart account, the one she already
 * has or a new one. On devnet the agent buys the pool's coin; on mainnet the coin she names, by Jupiter's route. A coin
 * the agent would refuse at its buys is refused here, before a signature (`coinForBudget`).
 */
export async function reviewEnable(
  input: Readonly<{ owner: string; budget: AgentBudget; smartAccount?: string | null; coin?: string | null; exit?: boolean; income?: boolean; /** The slippage she picks; absent — 1 %. */ slippageBps?: number }>,
  gate: Extract<MandateGate, { open: true }>,
  connection: Connection = mandateConnection(gate.network),
  dependencies: Readonly<{
    receiveMint?: (connection: Connection, pool: PublicKey) => Promise<PublicKey>;
    origin?: (mint: string) => Promise<CoinOrigin>;
    /** Where the coin's day limit read here is kept for the book to check at joining (`./book.server.ts` `heldDailyKnown`). */
    remember?: (ticket: Readonly<{ policy: string; heldDaily: string }>) => Promise<void>;
    /** Where the figure her signature moves into the vault is kept for the book to join with (`./book.server.ts` `fundTicketOf`). */
    rememberFund?: (ticket: Readonly<{ policy: string; perTrade: string; perDay: string; expiresAt: string; fundRaw: string }>) => Promise<void>;
    /** The environment the income switch is read from (`incomeOpen`). */
    env?: Readonly<Record<string, string | undefined>>;
  }> &
    BuyDependencies = {},
): Promise<ReviewResult> {
  const budgetWrong = budgetRefusal(input.budget);
  if (budgetWrong) return { ok: false, code: "VALIDATION_ERROR", reason: `Not a budget: ${budgetWrong}.` };
  const slippageBps = input.slippageBps ?? SLIPPAGE_DEFAULT_BPS;
  if (!slippageSigns(slippageBps)) return { ok: false, code: "VALIDATION_ERROR", reason: "Not a slippage: a whole number of basis points under the whole trade." };
  if (!(await onNetwork(connection, gate.network))) return notNetwork(gate.network);
  const owner = addressOf(input.owner);
  if (!owner) return { ok: false, code: "VALIDATION_ERROR", reason: "Not a wallet address." };
  if (owner.equals(gate.agent)) return { ok: false, code: "VALIDATION_ERROR", reason: "The agent is not the person." };
  const named = gate.network === "mainnet" ? addressOf(input.coin ?? undefined) : null;
  if (gate.network === "mainnet" && (!named || named.equals(NATIVE_MINT))) return { ok: false, code: "VALIDATION_ERROR", reason: "Name the coin the agent buys." };
  /* Before she signs anything — a coin of Ryntra's launchpad, or her own, is never the agent's to buy. */
  if (named) {
    const origin = await (dependencies.origin ?? storeScreen(getGuardRuntime().store, gate.network).origin)(named.toBase58()).catch(() => null);
    if (!origin) return { ok: false, code: "UNAVAILABLE", reason: "Ryntra's launch registry is not readable." };
    if (origin.launchedHere) return { ok: false, code: "REFUSED", reason: origin.creator === owner.toBase58() ? "The agent does not buy your own coin." : "The agent does not buy coins launched on Ryntra." };
  }
  const budget = input.budget;
  const fund = budgetFund(budget);
  const network = agentNetworkOf(budget);
  const now = BigInt((await chainSeconds(connection)) ?? Math.floor(Date.now() / 1000));
  let account: Parameters<typeof planEnable>[0]["account"];
  const known = addressOf(input.smartAccount ?? undefined);
  const settingsInfo = known ? await connection.getAccountInfo(known) : null;
  if (known && settingsInfo && settingsInfo.owner.equals(SSA_PROGRAM_ID)) {
    account = { kind: "present", settings: known, state: readSettings(settingsInfo.data) };
  } else {
    const config = await connection.getAccountInfo(ssaAddress.programConfig());
    if (!config) return { ok: false, code: "UNAVAILABLE", reason: "The smart account program is not readable." };
    account = { kind: "absent", config: readProgramConfig(config.data) };
  }
  /* What the agent buys for her — the pool's other token on devnet, the coin she names on mainnet; she opens its account now. */
  let receive: PublicKey;
  if (named) {
    receive = named;
  } else {
    if (gate.network === "mainnet") return { ok: false, code: "VALIDATION_ERROR", reason: "Name the coin the agent buys." };
    try {
      receive = await (dependencies.receiveMint ?? poolOtherToken)(connection, gate.pool);
    } catch {
      return { ok: false, code: "UNAVAILABLE", reason: "The devnet pool is not readable." };
    }
  }
  /*
   * Before she signs: the coin is one the agent buys. Her account of it, and the vault's, then open under the coin's own
   * program — a coin of Token-2022 (a launchpad's coin, a stock) has no account under Token, and a budget whose signature
   * tried to open one there never landed (the mainnet fork).
   */
  const bought = await coinForBudget(receive, gate.network, connection, dependencies);
  if (!bought.ok) return bought;
  const receiveProgram = bought.coin.program;
  /*
   * The fee wallet of 2026-12-01: a budget she signs now pays the registry's open fee wallet, into its account of the
   * budget's mint. One that is not on chain yet (the operator opens it once) would refuse every buy after her signature, so it
   * is said before she signs, as a coin the agent would refuse is.
   */
  const feeWallet = await feeWalletReady(connection);
  if (!feeWallet.ok) return feeWallet;
  /*
   * The agent keeps the coin in her vault and sells it on its own, under a sale's policy beside the buy's.
   * That policy names the coin with no day's ceiling (`HELD_SALE_WHOLE`) — her stop sells the whole position at
   * once — so no price is read for it any more: the coin is the one the agent buys (`coinForBudget`, above).
   */
  const dailyMax: bigint | null = input.exit ? HELD_SALE_WHOLE : null;
  /*
   * Her income into her private balance by itself — her private address read from the chain, never from her
   * request. Where the switch is closed (every mainnet), where her wallet has no private balance or the ring does not take
   * the coin, the budget is the one it always was: asking changes nothing there.
   */
  let income: IncomeTerms | null = null;
  let incomeSkipped: string | undefined;
  if (input.income && incomeOpen(gate.network, dependencies.env)) {
    const settings = account.kind === "present" ? account.settings : ssaAddress.settings(account.config.smartAccountIndex + 1n);
    /* A bot that keeps its coin brings her only a sale's SOL: the ring need not take its coin. */
    const answer = await incomeTermsFor(connection, { owner, settings, coin: input.exit ? null : { mint: receive, program: receiveProgram } });
    if ("refusal" in answer && answer.refusal.code === "UNAVAILABLE") return answer.refusal;
    if ("income" in answer) income = answer.income;
    else incomeSkipped = answer.refusal.reason;
  } else if (input.income) incomeSkipped = "Income into the private balance by itself is not open here.";
  let plan;
  try {
    plan = planEnable({
      cluster: gate.network,
      terms: {
        ...(income ? { income } : {}),
        human: owner,
        agent: gate.agent,
        budgetMint: NATIVE_MINT,
        perTrade: budget.perTrade,
        perDay: budget.perDay,
        slippageBps,
        expiresAt: now + BigInt(budget.days) * 86_400n,
        venue: gate.network === "mainnet" ? { kind: "jupiter" } : { kind: "dlmm", pool: gate.pool },
        /* The agent keeps the coin in her vault and may sell it on its own — a second policy, the same approval. */
        ...(dailyMax !== null ? { heldCoin: { mint: receive, program: receiveProgram, dailyMax } } : {}),
        /* The fee wallet of 2026-12-01: a budget she signs now pays the registry's open fee wallet. */
        feeWallet: feeWallet.wallet,
      },
      account,
      fund,
      nowSeconds: now,
      receiveMints: [{ mint: receive, program: receiveProgram }],
      agentFeeLamports: network,
    });
  } catch (error) {
    return { ok: false, code: "REFUSED", reason: error instanceof Error ? error.message : "The mandate is not written." };
  }
  const record = recordOf(plan.mandate);
  /* The coin's day limit read here is the one the mandate joins the book with — kept before she is shown it. */
  if (record.heldDaily !== undefined) {
    const remember = dependencies.remember ?? ((ticket: Readonly<{ policy: string; heldDaily: string }>) => rememberHeldDaily(getGuardRuntime().store, gate.network, ticket));
    const kept = await remember({ policy: record.policy, heldDaily: record.heldDaily }).then(
      () => true,
      () => false,
    );
    if (!kept) return { ok: false, code: "UNAVAILABLE", reason: "The agent's book is not readable." };
  }
  /*
   * The figure her signature moves into the vault, kept for the book to join with whenever she joins. Not kept,
   * the book reads her numbers back at joining, as ever: nothing here stops her signature.
   */
  const rememberFundOf = dependencies.rememberFund ?? ((ticket: Parameters<typeof rememberFund>[2]) => rememberFund(getGuardRuntime().store, gate.network, ticket));
  await withinMs(
    Promise.resolve().then(() => rememberFundOf({ policy: record.policy, perTrade: record.perTrade, perDay: record.perDay, expiresAt: record.expiresAt, fundRaw: fund.toString() })),
    FUND_TICKET_WAIT_MS,
  ).catch(() => undefined);
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return {
    ok: true,
    record,
    transactions: plan.transactions.map((instructions) => toBase64(unsignedTransaction(owner, instructions, blockhash))),
    fundLamports: fund.toString(),
    networkLamports: network.toString(),
    ...(incomeSkipped ? { incomeSkipped } : {}),
  };
}

/**
 * A bot already at work, its income into her private balance from now on: one approval. Its policies are
 * removed and written again — the same caps, the same end, the same coin — with the income vault as their payee, and the
 * income policy beside them. The budget stays where it is: nothing moves into or out of her vault. The answer's record is
 * the bot's new one; `carryIncome` (`./book.server.ts`) moves the agent's book to it once the approval landed.
 */
export async function reviewIncome(
  input: Readonly<{ owner: string; policy: string }>,
  gate: Extract<MandateGate, { open: true }>,
  connection: Connection,
  deps: Readonly<{ store: GuardStore; env?: Readonly<Record<string, string | undefined>> }>,
): Promise<ReviewResult> {
  if (!incomeOpen(gate.network, deps.env)) return { ok: false, code: "NOT_HERE", reason: "Income into the private balance by itself is not open here." };
  if (!(await onNetwork(connection, gate.network))) return notNetwork(gate.network);
  const owner = addressOf(input.owner);
  if (!owner || !addressOf(input.policy)) return { ok: false, code: "VALIDATION_ERROR", reason: "Not addresses." };
  const entry = await readEntry(deps.store, input.policy, gate.network).catch(() => null);
  if (!entry || entry.record.owner !== input.owner) return { ok: false, code: "NOT_FOUND", reason: "The agent does not work for this budget." };
  if (entry.record.incomePolicy) return { ok: false, code: "ALREADY", reason: "Its income goes into the private balance already." };
  if (entry.status !== "working" && entry.status !== "paused") return { ok: false, code: "REFUSED", reason: "The agent is not at work for this budget." };
  const mandate = mandateOf(entry, gate);
  const [settingsInfo, mintInfo] = await connection.getMultipleAccountsInfo([mandate.settings, new PublicKey(entry.receiveMint)], "confirmed");
  if (!settingsInfo || !settingsInfo.owner.equals(SSA_PROGRAM_ID) || !mintInfo) return { ok: false, code: "UNAVAILABLE", reason: "The smart account is not readable." };
  const coin = { mint: new PublicKey(entry.receiveMint), program: mintInfo.owner };
  const answer = await incomeTermsFor(connection, { owner, settings: mandate.settings, coin });
  if ("refusal" in answer) return answer.refusal;
  /* She signs her rules again: from now on they pay the registry's open fee wallet (the fee wallet of 2026-12-01). */
  const feeWallet = await feeWalletReady(connection);
  if (!feeWallet.ok) return feeWallet;
  const terms = { ...mandate.terms, income: answer.income, feeWallet: feeWallet.wallet };
  const now = BigInt((await chainSeconds(connection)) ?? Math.floor(Date.now() / 1000));
  const wrong = termsRefusal(terms, now);
  if (wrong) return { ok: false, code: "REFUSED", reason: sentence(wrong) };
  let plan;
  try {
    plan = planEnable({ cluster: gate.network, terms, account: { kind: "present", settings: mandate.settings, state: readSettings(settingsInfo.data) }, fund: 0n, nowSeconds: now, receiveMints: [coin], agentFeeLamports: 0n });
  } catch (error) {
    return { ok: false, code: "REFUSED", reason: error instanceof Error ? error.message : "The mandate is not written." };
  }
  /* Her old rules go first, in the same approval: from the next block only the new ones stand. */
  const stop = planStop(mandate);
  const [first, ...rest] = plan.transactions;
  const transactions = first && fits(owner, [...stop, ...first]) ? [[...stop, ...first], ...rest] : [stop, ...plan.transactions];
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return { ok: true, record: recordOf(plan.mandate), transactions: transactions.map((instructions) => toBase64(unsignedTransaction(owner, instructions, blockhash))), fundLamports: "0", networkLamports: "0" };
}

/**
 * Her income terms, read from the chain: her record in the ring's registry (no record — no private balance to
 * put income in), and the ring's vault of the coin the agent buys for her (the income policy cannot open one — the ring
 * must already take the coin). Only coins of Token: the ring's Token-2022 rules are its own to change.
 */
export async function incomeTermsFor(
  connection: Pick<Connection, "getMultipleAccountsInfo">,
  input: Readonly<{ owner: PublicKey; settings: PublicKey; coin: Readonly<{ mint: PublicKey; program: PublicKey }> | null }>,
): Promise<Readonly<{ income: IncomeTerms }> | Readonly<{ refusal: Readonly<{ ok: false; code: string; reason: string }> }>> {
  /* `coin` null — only SOL is income (a bot that keeps its coin brings her a sale's SOL): the ring takes SOL as it is. */
  if (input.coin && !input.coin.program.equals(TOKEN_PROGRAM_ID)) return { refusal: { ok: false, code: "REFUSED", reason: "This coin does not go into the private balance by itself yet." } };
  const [record, coinVault] = await connection
    .getMultipleAccountsInfo([userRecordOf(input.owner), input.coin ? ringCoinVault(input.coin.mint).address : RING_SOL_INTERFACE], "confirmed")
    .catch(() => [undefined, undefined]);
  if (record === undefined) return { refusal: { ok: false, code: "UNAVAILABLE", reason: "The private balance is not readable." } };
  const income = incomeTermsOf({ settings: input.settings, owner: input.owner, record: record ? Uint8Array.from(record.data) : undefined });
  if (!income) return { refusal: { ok: false, code: "NO_PRIVATE_BALANCE", reason: "Turn on your private balance first." } };
  if (!coinVault) return { refusal: { ok: false, code: "REFUSED", reason: "The private balance does not take this coin yet." } };
  return { income };
}

/**
 * Whether a policy account is an income policy of this smart account — its own head, the ring's program and the
 * income vault's wrapped SOL named. A sale's policy names that account too (its money lands there), never the ring.
 */
function isIncomePolicy(info: Readonly<{ owner: PublicKey; data: Uint8Array }> | null | undefined, settings: PublicKey, at: PublicKey): boolean {
  if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return false;
  try {
    const head = readPolicyHead(info.data);
    return head.settings.equals(settings) && ssaAddress.policy(settings, head.seed).equals(at) && carries(info.data, RING_PROGRAM_ID) && carries(info.data, incomeAccountOf(incomeVaultOf(settings), NATIVE_MINT));
  } catch {
    return false;
  }
}

/** The most policies of one account her stop looks through for another income policy. */
const POLICIES_LOOKED_AT = 300;

/**
 * Her income at her stop: the income policy `named` (verified on chain), and what the income vault holds — only
 * when no other income policy of her account still stands (every bot of one smart account shares the income vault: emptying
 * it under a running bot would stop that bot's deposits). What comes home is only what moves safely: accounts of Token (no
 * Token-2022 — a transfer hook is the coin's own program), not frozen, at their canonical address. Null — nothing to do.
 */
export async function incomeAtStop(
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getTokenAccountsByOwner">,
  settings: PublicKey,
  named: PublicKey | null,
): Promise<Readonly<{ policy: PublicKey | null; holdings: IncomeHoldings | null }> | null> {
  const vault = incomeVaultOf(settings);
  const wrapped = incomeAccountOf(vault, NATIVE_MINT);
  const [policyInfo, vaultInfo, wrappedInfo, settingsInfo] = await connection.getMultipleAccountsInfo([named ?? PublicKey.default, vault, wrapped, settings], "confirmed");
  const policy = named && isIncomePolicy(policyInfo, settings, named) ? named : null;
  /* Another income policy standing on the account: the vault stays as it is. */
  const counter = settingsInfo && settingsInfo.owner.equals(SSA_PROGRAM_ID) ? (readSettings(settingsInfo.data).policySeed ?? 0n) : 0n;
  const seeds = Array.from({ length: Math.min(Number(counter), POLICIES_LOOKED_AT) }, (_, at) => counter - BigInt(at)).filter((seed) => seed >= 1n);
  const addresses = seeds.map((seed) => ssaAddress.policy(settings, seed)).filter((at) => !named || !at.equals(named));
  for (let at = 0; at < addresses.length; at += 100) {
    const part = addresses.slice(at, at + 100);
    const infos = await connection.getMultipleAccountsInfo(part, "confirmed");
    if (infos.some((info, index) => isIncomePolicy(info, settings, part[index]!))) return policy ? { policy, holdings: null } : null;
  }
  const found: { mint: PublicKey; program: PublicKey; balance: bigint }[] = [];
  const { value } = await connection.getTokenAccountsByOwner(vault, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  for (const entry of value) {
    const data = Uint8Array.from(entry.account.data);
    /* An account of Token: mint 0..32, owner 32..64, amount 64..72, state at 108 (2 — frozen). */
    if (data.length < 165 || entry.pubkey.equals(wrapped) || data[108] === 2) continue;
    const mint = new PublicKey(data.subarray(0, 32));
    if (!entry.pubkey.equals(incomeAccountOf(vault, mint, TOKEN_PROGRAM_ID))) continue;
    found.push({ mint, program: TOKEN_PROGRAM_ID, balance: heldIn(data) });
  }
  const mints = found.length ? await connection.getMultipleAccountsInfo(found.map((coin) => coin.mint), "confirmed") : [];
  const coins = found.map((coin, at) => ({ ...coin, decimals: mints[at] && mints[at]!.data.length > 44 ? mints[at]!.data[44]! : 0 }));
  /* Lamports sent to the closed wrapped account's address make a system account there: only a Token account is closed. */
  const holdings: IncomeHoldings = { coins, wrapped: Boolean(wrappedInfo && wrappedInfo.owner.equals(TOKEN_PROGRAM_ID) && wrappedInfo.data.length === 165), lamports: BigInt(vaultInfo?.lamports ?? 0) };
  if (!policy && !coins.length && !holdings.wrapped && holdings.lamports === 0n) return null;
  return { policy, holdings };
}

/**
 * What the stop's transaction also tidies (`./tidy.ts`): read by the caller from the agent's book and the chain —
 * her sold sales' mandates, the vault's empty account of the coin, her wSOL.
 */
export type StopTidy = (mandate: Readonly<{ owner: PublicKey; settings: PublicKey; vault: PublicKey; policy: PublicKey }>) => Promise<Tidy>;

/**
 * What the agent's book says of this buying mandate's sale — the sale's policy and the coin the agent keeps;
 * null — the book knows none, or was not read. Only a word: the stop finds the sale on chain itself and checks this
 * against what stands there (`keptSaleOf`).
 */
export type StopSale = (mandate: Readonly<{ owner: PublicKey; settings: PublicKey; policy: PublicKey }>) => Promise<Readonly<{ salePolicy: PublicKey; held: Readonly<{ mint: PublicKey; program: PublicKey }> }> | null>;

const carries = (data: Uint8Array, key: PublicKey) => Buffer.from(data).indexOf(key.toBuffer()) >= 0;

type Kept = Readonly<{ mint: PublicKey; program: PublicKey }>;

/**
 * The agent's sale beside this buying mandate, as the chain has it, or null. The sale's policy is written in
 * the same approval as the buy's, at the next seed of her account (`./human.ts` `planEnable`):
 * - the buy's policy still stands — the sale is the policy at its seed + 1, whatever the book says;
 * - the buy's policy is gone — the sale the book names, when its own seed − 1 is the buy's.
 * Either way it is a policy of her account whose one signer is the agent (the buy's own, or the gate's), naming her own
 * account of the budget's token and the vault's account of the coin the agent keeps — an account the buy's policy names
 * too, while it stands. The coin is the book's, or — the book silent — the one both policies' own bytes name,
 * or, last, the vault's own account that both policies name.
 *
 * `"unread"`: the sale's place could not be read at all — the stop is not built without
 * it, rather than built leaving the agent's sale standing.
 */
async function keptSaleOf(
  connection: Pick<Connection, "getAccountInfo" | "getTokenAccountsByOwner">,
  input: Readonly<{ owner: PublicKey; settings: PublicKey; vault: PublicKey; budgetAccount: PublicKey; policy: PublicKey; buy: Readonly<{ data: Uint8Array }> | null; agent: PublicKey | null; word: Awaited<ReturnType<StopSale>> }>,
): Promise<Readonly<{ policy: PublicKey; held: Kept | null }> | null | "unread"> {
  const { settings, vault, buy, word } = input;
  let place: PublicKey | null = null;
  let agent = input.agent;
  if (buy) {
    let head;
    try {
      head = readPolicyHead(buy.data);
    } catch {
      return null;
    }
    if (!head.settings.equals(settings) || !ssaAddress.policy(settings, head.seed).equals(input.policy) || head.signers.length !== 1) return null;
    agent = head.signers[0]!.key;
    place = ssaAddress.policy(settings, head.seed + 1n);
  } else if (word) {
    place = word.salePolicy;
  }
  if (!place || !agent) return null;
  const info = await Promise.resolve()
    .then(() => connection.getAccountInfo(place, "confirmed"))
    .then(
      (read) => read,
      () => "unread" as const,
    );
  if (info === "unread") return "unread";
  if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return null;
  let head;
  try {
    head = readPolicyHead(info.data);
  } catch {
    return null;
  }
  if (!head.settings.equals(settings) || !ssaAddress.policy(settings, head.seed).equals(place) || head.seed < 2n || !ssaAddress.policy(settings, head.seed - 1n).equals(input.policy)) return null;
  if (head.signers.length !== 1 || !head.signers[0]!.key.equals(agent)) return null;
  /* A sale's money lands in her wallet — or, her income going private, in the income vault of the same account. */
  if (!carries(info.data, proceedsAccountOf({ human: input.owner, budgetMint: NATIVE_MINT })) && !carries(info.data, incomeAccountOf(incomeVaultOf(settings), NATIVE_MINT))) return null;
  const names = (coin: PublicKey) => carries(info.data, coin) && (!buy || carries(buy.data, coin));
  if (word && names(heldAccountOf(vault, word.held))) return { policy: place, held: word.held };
  /* The book silent: only with the buy's policy standing — the vault's account of a coin both policies name. */
  if (!buy) return null;
  const named = coinNamedBy(info.data, vault, names, input.budgetAccount);
  if (named) return { policy: place, held: named };
  for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const accounts = await Promise.resolve()
      .then(() => connection.getTokenAccountsByOwner(vault, { programId: program }, "confirmed"))
      .then((read) => read.value, () => []);
    for (const { pubkey, account } of accounts) {
      if (pubkey.equals(input.budgetAccount) || account.data.length < 32) continue;
      const held = { mint: new PublicKey(account.data.subarray(0, 32)), program };
      if (heldAccountOf(vault, held).equals(pubkey) && names(pubkey)) return { policy: place, held };
    }
  }
  return null;
}

/**
 * The coin the agent keeps, from the sale policy's own bytes: its day limit names the coin's mint, and the
 * vault's account of that mint under its token program is named by both policies (`names`). Every 32 bytes of the policy
 * are tried as a mint; nothing is read from the chain, so a vault whose account of the coin is closed, or an RPC that
 * does not answer `getTokenAccountsByOwner`, still finds it. Null — no such coin.
 *
 * Never the budget's money (the lead's review of #1972, BLOCKER): Jupiter's sale names the vault's own account of wSOL —
 * the budget's, which the buy names too — and SOL's mint before the coin's day limit, so a budget mint (SOL, USDC) and
 * the budget's account are skipped, as the vault's scan below skips it; taking wSOL for the coin would withdraw the
 * budget's account twice in her stop and fail it every time.
 */
function coinNamedBy(data: Uint8Array, vault: PublicKey, names: (account: PublicKey) => boolean, budgetAccount: PublicKey): Kept | null {
  const bytes = Buffer.from(data);
  const seen = new Set<string>();
  for (let at = 0; at + 32 <= bytes.length; at += 1) {
    const window = bytes.subarray(at, at + 32);
    const hex = window.toString("hex");
    if (seen.has(hex)) continue;
    seen.add(hex);
    const mint = new PublicKey(window);
    if (mint.equals(NATIVE_MINT) || USDC_MINTS.some((usdc) => usdc.equals(mint))) continue;
    for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      let account: PublicKey;
      try {
        account = heldAccountOf(vault, { mint, program });
      } catch {
        continue;
      }
      if (!account.equals(budgetAccount) && names(account)) return { mint, program };
    }
  }
  return null;
}

/** Whether a mint withholds a fee on transfers; null — not read whole. */
function withholds(mint: Readonly<{ owner: PublicKey; data: Uint8Array }>): boolean | null {
  if (!mint.owner.equals(TOKEN_2022_PROGRAM_ID)) return false;
  try {
    return mintExtensions(mint.data).some((extension) => extension.type === EXTENSION.TransferFeeConfig);
  } catch {
    return null;
  }
}

/**
 * The coin the agent kept in her vault, as her stop takes it home (`./human.ts` `planWithdrawHeld`): its
 * balance, decimals and transfer fee read from the chain; null — no account to take it from, a mint not read whole, or a
 * stock whose issuer paused it with coin in the account (it stays, and comes home once the issuer lets it move: the
 * stop itself must land). The same for an account its issuer froze with coin in it — a transfer out of a
 * frozen account fails, and would fail her whole stop with it: the policies and her budget come home, the stock waits.
 */
async function keptBalance(connection: Pick<Connection, "getMultipleAccountsInfo">, vault: PublicKey, held: Kept): Promise<HeldBalance | null> {
  const account = heldAccountOf(vault, held);
  const [info, mint] = await connection.getMultipleAccountsInfo([account, held.mint], "confirmed").catch(() => [null, null]);
  if (!info || !mint || !info.owner.equals(held.program) || !mint.owner.equals(held.program) || !isTokenProgram(held.program) || mint.data.length <= 44) return null;
  const balance = heldIn(info.data);
  const paused = pausedNow(mint);
  const transferFee = withholds(mint);
  if (paused === null || transferFee === null || (paused && balance > 0n)) return null;
  /* A token account's state stands after its delegate (byte 108): 2 — frozen. */
  if (info.data.length > 108 && info.data[108] === 2 && balance > 0n) return null;
  return { ...held, decimals: mint.data[44]!, balance, transferFee };
}

/**
 * Stop and take the rest back: one unsigned transaction, the person's alone — with as much tidying as fits in it.
 * The agent's sale goes with the buy in the same signature, found on chain (`keptSaleOf`) — a book not read
 * leaves no sale standing — and the coin the agent kept for her comes home in it (`keptBalance`). For such an agent the
 * answer is «nothing» only when nothing at all is left — no policy, no budget, no coin, nothing to tidy. A mandate with
 * no sale of the agent's own on chain or in the book gets the very transaction it got before.
 */
export async function reviewStop(
  input: Readonly<{ owner: string; settings: string; policy: string; incomePolicy?: string | null }>,
  network: MandateNetwork = "devnet",
  connection: Connection = mandateConnection(network),
  deps: Readonly<{
    tidy?: StopTidy;
    sale?: StopSale;
    agent?: PublicKey;
    /** Told once her stop's transaction is built for an agent with its own sale (`./exit.server.ts` `askedStop`): the agent holds its sales but her stop's. */
    asked?: (policy: PublicKey) => Promise<void>;
    /**
     * The book of every budget on the shared account; absent — nothing of a shared account comes home.
     */
    books?: BooksOf;
  }> = {},
): Promise<ReviewResult> {
  if (!(await onNetwork(connection, network))) return notNetwork(network);
  const owner = addressOf(input.owner);
  const settings = addressOf(input.settings);
  const policy = addressOf(input.policy);
  if (!owner || !settings || !policy) return { ok: false, code: "VALIDATION_ERROR", reason: "Not addresses." };
  const settingsInfo = await connection.getAccountInfo(settings);
  const state = settingsInfo && settingsInfo.owner.equals(SSA_PROGRAM_ID) ? readSettings(settingsInfo.data) : null;
  if (!state || !state.signers.some((signer) => signer.key.equals(owner))) {
    return { ok: false, code: "REFUSED", reason: "Not the person's smart account." };
  }
  const vault = ssaAddress.vault(settings, 0);
  const budgetAccount = tokenAccountOf(vault, NATIVE_MINT);
  const balance = await connection.getTokenAccountBalance(budgetAccount).then((r) => BigInt(r.value.amount), () => null);
  const policyInfo = await connection.getAccountInfo(policy);
  const policyLive = Boolean(policyInfo);
  /*
   * The sale's policy goes with the buy's in the same signature — from then on nothing is bought or sold; the
   * coin the agent kept comes home in it.
   */
  const word = deps.sale ? await deps.sale({ owner, settings, policy }).catch(() => null) : null;
  const found = await keptSaleOf(connection, { owner, settings, vault, budgetAccount, policy, buy: policyInfo && policyInfo.owner.equals(SSA_PROGRAM_ID) ? policyInfo : null, agent: deps.agent ?? null, word });
  /* The sale's place not read — no stop that would leave the agent's sale standing; she taps again. */
  if (found === "unread") return { ok: false, code: "UNAVAILABLE", reason: "The agent's sale is not readable." };
  const sale = found;
  const live = [...(policyLive ? [policy] : []), ...(sale ? [sale.policy] : [])];
  /* Only the parts that still stand: a removed policy is not removed twice, an empty vault is not closed. */
  const mandate: Mandate = {
    cluster: network,
    terms: { human: owner, agent: owner, budgetMint: NATIVE_MINT, perTrade: 0n, perDay: 0n, slippageBps: 100, expiresAt: 0n, venue: { kind: "jupiter" } },
    settings,
    vault,
    policy: live[0] ?? policy,
    policySeed: 0n,
    budgetAccount,
    ...(live[1] ? { salePolicy: live[1] } : {}),
  };
  const named = network === "devnet" ? addressOf(input.incomePolicy ?? undefined) : null;
  const read = deps.tidy ? await deps.tidy({ owner, settings, vault, policy }).catch(() => NO_TIDY) : NO_TIDY;
  /*
   * Every other budget of her smart account lives on the same vault — its policies that still stand, but those
   * this stop removes. An account one of them names stays as it is; the budget's account stays open, and only what the
   * other budgets do not count on comes home — less what this budget may still spend before her stop lands. A stop that
   * does not see them is not built; their books not read, the rules still go and the money stays (`keptLamports`). A
   * budget alone on its account reads no book: its stop is the one it always was.
   */
  let neighbours: Neighbours;
  try {
    neighbours = await vaultNeighbours(connection, settings, state, [policy, ...live, ...read.policies, ...(named ? [named] : [])]);
  } catch {
    return { ok: false, code: "UNAVAILABLE", reason: "The smart account's policies are not readable." };
  }
  const books = deps.books;
  const self = async () => (books ? selfShareOf(policyLive ? await books({ owner, settings, account: budgetAccount, policy }) : null, policyLive) : null);
  const budgetShare = balance === null ? null : await sharedAccountAtStop({ neighbours, owner, settings, account: budgetAccount, mint: NATIVE_MINT, balance, self }, books);
  /* Her own wrapped SOL is closed into her wallet only while no other budget's sale pays into it. */
  const unwrapFree = !names(neighbours, tokenAccountOf(owner, NATIVE_MINT));
  const unwrapped = Boolean(budgetShare?.shared && budgetShare.home > 0n && unwrapFree);
  const withdraw = !budgetShare ? [] : budgetShare.shared ? planWithdrawPart(mandate, budgetShare.home, { unwrap: unwrapFree }) : planWithdraw(mandate, budgetShare.home);
  const base = [...(live.length ? planStop(mandate) : []), ...withdraw];
  /* The coin the agent kept: the sale's own, or — its policy gone already — the coin the book names; never one another budget lives on. */
  const kept = sale?.held ?? word?.held ?? null;
  const keptFree = kept && !names(neighbours, heldAccountOf(vault, kept), kept.mint) ? kept : null;
  const home = keptFree ? await keptBalance(connection, vault, keptFree) : null;
  const withHome = home ? [...base, ...planWithdrawHeld(mandate, home)] : base;
  const core = home && fits(owner, withHome) ? withHome : base;
  /* The coin's account is the withdraw's to empty and close: the tidying leaves it alone — and every account another budget names. */
  const keptAccount = core !== base && home ? heldAccountOf(vault, home) : null;
  const tidy: Tidy = {
    ...read,
    empty: read.empty.filter((empty) => !(keptAccount && empty.account.equals(keptAccount)) && !names(neighbours, empty.account, ...(empty.mint ? [empty.mint] : []))),
    unwrap: read.unwrap && unwrapFree && !unwrapped ? read.unwrap : null,
  };
  /*
   * Nothing left of the mandate itself: for an agent that kept a coin, the tidying alone is still hers to sign (its coin's
   * account, her wSOL); a mandate without the agent's own sale answers as it always did.
   */
  const ownSale = Boolean(sale || word);
  /*
   * Her income — read before anything says «nothing»: its policy goes with her stop's first transaction (from then
   * on nothing is deposited), and the income vault comes home in a transaction of its own. A stop whose first part landed
   * already is asked again for the income alone. Only a record that names an income policy reads the income vault: every
   * other stop — every mainnet one — is as it was.
   */
  /* The vault not read: her policy still goes (verified by its own read); the vault comes home at her next stop. */
  const income = named
    ? await incomeStopParts(connection, { owner, settings }, named).catch(() => incomePolicyOnly(connection, { owner, settings }, named).catch(() => "unread" as const))
    : NO_INCOME_PARTS;
  if (income === "unread") return { ok: false, code: "UNAVAILABLE", reason: "The income vault is not readable." };
  const nothingElse = !core.length && (!ownSale || tidyIsEmpty(tidy));
  if (nothingElse && !income.remove.length && !income.home.length) return { ok: false, code: "NOTHING", reason: "Nothing left to stop." };
  /* The income policy rides in the stop's first transaction, before the tidying fills what is left of the packet. */
  const withRemove = [...core, ...income.remove];
  const [stopped] = nothingElse ? [[...income.remove] as TransactionInstruction[]] : withTidy({ human: owner, settings, vault }, [fits(owner, withRemove) ? withRemove : core], tidy).transactions;
  if (!nothingElse && !stopped?.length && !income.remove.length && !income.home.length) return { ok: false, code: "NOTHING", reason: "Nothing left to stop." };
  const removed = Boolean(stopped && income.remove.every((ix) => stopped.includes(ix)));
  const transactions = removed ? [stopped ?? [], income.home] : [stopped ?? [], income.remove, income.home];
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  /* The agent starts no sale of its own that could land before this stop and leave her vault short of the exact balance it takes home. */
  if (ownSale && deps.asked) await deps.asked(policy).catch(() => undefined);
  return {
    ok: true,
    record: { owner: owner.toBase58(), settings: settings.toBase58(), vault: vault.toBase58(), policy: policy.toBase58(), budget: budgetAccount.toBase58(), perTrade: "0", perDay: "0", expiresAt: "0" },
    transactions: transactions.filter((instructions) => instructions.length).map((instructions) => toBase64(unsignedTransaction(owner, instructions, blockhash))),
    fundLamports: (budgetShare?.home ?? 0n).toString(),
    /*
     * What stays in the shared account for her other budgets — and for this one's last trade — until the last
     * stop; how much of it is this budget's own; and whether what comes home stays wrapped in her own account (another
     * budget's sale pays into it), so nothing of it is SOL in her wallet to put anywhere at once.
     */
    ...(budgetShare?.shared
      ? {
          keptLamports: budgetShare.kept.toString(),
          ...(budgetShare.own !== null ? { keptOwnLamports: budgetShare.own.toString() } : {}),
          ...(budgetShare.home > 0n && !unwrapFree ? { homeWrapped: true as const } : {}),
        }
      : {}),
  };
}

/** Her stop's income — the policy's removal (with her stop's first transaction) and the income vault home (its own). */
export type IncomeStopParts = Readonly<{ remove: readonly TransactionInstruction[]; home: readonly TransactionInstruction[] }>;
const NO_INCOME_PARTS: IncomeStopParts = Object.freeze({ remove: [], home: [] });

/**
 * Her stop's income: the income policy `named` removed, and what the income vault holds back to her — within one
 * transaction: what does not fit (an account of a coin over the packet) stays for her next stop. Nothing without them.
 */
export async function incomeStopParts(
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getTokenAccountsByOwner">,
  at: Readonly<{ owner: PublicKey; settings: PublicKey }>,
  named: PublicKey | null,
): Promise<IncomeStopParts> {
  const found = await incomeAtStop(connection, at.settings, named);
  if (!found) return NO_INCOME_PARTS;
  const remove = found.policy ? [settingsSyncInstruction({ settings: at.settings, rentPayer: at.owner, signers: [at.owner], policyAccounts: [found.policy], actions: [{ kind: "policyRemove", policy: found.policy }] })] : [];
  if (!found.holdings) return { remove, home: [] };
  const mandate: Mandate = {
    cluster: "devnet",
    terms: { human: at.owner, agent: at.owner, budgetMint: NATIVE_MINT, perTrade: 0n, perDay: 0n, slippageBps: 100, expiresAt: 0n, venue: { kind: "jupiter" }, income: { vault: incomeVaultOf(at.settings), ownerHash: new Uint8Array(32), viewTag: at.owner.toBytes() } },
    settings: at.settings,
    vault: ssaAddress.vault(at.settings, 0),
    policy: PublicKey.default,
    policySeed: 0n,
    budgetAccount: PublicKey.default,
  };
  let coins = found.holdings.coins;
  let home = planIncomeWithdraw(mandate, { ...found.holdings, coins });
  while (coins.length && !fits(at.owner, home)) {
    coins = coins.slice(0, -1);
    home = planIncomeWithdraw(mandate, { ...found.holdings, coins });
  }
  return { remove, home: fits(at.owner, home) ? home : [] };
}

/** Her stop's income for the copy's stop — the same parts (its policy goes in the copy's own first transaction). */
export const incomeStopOf = incomeStopParts;

/** Only the income policy's removal, verified by its own read — when the income vault could not be read. */
async function incomePolicyOnly(connection: Pick<Connection, "getMultipleAccountsInfo">, at: Readonly<{ owner: PublicKey; settings: PublicKey }>, named: PublicKey): Promise<IncomeStopParts> {
  const [info] = await connection.getMultipleAccountsInfo([named], "confirmed");
  if (!isIncomePolicy(info, at.settings, named)) return NO_INCOME_PARTS;
  return { remove: [settingsSyncInstruction({ settings: at.settings, rentPayer: at.owner, signers: [at.owner], policyAccounts: [named], actions: [{ kind: "policyRemove", policy: named }] })], home: [] };
}

export type MandateStatus = Readonly<{ active: boolean; budgetLamports: string | null }>;

/** What the status route answers: the mandate's state, or — `not-addresses` (400), `not-found` (404, not this agent's mandate). */
export type MandateStatusRead = Readonly<{ ok: true; status: MandateStatus }> | Readonly<{ ok: false; code: "not-addresses" | "not-found" }>;

/**
 * What stands now — only of a real mandate of this agent: a policy on chain must be a Squads Smart Account
 * policy whose one signer is the agent, at the address its settings and seed derive, and the vault must be that account's.
 * A policy no longer on chain (a stop removed it) is known only from the agent's book, with the same vault. Anything else
 * — any other address, the System Program — is not found.
 */
export async function mandateStatus(
  input: Readonly<{ policy: string; vault: string }>,
  gate: Readonly<{ network: MandateNetwork; agent: PublicKey }>,
  connection: Pick<Connection, "getAccountInfo" | "getTokenAccountBalance"> = mandateConnection(gate.network),
  deps: Readonly<{ store?: GuardStore }> = {},
): Promise<MandateStatusRead> {
  const policy = addressOf(input.policy);
  const vault = addressOf(input.vault);
  if (!policy || !vault) return { ok: false, code: "not-addresses" };
  const [policyInfo, balance] = await Promise.all([
    connection.getAccountInfo(policy),
    connection.getTokenAccountBalance(tokenAccountOf(vault, NATIVE_MINT)).then((r) => r.value.amount, () => null),
  ]);
  if (policyInfo) {
    if (!policyInfo.owner.equals(SSA_PROGRAM_ID)) return { ok: false, code: "not-found" };
    let head;
    try {
      head = readPolicyHead(policyInfo.data);
    } catch {
      return { ok: false, code: "not-found" };
    }
    if (!ssaAddress.policy(head.settings, head.seed).equals(policy)) return { ok: false, code: "not-found" };
    if (head.signers.length !== 1 || !head.signers[0]!.key.equals(gate.agent)) return { ok: false, code: "not-found" };
    if (!ssaAddress.vault(head.settings, 0).equals(vault)) return { ok: false, code: "not-found" };
    return { ok: true, status: { active: true, budgetLamports: balance } };
  }
  const store = deps.store ?? getGuardRuntime().store;
  const book = store.collection<Readonly<{ record?: Readonly<{ vault?: string }> }>>("agentMandates");
  const rows = await Promise.all([book.get(`m:${gate.network}:${policy.toBase58()}`), book.get(`s:${gate.network}:${policy.toBase58()}`)]).catch(() => [undefined, undefined]);
  if (!rows.some((row) => row?.record?.vault === vault.toBase58())) return { ok: false, code: "not-found" };
  return { ok: true, status: { active: false, budgetLamports: balance } };
}

export type RelayResult = Readonly<{ ok: true; signatures: readonly string[] }> | Readonly<{ ok: false; code: string; reason: string; signatures: readonly string[] }>;

/**
 * Send the person's signed transactions in order, each confirmed before the next. Each is read first: the person pays
 * and is the only signer, her signature is real, and it calls nothing but the smart account, token and system programs —
 * Token-2022's among them, where a coin she sells is one of it.
 */
export async function relayMandate(input: Readonly<{ owner: string; items: readonly string[] }>, network: MandateNetwork = "devnet", connection: Connection = mandateConnection(network)): Promise<RelayResult> {
  if (!(await onNetwork(connection, network))) return { ...notNetwork(network), signatures: [] };
  const owner = addressOf(input.owner);
  if (!owner) return { ok: false, code: "VALIDATION_ERROR", reason: "Not a wallet address.", signatures: [] };
  const allowed = new Set([SSA_PROGRAM_ID.toBase58(), "11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"]);
  const txs: VersionedTransaction[] = [];
  for (const wire of input.items) {
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    } catch {
      return { ok: false, code: "MALFORMED", reason: "A transaction is unreadable.", signatures: [] };
    }
    const keys = tx.message.staticAccountKeys;
    if (!keys[0]?.equals(owner) || tx.message.header.numRequiredSignatures !== 1) {
      return { ok: false, code: "REFUSED", reason: "The person must pay and be the only signer.", signatures: [] };
    }
    if (!tx.signatures[0] || !ed25519Valid(tx.message.serialize(), tx.signatures[0], owner)) return { ok: false, code: "REFUSED", reason: "Not signed by the person.", signatures: [] };
    const programs = tx.message.compiledInstructions.map((ix) => keys[ix.programIdIndex]?.toBase58() ?? "");
    if (programs.some((program) => !allowed.has(program))) return { ok: false, code: "REFUSED", reason: "A program outside the mandate.", signatures: [] };
    txs.push(tx);
  }
  const signatures: string[] = [];
  for (const tx of txs) {
    try {
      const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
      signatures.push(signature);
      const confirmed = await connection.confirmTransaction(signature, "confirmed");
      if (confirmed.value.err) return { ok: false, code: "FAILED", reason: `A transaction failed on ${network}.`, signatures };
    } catch (error) {
      return { ok: false, code: "FAILED", reason: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 160) : "Not sent.", signatures };
    }
  }
  return { ok: true, signatures };
}
