/**
 * The markets Ryntra creates on pm-AMM, from the creator's side: the bytes that create one, resolve one and collect
 * Ryntra's liquidity back — each for the creator wallet to sign, never signed here.
 *
 * The creator is a public address (`RYNTRA_PMAMM_CREATOR`, Ryntra's fee wallet by default): it is the market's
 * authority, so the program pays it the creator's half of every swap fee, and it is the only wallet that can name the
 * result. Its key stays in that wallet, never on a server. The server:
 *
 * - builds the bytes from a record of `catalog.ts` (question, end, rule, source — fixed in git before the market
 *   exists), checks them (`checkCreatorTransaction`) and simulates them on mainnet against the creator's real balances;
 * - takes back the bytes the creator wallet signed, reads them again with the same check, verifies the creator's
 *   signature over them, and only then relays them to the network — the same signed bytes until they land or their
 *   blockhash dies, never a new transaction.
 */

import { verifyAsync } from "@noble/ed25519";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { SOLANA_FEE_WALLET_2026_10 } from "../../attribution/registry.ts";
import { awaitLanding } from "../../solana/landing.ts";
import { failure, type PredictionFailure } from "../failure.ts";
import { base58 } from "./base58.ts";
import { budgetFor, collectBytes, createBytes, resolveBytes, unitsFromSimulation } from "./build.ts";
import { endSeconds, recordById, recordProblems, ruleMemo, ryntraRecordOf, type RyntraMarketRecord } from "./catalog.ts";
import { ladderRecord, type LadderSpec } from "./ladder.ts";
import { accountsExist, latestBlockhash, lamportsOf, pmAmmConnection, readMarket, readTokenBalances, simulate } from "./chain.server.ts";
import { checkCreatorTransaction, type CreatorIntent } from "./check.ts";
import { PER_APPROVAL } from "./morning.ts";
import type { RuleProposal } from "./phoenix-result.ts";
import { ruleProposals } from "./rule-proposal.server.ts";
import { walletCore } from "./signed.ts";
import { CREATION_RENT_LAMPORTS, DEFAULT_PM_AMM_CREATOR, MAX_INITIAL_PRICE_BPS, MAX_UNITS, MIN_INITIAL_PRICE_BPS, PM_AMM_CREATOR_ENV, UNITS_FALLBACK, USDC_MINT } from "./constants.ts";
import { simulationRefusal } from "./ticket.server.ts";
import { ata, decodeLpPosition, lpPositionAddress, marketAddress, marketKeys, marketPhase, pendingResiduals, winner, type MarketState } from "./market.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

/**
 * The creator wallet: the environment's, or Ryntra's fee wallet. A malformed value falls back rather than build for a
 * wrong key, and so does the retired fee wallet of 2026-10 — its key is lost, so nothing is paid into it.
 */
export function creatorAddress(): string {
  const value = process.env[PM_AMM_CREATOR_ENV]?.trim();
  if (!value) return DEFAULT_PM_AMM_CREATOR;
  try {
    const named = new PublicKey(value).toBase58();
    return named === SOLANA_FEE_WALLET_2026_10 ? DEFAULT_PM_AMM_CREATOR : named;
  } catch {
    return DEFAULT_PM_AMM_CREATOR;
  }
}

/** Ryntra's markets as the operator sees them: each record, and where its market stands on chain. */
export type CreatorMarketRow = Readonly<{
  marketId: string;
  address: string;
  question: string;
  endsAt: string;
  rule: string;
  source: string;
  openingBps: number;
  /** planned — not created yet; open — trading; awaiting — past its end, the result not named; resolved — named; foreign — the address holds a market another wallet created. */
  stage: "planned" | "open" | "awaiting" | "resolved" | "foreign";
  winner: "yes" | "no" | null;
  /** Collateral in the market's vault, raw. */
  vault: string | null;
  /** A market of the day's ladder. */
  ladder: boolean;
  /** A resolved market with something of the creator's left on it to collect. */
  collectable: boolean;
  /** For a market awaiting its result: what its rule's price source gives — Phoenix's bar or Pyth's archive; null when its rule is neither. */
  proposal: RuleProposal | null;
}>;

export type CreatorStatus = Readonly<{ creator: string; sol: number; usdc: string | null; markets: readonly CreatorMarketRow[] }>;

/**
 * Each row's proposal: the proposals were read for the awaiting rows only, in order; every other row has none. Pure.
 */
export function proposalsOfRows(awaiting: readonly boolean[], read: readonly (RuleProposal | null)[]): readonly (RuleProposal | null)[] {
  let next = 0;
  return awaiting.map((yes) => (yes ? (read[next++] ?? null) : null));
}

export async function creatorStatus(records: readonly RyntraMarketRecord[], nowSeconds = Math.floor(Date.now() / 1000), readProposals: typeof ruleProposals = ruleProposals): Promise<CreatorStatus> {
  const creator = creatorAddress();
  const addresses = records.map((r) => marketAddress(r.marketId));
  const states = await Promise.all(addresses.map((a) => readMarket(a).catch(() => null)));
  const vaults = await readTokenBalances(addresses.map((a) => marketKeys(a).vault));
  const [lamports, [usdc]] = await Promise.all([lamportsOf(creator), readTokenBalances([ata(USDC_MINT, creator)])]);
  const awaiting = records.map((_, i) => {
    const state = states[i];
    return Boolean(state && state.authority === creator && marketPhase(state, nowSeconds) === "closed");
  });
  /* Each awaiting market's rule is read from its own source within one deadline; what fails is named by hand. */
  const asked = records.filter((_, i) => awaiting[i]).map((r) => r.rule);
  const read = asked.length > 0 ? await readProposals(asked).catch(() => asked.map(() => null)) : [];
  const collectable = await collectableOf(states.map((state) => (state && state.authority === creator && state.resolved ? state : null)), creator).catch(() => states.map(() => false));
  const proposals = proposalsOfRows(awaiting, read);
  return {
    creator,
    sol: lamports / 1e9,
    usdc: usdc === null ? null : usdc.toString(),
    markets: records.map((record, i) => {
      const state = states[i];
      const phase = state ? marketPhase(state, nowSeconds) : null;
      const stage: CreatorMarketRow["stage"] = !state ? "planned" : state.authority !== creator ? "foreign" : phase === "resolved" ? "resolved" : phase === "closed" ? "awaiting" : "open";
      return {
        marketId: record.marketId.toString(),
        address: addresses[i],
        question: record.question,
        endsAt: record.endsAt,
        rule: record.rule,
        source: record.source,
        openingBps: record.openingBps,
        stage,
        winner: state ? winner(state) : null,
        vault: vaults[i] === null ? null : vaults[i]!.toString(),
        ladder: Boolean(record.ladder),
        collectable: collectable[i] ?? false,
        proposal: proposals[i] ?? null,
      };
    }),
  };
}

/** Whether the creator has anything left to collect on a resolved market: its LP residuals, or its own «Yes» and «No». */
function leftToCollect(market: MarketState, lpData: Uint8Array | null, yes: bigint | null, no: bigint | null): Readonly<{ any: boolean; residuals: boolean }> {
  const lp = lpData ? decodeLpPosition(lpData) : null;
  const pending = lp ? pendingResiduals(market, lp) : { yes: 0n, no: 0n };
  const residuals = pending.yes > 0n || pending.no > 0n;
  return { any: residuals || (yes ?? 0n) > 0n || (no ?? 0n) > 0n, residuals };
}

/** For each resolved market (null for any other), whether the creator has anything left on it — read in one go. */
async function collectableOf(markets: readonly (MarketState | null)[], creator: string): Promise<readonly boolean[]> {
  const resolved = markets.flatMap((m) => (m ? [m] : []));
  if (resolved.length === 0) return markets.map(() => false);
  const lpInfos = await pmAmmConnection().getMultipleAccountsInfo(resolved.map((m) => new PublicKey(lpPositionAddress(m.address, creator))), "confirmed");
  const balances = await readTokenBalances(resolved.flatMap((m) => { const keys = marketKeys(m.address); return [ata(keys.yesMint, creator), ata(keys.noMint, creator)]; }));
  const left = new Map(resolved.map((m, i) => [m.address, leftToCollect(m, lpInfos[i]?.data ?? null, balances[2 * i] ?? null, balances[2 * i + 1] ?? null).any]));
  return markets.map((m) => (m ? left.get(m.address) ?? false : false));
}

/** Bytes for the creator wallet, with what the simulation on mainnet said they do. */
export type CreatorTicket = Readonly<{
  action: "create" | "resolve" | "collect";
  creator: string;
  market: string;
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: number;
  units: number;
  /** SOL the creator is out of after the run (fees and rent), lamports; negative when it gets some back. */
  solCostLamports: number;
  /** Collateral that leaves (negative) or reaches (positive) the creator, raw. */
  collateralDelta: string;
  memo: string | null;
}>;

export type CreatorRequest =
  /** `ladder` — a market of the day's ladder: its record is derived from the spec, and its id must be that record's. */
  | Readonly<{ action: "create"; marketId: bigint; liquidity: bigint; openingBps?: number; ladder?: LadderSpec }>
  | Readonly<{ action: "resolve"; market: string; side: "yes" | "no" }>
  | Readonly<{ action: "collect"; market: string }>;

/** The intent a request stands for, read from the chain and the record — the same for the build and for the signed bytes. */
export async function creatorIntent(request: CreatorRequest, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Result<CreatorIntent>> {
  const creator = creatorAddress();
  if (request.action === "create") {
    const record = request.ladder ? ladderRecord(request.ladder) : recordById(request.marketId);
    if (!record) return failure(request.ladder ? "VALIDATION_ERROR" : "NOT_FOUND", request.ladder ? "This is not a market the ladder writes." : "No such market on Ryntra's record.");
    if (record.marketId !== request.marketId) return failure("VALIDATION_ERROR", "The market's id is not its rule's.");
    const problems = recordProblems(record);
    if (problems.length > 0) return failure("VALIDATION_ERROR", problems.join("; "));
    const endTs = endSeconds(record);
    if (endTs <= nowSeconds + 600) return failure("ORDER_REFUSED", "This market's end is too near to open it.");
    if (request.liquidity <= 0n) return failure("VALIDATION_ERROR", "Enter the liquidity.");
    const opening = request.openingBps ?? record.openingBps;
    if (!Number.isInteger(opening) || opening < MIN_INITIAL_PRICE_BPS || opening > MAX_INITIAL_PRICE_BPS) return failure("VALIDATION_ERROR", "The opening price is 1–99 %.");
    const existing = await readMarket(marketAddress(record.marketId));
    if (existing) return failure("ORDER_REFUSED", "This market already exists.");
    return { ok: true, value: { kind: "create", creator, marketId: record.marketId, endTs, name: record.question, initialPriceBps: opening, liquidity: request.liquidity, collateralMint: USDC_MINT, memo: ruleMemo(record) } };
  }
  const market = await readMarket(request.market);
  if (!market) return failure("NOT_FOUND", "No such market.");
  if (market.authority !== creator) return failure("FORBIDDEN", "Only the market's creator resolves or collects it.");
  if (request.action === "resolve") {
    if (market.resolved) return failure("ORDER_REFUSED", "The market already has its result.");
    if (nowSeconds < market.endTs) return failure("ORDER_REFUSED", "The market has not ended yet.");
    if (market.group) return failure("ORDER_REFUSED", "A leg of a group resolves with its group.");
    return { ok: true, value: { kind: "resolve", creator, market, side: request.side } };
  }
  if (!market.resolved) return failure("ORDER_REFUSED", "Collect after the result is named.");
  const keys = marketKeys(market.address);
  const [lpInfo, [yes, no]] = await Promise.all([
    pmAmmConnection().getAccountInfo(new PublicKey(lpPositionAddress(market.address, creator)), "confirmed"),
    readTokenBalances([ata(keys.yesMint, creator), ata(keys.noMint, creator)]),
  ]);
  const { any, residuals } = leftToCollect(market, lpInfo?.data ?? null, yes, no);
  if (!any) return failure("ORDER_REFUSED", "Nothing left to collect on this market.");
  return { ok: true, value: { kind: "collect", creator, market, residuals } };
}

function bytesFor(intent: CreatorIntent, exist: { collateral: boolean; yes: boolean; no: boolean }, blockhash: string, units: number): Uint8Array {
  const budget = budgetFor(units);
  if (intent.kind === "create") {
    return createBytes({ creator: intent.creator, marketId: intent.marketId, endTs: intent.endTs, name: intent.name, initialPriceBps: intent.initialPriceBps, liquidity: intent.liquidity, collateralMint: intent.collateralMint, memo: intent.memo, blockhash, budget });
  }
  if (intent.kind === "resolve") return resolveBytes(intent.creator, intent.market, intent.side, blockhash, budget);
  return collectBytes(intent.creator, intent.market, exist, blockhash, budget, intent.residuals);
}

/**
 * What a creator's ticket reads from the chain. Injectable so the bytes of a batch can be compared with the bytes of the
 * single action without a network; by default, mainnet.
 */
export type CreatorChain = Readonly<{
  intent: (request: CreatorRequest) => Promise<Result<CreatorIntent>>;
  latestBlockhash: typeof latestBlockhash;
  simulate: (bytes: Uint8Array, watch: readonly string[]) => ReturnType<typeof simulate>;
  lamportsOf: (address: string) => Promise<number>;
  readTokenBalances: (addresses: readonly string[]) => Promise<readonly (bigint | null)[]>;
  accountsExist: (addresses: readonly string[]) => Promise<readonly boolean[]>;
  /** What each rule's own price source proposes, in order (`rule-proposal.server.ts`). */
  proposals: (rules: readonly string[]) => Promise<readonly (RuleProposal | null)[]>;
}>;

/** How long a batch of results waits for its proof from the price sources before it refuses: within the route's minute. */
const PROOF_DEADLINE_MS = 15_000;

const MAINNET: CreatorChain = {
  intent: (request) => creatorIntent(request),
  latestBlockhash: () => latestBlockhash(),
  simulate: (bytes, watch) => simulate(bytes, watch),
  lamportsOf: (address) => lamportsOf(address),
  readTokenBalances: (addresses) => readTokenBalances(addresses),
  accountsExist: (addresses) => accountsExist(addresses),
  proposals: (rules) => ruleProposals(rules, { deadlineMs: PROOF_DEADLINE_MS }),
};

const SIDE_WORD = { yes: "Yes", no: "No" } as const;

/**
 * Why each result of a batch may not be named — null for one that may. A result named under one approval with others
 * must be the side its market's own rule gives, read again here from the rule's source — never taken from the request:
 * no record, no proposal or another side refuses it, naming its market. The single result by hand stays free.
 */
async function unprovenResults(intents: readonly CreatorIntent[], chain: CreatorChain): Promise<readonly (string | null)[]> {
  const records = intents.map((intent) => (intent.kind === "resolve" ? ryntraRecordOf(intent.market, intent.creator) : null));
  const rules = records.flatMap((record) => (record ? [record.rule] : []));
  const proposals = rules.length > 0 ? await chain.proposals(rules).catch(() => rules.map(() => null)) : [];
  let next = 0;
  return intents.map((intent, i) => {
    if (intent.kind !== "resolve") return null;
    const record = records[i];
    const question = `«${record?.question ?? intent.market.name}»`;
    const proposal = record ? (proposals[next++] ?? null) : null;
    if (!proposal?.side) return `${question}: its rule's price source proposes no result (${proposal?.reason ?? "no source"}) — name this one by hand.`;
    if (proposal.side !== intent.side) return `${question}: its rule's price gives ${SIDE_WORD[proposal.side]}, not ${SIDE_WORD[intent.side]} — name this one by hand.`;
    return null;
  });
}

/** One refusal for a batch: the first market refused, and how many more. */
const refusalOf = (refused: readonly string[]): string => (refused.length === 1 ? refused[0]! : `${refused[0]!} (+${refused.length - 1} more)`);

const fallbackUnits = (intent: CreatorIntent) => (intent.kind === "create" ? UNITS_FALLBACK.create : intent.kind === "resolve" ? UNITS_FALLBACK.resolve : UNITS_FALLBACK.collect);
const marketOf = (intent: CreatorIntent) => (intent.kind === "create" ? marketAddress(intent.marketId) : intent.market.address);

async function readIntent(request: CreatorRequest, chain: CreatorChain = MAINNET): Promise<Result<CreatorIntent>> {
  try {
    return await chain.intent(request);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
  }
}

/** The bytes of one intent on a given blockhash: built, measured, checked and simulated again on mainnet. */
async function ticketFor(intent: CreatorIntent, blockhash: string, lastValidBlockHeight: number, chain: CreatorChain = MAINNET): Promise<Result<CreatorTicket>> {
  try {
    const creator = intent.creator;
    const collateralMint = intent.kind === "create" ? intent.collateralMint : intent.market.collateralMint;
    let exist = { collateral: true, yes: true, no: true };
    if (intent.kind === "collect") {
      const keys = marketKeys(intent.market.address);
      const [collateral, yes, no] = await chain.accountsExist([ata(collateralMint, creator), ata(keys.yesMint, creator), ata(keys.noMint, creator)]);
      exist = { collateral: Boolean(collateral), yes: Boolean(yes), no: Boolean(no) };
    }
    const watch = [ata(collateralMint, creator), creator];
    const [collateralBefore] = await chain.readTokenBalances([watch[0]]);
    const solBefore = await chain.lamportsOf(creator);

    const draft = await chain.simulate(bytesFor(intent, exist, blockhash, MAX_UNITS), watch);
    if (!draft.ok) return simulationRefusal(draft.logs, draft.error);
    const units = unitsFromSimulation(draft.unitsConsumed, fallbackUnits(intent));
    const bytes = bytesFor(intent, exist, blockhash, units);
    const checked = checkCreatorTransaction(bytes, intent);
    if (!checked.ok) return failure("ORDER_REFUSED", `The transaction failed its own check (${checked.reason}).`);
    const final = await chain.simulate(bytes, watch);
    if (!final.ok) return simulationRefusal(final.logs, final.error);
    return {
      ok: true,
      value: {
        action: intent.kind,
        creator,
        market: marketOf(intent),
        transaction: Buffer.from(bytes).toString("base64"),
        blockhash,
        lastValidBlockHeight,
        units,
        solCostLamports: solBefore - (final.lamports[1] ?? 0),
        collateralDelta: ((final.balances[0] ?? 0n) - (collateralBefore ?? 0n)).toString(),
        memo: intent.kind === "create" ? intent.memo : null,
      },
    };
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
  }
}

export async function creatorTicket(request: CreatorRequest, chain: CreatorChain = MAINNET): Promise<Result<CreatorTicket>> {
  const read = await readIntent(request, chain);
  if (!read.ok) return read;
  try {
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    return await ticketFor(read.value, blockhash, lastValidBlockHeight, chain);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
  }
}

/** The most transactions one approval of the creator wallet carries (`morning.ts`). */
export const MAX_CREATIONS_AT_ONCE = PER_APPROVAL;
/** Transactions built and simulated at the same time: the endpoint's patience, not a limit on the creator. */
const BUILDS_AT_ONCE = 5;

/** SOL a creation leaves the creator out of before its fees, lamports: the market's accounts' rent. */
const RENT_PER_CREATION = CREATION_RENT_LAMPORTS;

export type CreatorTickets = Readonly<{ tickets: readonly CreatorTicket[]; liquidity: string; solCostLamports: number }>;

/** What is wrong with a batch's shape, if anything: one kind of action, each market once, within one approval. */
export function batchProblem(requests: readonly CreatorRequest[]): string | null {
  if (requests.length === 0) return "Choose the markets.";
  if (requests.length > MAX_CREATIONS_AT_ONCE) return `At most ${MAX_CREATIONS_AT_ONCE} transactions sign at once.`;
  const kind = requests[0]!.action;
  if (requests.some((r) => r.action !== kind)) return "Only one kind of action signs together.";
  const ids = new Set(requests.map((r) => (r.action === "create" ? `id:${r.marketId}` : `at:${r.market}`)));
  if (ids.size !== requests.length) return "The same market is asked twice.";
  return null;
}

/**
 * Several actions of one kind for one approval of the creator wallet — the day's ladder created, the results of the
 * ended markets named, or their liquidity collected. Every one is read against the chain and its record, all are built
 * on one blockhash (so they live and die together), and each is checked and simulated on mainnet on its own: the bytes
 * of each are the bytes its single action builds. For creations each simulation sees the creator's whole balance, so
 * the sum is checked first: the creator's USDC covers every deposit, and its SOL every rent. Nothing is built when any
 * one of them is refused.
 */
export async function creatorTickets(requests: readonly CreatorRequest[], chain: CreatorChain = MAINNET): Promise<Result<CreatorTickets>> {
  const problem = batchProblem(requests);
  if (problem) return failure("VALIDATION_ERROR", problem);

  const intents: CreatorIntent[] = [];
  for (let at = 0; at < requests.length; at += BUILDS_AT_ONCE) {
    const reads = await Promise.all(requests.slice(at, at + BUILDS_AT_ONCE).map((request) => readIntent(request, chain)));
    for (const read of reads) {
      if (!read.ok) return read;
      intents.push(read.value);
    }
  }
  if (requests[0]!.action === "resolve") {
    const refused = (await unprovenResults(intents, chain)).filter((why): why is string => why !== null);
    if (refused.length > 0) return failure("ORDER_REFUSED", refusalOf(refused));
  }
  const liquidity = intents.reduce((sum, i) => sum + (i.kind === "create" ? i.liquidity : 0n), 0n);
  try {
    if (requests[0]!.action === "create") {
      const creator = creatorAddress();
      const [lamports, [usdc]] = await Promise.all([chain.lamportsOf(creator), chain.readTokenBalances([ata(USDC_MINT, creator)])]);
      if ((usdc ?? 0n) < liquidity) return failure("ORDER_REFUSED", `The creator wallet holds ${((Number(usdc ?? 0n)) / 1e6).toFixed(2)} USDC; these markets take ${(Number(liquidity) / 1e6).toFixed(2)}.`);
      const rent = intents.length * RENT_PER_CREATION;
      if (lamports < rent) return failure("ORDER_REFUSED", `The creator wallet holds ${(lamports / 1e9).toFixed(4)} SOL; these markets' accounts take ${(rent / 1e9).toFixed(4)} and fees.`);
    }

    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const tickets: CreatorTicket[] = [];
    for (let at = 0; at < intents.length; at += BUILDS_AT_ONCE) {
      const built = await Promise.all(intents.slice(at, at + BUILDS_AT_ONCE).map((intent) => ticketFor(intent, blockhash, lastValidBlockHeight, chain)));
      for (const one of built) {
        if (!one.ok) return one;
        tickets.push(one.value);
      }
    }
    return { ok: true, value: { tickets, liquidity: liquidity.toString(), solCostLamports: tickets.reduce((sum, t) => sum + t.solCostLamports, 0) } };
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
  }
}

/* ------------------------------------------------------------------ the creator's signed bytes */

export type RelayAnswer = Readonly<{ signature: string; landed: boolean; error: string | null }>;

/**
 * Takes the bytes the creator's wallet signed and relays them — after the same check the unsigned bytes passed, and a
 * verified signature of the creator over exactly these bytes. A wallet that changed anything outside the compute
 * budget's ceilings is refused. `onBeforeSend` is called with the signature before the one send, so an unclear
 * outcome is read by that signature, never sent again as something new.
 */
export async function relaySigned(request: CreatorRequest, signedBase64: string, onBeforeSend: (signature: string) => Promise<void>, chain: CreatorChain = MAINNET): Promise<Result<RelayAnswer>> {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Uint8Array.from(Buffer.from(signedBase64, "base64")));
  } catch {
    return failure("VALIDATION_ERROR", "The signed transaction does not read.");
  }
  let intent: CreatorIntent;
  try {
    const read = await chain.intent(request);
    if (!read.ok) return read;
    intent = read.value;
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
  }
  /* The check reads the message; the signatures ride beside it. The wallet's own Lighthouse assertions (Phantom adds
     them) are set aside first — they can only make the transaction fail — and the rest must be the action built. */
  const core = walletCore(tx.message);
  if (!core.ok) return failure("ORDER_REFUSED", `The wallet changed the transaction: ${core.detail}`);
  const checked = checkCreatorTransaction(core.core, intent);
  if (!checked.ok) return failure("ORDER_REFUSED", `The signed transaction is not the one built (${checked.reason}).`);
  const signature = tx.signatures[0];
  if (!signature || signature.every((b) => b === 0)) return failure("SIGNATURE_INVALID", "The transaction carries no signature.");
  const valid = await verifyAsync(signature, tx.message.serialize(), new PublicKey(intent.creator).toBytes()).catch(() => false);
  if (!valid) return failure("SIGNATURE_INVALID", "The signature is not the creator's over these bytes.");
  const id = base58(signature);
  /* Exactly the transaction whose signature was verified — nothing the wallet's reply carried past it. */
  const raw = tx.serialize();
  await onBeforeSend(id);
  const connection = pmAmmConnection();
  try {
    await connection.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0, preflightCommitment: "confirmed" });
  } catch (error) {
    const logs = (error as { logs?: unknown }).logs;
    if (Array.isArray(logs)) return simulationRefusal(logs.map(String), error instanceof Error ? error.message : null);
    return { ok: true, value: { signature: id, landed: false, error: "The network did not answer the send; read the signature before anything else." } };
  }
  const { last } = await awaitLanding(
    {
      observe: async () => {
        const { value } = await connection.getSignatureStatuses([id]);
        const status = value[0];
        const seen = Boolean(status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized"));
        return { seen, settlement: status?.err ? JSON.stringify(status.err) : null };
      },
      resend: () => connection.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0 }).catch(() => null),
    },
    { deadlineMs: 25_000 },
  );
  return { ok: true, value: { signature: id, landed: last.seen && last.settlement === null, error: last.seen ? last.settlement : null } };
}

/**
 * The creator's signed batch, relayed together: each one is checked, verified and sent on its own (`relaySigned`),
 * at the same time, so one that the network refuses never holds the others back. The answers come in the order asked.
 * A batch of results is proven again first, as at the build: a result whose side its rule's source does not give is
 * refused there and never sent, naming its market; the others go.
 */
export async function relaySignedMany(
  requests: readonly CreatorRequest[],
  signed: readonly string[],
  onBeforeSend: (signature: string, index: number) => Promise<void>,
  chain: CreatorChain = MAINNET,
): Promise<Result<readonly (RelayAnswer | PredictionFailure)[]>> {
  if (requests.length === 0 || requests.length !== signed.length) return failure("VALIDATION_ERROR", "Every transaction needs its signed bytes.");
  const problem = batchProblem(requests);
  if (problem) return failure("VALIDATION_ERROR", problem);
  const held: (PredictionFailure | null)[] = requests.map(() => null);
  if (requests[0]!.action === "resolve") {
    const reads = await Promise.all(requests.map((request) => readIntent(request, chain)));
    const read = reads.flatMap((r) => (r.ok ? [r.value] : []));
    const why = await unprovenResults(read, chain);
    let next = 0;
    reads.forEach((r, i) => {
      if (!r.ok) held[i] = r;
      else {
        const refused = why[next++];
        if (refused) held[i] = failure("ORDER_REFUSED", refused);
      }
    });
  }
  const answers = await Promise.all(
    requests.map((request, i) => held[i] ?? relaySigned(request, signed[i]!, (signature) => onBeforeSend(signature, i), chain).catch(() => failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now."))),
  );
  return { ok: true, value: answers.map((a) => (a.ok ? a.value : a)) };
}
