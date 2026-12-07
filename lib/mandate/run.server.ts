/**
 * One trade of the agent, end to end: assemble it under the mandate, read the accounts its rules look into,
 * have the agent's signer judge and sign it, send it through our own RPC and read back what the chain said.
 *
 * The agent never sends a trade its own signer refused, and never retries one on its own: a trade that landed and failed
 * is the chain's answer (its refusal named from the logs), and a trade whose fate is unknown is read again, not re-sent.
 */

import { PublicKey, SendTransactionError, type AddressLookupTableAccount, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { agentTradeInstructions } from "./agent.ts";
import { MAX_TRANSACTION_BYTES, unsignedTransaction, wireSize, type Mandate } from "./human.ts";
import type { FeeSides } from "./fee.ts";
import type { AccountFacts } from "./judge.ts";
import { heldIn, tradeTerms } from "./result.ts";
import { AgentSignerRefused, type AgentSigner } from "./signer.server.ts";
import { readPolicyExecute, refusalOf, SSA_PROGRAM_ID, type ProgramInteractionPolicy } from "./ssa.ts";
import { mandatePolicy } from "./terms.ts";
import { afterTransferFee, type Coin } from "./token-2022.ts";
import { incomeAccountOf, incomeExecuteInstruction, ownerHashOf, readUserRecord, solIncomeAmount, userRecordOf, type IncomeMove } from "./income.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "./ssa.ts";

/** The policy a mandate's terms wrote — what the agent's signer judges by. */
export const policyOf = (mandate: Mandate): ProgramInteractionPolicy => mandatePolicy(mandate.terms, { vault: mandate.vault, budgetAccount: mandate.budgetAccount });

/** What the agent reads before it judges: the program owner and data of every account a data rule looks into. */
export async function readFacts(connection: Pick<Connection, "getMultipleAccountsInfo">, accounts: readonly PublicKey[]): Promise<AccountFacts> {
  const unique = [...new Map(accounts.map((key) => [key.toBase58(), key])).values()];
  const facts = new Map<string, { owner: PublicKey; data: Uint8Array }>();
  if (!unique.length) return facts;
  const infos = await connection.getMultipleAccountsInfo(unique, "confirmed");
  infos.forEach((info, index) => {
    if (info) facts.set(unique[index]!.toBase58(), { owner: info.owner, data: Uint8Array.from(info.data) });
  });
  return facts;
}

/** Every account of the trade's inner instructions whose data a rule could read. */
export function tradeAccounts(instructions: readonly TransactionInstruction[]): readonly PublicKey[] {
  const execution = instructions.find((instruction) => instruction.programId.equals(SSA_PROGRAM_ID));
  if (!execution) return [];
  const view = readPolicyExecute({ programId: execution.programId, keys: execution.keys.map((key) => key.pubkey), data: execution.data });
  return view.instructions.flatMap((inner) => inner.accounts);
}

/**
 * The income execution of one trade: what lands in the income vault's account `receiver` — at least `atLeast`,
 * what it held plus the trade's minimum — deposited into her private balance under the income policy. A coin goes in as
 * it is; SOL comes as wrapped SOL and goes in with what the income vault holds over its reserve. Her registry record is
 * read here and added to the facts the signer judges by: a private address that changed since she signed is no deposit.
 * Null — nothing to deposit in this transaction: the trade lands elsewhere (a coin the agent keeps, a copy's buy — in the
 * budget's vault), or what it brings does not yet cover the vault's reserve (it waits there for the next deposit).
 */
async function incomeOf(
  connection: Pick<Connection, "getMultipleAccountsInfo">,
  mandate: Mandate,
  facts: Map<string, { owner: PublicKey; data: Uint8Array }>,
  landing: Readonly<{ receiver: PublicKey; atLeast: bigint; lands: Readonly<{ mint: PublicKey; program: PublicKey }> | null }>,
): Promise<Readonly<{ instruction: TransactionInstruction; vaultLamports: bigint }> | Readonly<{ refusal: string }> | null> {
  const income = mandate.terms.income;
  if (!income) return null;
  /* The coin that lands: read off its account when it is open, else what the trade buys or sells for (its account opens in the setup). */
  const opened = facts.get(landing.receiver.toBase58());
  const coin = opened && opened.data.length >= 64 ? { mint: new PublicKey(opened.data.subarray(0, 32)), program: opened.owner } : landing.lands;
  /* Only money that lands in the income vault's own account of its coin is hers to deposit. */
  if (!coin || !landing.receiver.equals(incomeAccountOf(income.vault, coin.mint, coin.program))) return null;
  if (!mandate.incomePolicy) return { refusal: "the income policy is not known" };
  const human = mandate.terms.human;
  const record = userRecordOf(human);
  const [vaultInfo, recordInfo] = await connection.getMultipleAccountsInfo([income.vault, record], "confirmed");
  const read = readUserRecord(recordInfo ? Uint8Array.from(recordInfo.data) : undefined, human);
  if (!read || !ownerHashOf(human, read.nullifier).every((byte, index) => byte === income.ownerHash[index])) return { refusal: "her private address is not the one her income policy names" };
  facts.set(record.toBase58(), { owner: recordInfo!.owner, data: Uint8Array.from(recordInfo!.data) });
  const vaultLamports = BigInt(vaultInfo?.lamports ?? 0);
  let move: IncomeMove;
  if (coin.mint.equals(NATIVE_MINT)) {
    const amount = solIncomeAmount({ atLeast: landing.atLeast, vaultLamports });
    if (amount === null) return null;
    move = { kind: "sol", amount };
  } else {
    move = { kind: "coin", mint: coin.mint, program: coin.program, source: landing.receiver, amount: landing.atLeast };
  }
  return { instruction: incomeExecuteInstruction({ policy: mandate.incomePolicy, agent: mandate.terms.agent, income, move }), vaultLamports };
}

export type TradeOutcome =
  | Readonly<{ status: "refused-by-agent"; reason: string }>
  | Readonly<{ status: "refused-in-simulation"; reason: string }>
  /* `deposit` — the income deposit that followed a trade too large to carry it: its signature and whether it landed. */
  | Readonly<{ status: "landed"; signature: string; ok: true; size: number; computeUnits: number | null; fee: number | null; deposit?: IncomeLanded | undefined }>
  | Readonly<{ status: "landed"; signature: string; ok: false; size: number; refusal: Readonly<{ code: string; reason: string }> | null; computeUnits: number | null; fee: number | null }>
  /* Signed and handed to the network, its fate not read: it may have landed. `validUntilHeight` — where its blockhash ends. */
  | Readonly<{ status: "unknown"; signature: string; size: number; validUntilHeight: number }>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long one trade waits for the chain, in reads 1.5 s apart: the rest is the next pass's (`./tick.server.ts` `settled`). */
export const TRADE_READ_TRIES = 8;

type Landed = Readonly<{ ok: boolean; logs: readonly string[]; computeUnits: number | null; fee: number | null }>;

/**
 * What the chain says of a transaction: it landed; the RPC answered that it has none; or the RPC did not answer. The last
 * two are never the same thing: a read that failed says nothing about the money.
 */
export type Fate = (Landed & Readonly<{ state: "landed" }>) | Readonly<{ state: "absent" }> | Readonly<{ state: "unread" }>;

export async function fateOf(connection: Pick<Connection, "getTransaction">, signature: string): Promise<Fate> {
  try {
    const read = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!read) return { state: "absent" };
    if (!read.meta) return { state: "unread" };
    return { state: "landed", ok: read.meta.err === null, logs: read.meta.logMessages ?? [], computeUnits: read.meta.computeUnitsConsumed ?? null, fee: read.meta.fee };
  } catch {
    return { state: "unread" };
  }
}

/** Read a sent transaction back until the chain answers, or give up and call it unknown. */
export async function readBack(connection: Pick<Connection, "getTransaction">, signature: string, tries = 20): Promise<Landed | null> {
  for (let i = 0; i < tries; i += 1) {
    const fate = await fateOf(connection, signature);
    if (fate.state === "landed") return fate;
    if (i + 1 < tries) await sleep(1_500);
  }
  return null;
}

/** The node answered and refused: its simulation or its own check, with nothing passed on. Anything else — a cut connection, a timeout, a 429 — says nothing of whether it took the transaction. */
const refusedByNode = (error: unknown) => error instanceof SendTransactionError || Array.isArray((error as { logs?: unknown } | null)?.logs);

/**
 * One trade. `skipPreflight` sends without the RPC's simulation — the devnet pass uses it so that a refused trade lands
 * with its signature, as proof; a trade in service is simulated first.
 */
export async function agentTrade(
  input: Readonly<{
    connection: Connection;
    mandate: Mandate;
    signer: AgentSigner;
    venueInstruction: TransactionInstruction;
    /** What the venue's quote promised the person, base units of the coin bought. */
    promisedOut: bigint;
    /** The catalogue's facts of the pair's sides: the signer reads Ryntra's rate from them itself (`./fee.ts`). */
    feeSides: FeeSides;
    /** The fee as its own instruction, where the venue does not carry it (devnet). */
    fee?: TransactionInstruction | undefined;
    setup?: readonly TransactionInstruction[];
    lookupTables?: readonly AddressLookupTableAccount[];
    /** The coin bought, as the venue read it, and the chain's epoch when it withholds a transfer fee. */
    coin?: Coin | undefined;
    epoch?: bigint | undefined;
    skipPreflight?: boolean;
    /** A sale of the coin the agent keeps, under the mandate's sale policy; absent — a buy. */
    side?: "buy" | "sell";
    /** A copy's sale, under the sales' policy of its coin's group; absent — the mandate's own. */
    salePolicy?: PublicKey | undefined;
    /** Called once it is signed, before it is handed to the network: what must survive the process dying from here on. If it throws, nothing is sent. */
    beforeSend?: (sent: Readonly<{ signature: string; validUntilHeight: number }>) => Promise<void>;
  }>,
): Promise<TradeOutcome> {
  const { connection, mandate, venueInstruction } = input;
  /* A mandate that ended or was revoked: the chain would refuse, and the agent does not pay the fee to hear it. */
  if (BigInt(Math.floor(Date.now() / 1000)) >= mandate.terms.expiresAt) return { status: "refused-by-agent", reason: "the mandate has ended" };
  const policy = input.side === "sell" ? (input.salePolicy ?? mandate.salePolicy ?? mandate.openSalePolicy) : mandate.policy;
  if (!policy || !(await connection.getAccountInfo(policy, "confirmed"))) return { status: "refused-by-agent", reason: "the mandate was revoked" };
  const accounts = venueInstruction.keys.map((key) => key.pubkey);
  /* An open sale (an agent that finds its coins) also keeps the budget whole: its account is read with the rest. */
  const openSale = input.side === "sell" && Boolean(mandate.openSalePolicy?.equals(policy));
  if (openSale && !accounts.some((account) => account.equals(mandate.budgetAccount))) accounts.push(mandate.budgetAccount);
  /* One read: the rule on what reaches the person starts from the same balance the signer sees. */
  const facts = new Map(await readFacts(connection, accounts));
  const terms = tradeTerms({ programId: venueInstruction.programId, accounts, data: venueInstruction.data });
  const holding = terms ? heldIn(facts.get(terms.receiver.toBase58())?.data) : 0n;
  const withheld = input.coin?.transferFee && input.epoch !== undefined ? { coin: input.coin, epoch: input.epoch } : undefined;
  /* What the trade brings her goes into her private balance in the same transaction — or the trade waits. */
  let income: Awaited<ReturnType<typeof incomeOf>> = null;
  if (mandate.terms.income && terms) {
    /* What lands: a sale's money is the budget's token; a buy's, the coin the venue read (when its account is not open yet). */
    const lands = input.side === "sell" ? { mint: mandate.terms.budgetMint, program: TOKEN_PROGRAM_ID } : input.coin ? { mint: input.coin.mint, program: input.coin.program } : null;
    income = await incomeOf(connection, mandate, facts, { receiver: terms.receiver, atLeast: holding + (withheld ? afterTransferFee(terms.minOut, withheld.coin, withheld.epoch) : terms.minOut), lands });
    if (income && "refusal" in income) return { status: "refused-by-agent", reason: income.refusal };
  }
  const build = (withIncome: boolean) =>
    agentTradeInstructions({
      mandate,
      venueInstruction,
      holding,
      fee: input.fee,
      setup: input.setup ?? [],
      transferFee: withheld,
      ...(input.side ? { side: input.side } : {}),
      ...(input.salePolicy ? { salePolicy: input.salePolicy } : {}),
      ...(openSale ? { budgetHolding: heldIn(facts.get(mandate.budgetAccount.toBase58())?.data) } : {}),
      ...(withIncome && income ? { income: income.instruction } : {}),
    });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  /* A route too large for a packet: web3.js refuses to serialize it, and the agent says so instead of failing unnamed. */
  const packed = (instructions: readonly TransactionInstruction[]) => {
    try {
      const built = unsignedTransaction(mandate.terms.agent, instructions, blockhash, input.lookupTables ?? []);
      return { tx: built, size: wireSize(built) };
    } catch {
      return null;
    }
  };
  let whole = packed(build(true));
  /*
   * A trade that does not fit the packet with its deposit goes alone — its money waits in her income vault — and
   * the deposit follows at once, in a transaction of its own (`agentIncome`).
   */
  let follows = false;
  if (income && (!whole || whole.size > MAX_TRANSACTION_BYTES)) {
    whole = packed(build(false));
    follows = true;
  }
  if (!whole) return { status: "refused-by-agent", reason: `the trade is over the ${MAX_TRANSACTION_BYTES}-byte limit` };
  const { tx, size } = whole;
  if (size > MAX_TRANSACTION_BYTES) return { status: "refused-by-agent", reason: `the trade is ${size} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit` };
  let signature: Uint8Array;
  try {
    signature = await input.signer.signMessage(tx.message.serialize(), {
      lookupTables: input.lookupTables ?? [],
      facts,
      promisedOut: input.promisedOut,
      feeSides: input.feeSides,
      ...(input.epoch === undefined ? {} : { epoch: input.epoch }),
      ...(income && !follows ? { incomeVaultLamports: income.vaultLamports } : {}),
    });
  } catch (error) {
    if (error instanceof AgentSignerRefused) return { status: "refused-by-agent", reason: error.reason };
    throw error;
  }
  tx.addSignature(mandate.terms.agent, signature);
  const id = getBase58Decoder().decode(signature);
  await input.beforeSend?.({ signature: id, validUntilHeight: lastValidBlockHeight });
  try {
    await connection.sendRawTransaction(tx.serialize(), { skipPreflight: input.skipPreflight ?? false, maxRetries: 5 });
  } catch (error) {
    if (!refusedByNode(error)) return { status: "unknown", signature: id, size, validUntilHeight: lastValidBlockHeight };
    /* The RPC's simulation refused it: nothing landed, no fee was paid. */
    const logs = (error as { logs?: unknown }).logs;
    const refusal = Array.isArray(logs) ? refusalOf(logs.map(String)) : null;
    return { status: "refused-in-simulation", reason: refusal?.reason ?? (error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : "refused") };
  }
  const read = await readBack(connection, id, TRADE_READ_TRIES);
  if (!read) return { status: "unknown", signature: id, size, validUntilHeight: lastValidBlockHeight };
  if (read.ok) {
    /* What waits in the income vault goes in now; a deposit that did not land waits for the next one, or her stop. */
    const deposit = follows && terms ? await agentIncome({ connection, mandate, signer: input.signer, receiver: terms.receiver, ...(input.skipPreflight === undefined ? {} : { skipPreflight: input.skipPreflight }) }).catch((error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message.slice(0, 200) : "not sent" })) : undefined;
    return { status: "landed", signature: id, ok: true, size, computeUnits: read.computeUnits, fee: read.fee, ...(deposit ? { deposit } : {}) };
  }
  return { status: "landed", signature: id, ok: false, size, refusal: refusalOf(read.logs), computeUnits: read.computeUnits, fee: read.fee };
}

/** A deposit of the income vault: its signature and whether the chain took it — or why it was not sent. */
export type IncomeLanded = Readonly<{ ok: boolean; signature?: string; reason?: string | null }>;

/**
 * What waits in the income vault's account `receiver` into her private balance, in a transaction of its own:
 * a coin all of it; SOL the wrapped account all of it, with the vault's own over its reserve. The agent pays and alone
 * signs; its signer judges it as a deposit (`./signer.server.ts` `incomeOnlyRefusal`). Never re-sent on its own.
 */
export async function agentIncome(input: Readonly<{ connection: Connection; mandate: Mandate; signer: AgentSigner; receiver: PublicKey; skipPreflight?: boolean }>): Promise<IncomeLanded> {
  const { connection, mandate } = input;
  const income = mandate.terms.income;
  if (!income || !mandate.incomePolicy) return { ok: false, reason: "the mandate's income does not go private" };
  const record = userRecordOf(mandate.terms.human);
  const facts = new Map(await readFacts(connection, [input.receiver, record]));
  const held = facts.get(input.receiver.toBase58());
  if (!held || held.data.length < 72) return { ok: false, reason: "nothing waits in the income vault" };
  const mint = new PublicKey(held.data.subarray(0, 32));
  const waiting = heldIn(held.data);
  const vaultLamports = BigInt((await connection.getAccountInfo(income.vault, "confirmed"))?.lamports ?? 0);
  let move: IncomeMove;
  if (mint.equals(NATIVE_MINT)) {
    const amount = solIncomeAmount({ atLeast: waiting, vaultLamports });
    if (amount === null) return { ok: false, reason: "nothing waits in the income vault" };
    move = { kind: "sol", amount };
  } else {
    if (waiting <= 0n) return { ok: false, reason: "nothing waits in the income vault" };
    move = { kind: "coin", mint, program: held.owner, source: input.receiver, amount: waiting };
  }
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = unsignedTransaction(mandate.terms.agent, [incomeExecuteInstruction({ policy: mandate.incomePolicy, agent: mandate.terms.agent, income, move })], blockhash);
  let signature: Uint8Array;
  try {
    signature = await input.signer.signIncome(tx.message.serialize(), { facts, incomeVaultLamports: vaultLamports });
  } catch (error) {
    if (error instanceof AgentSignerRefused) return { ok: false, reason: error.reason };
    throw error;
  }
  tx.addSignature(mandate.terms.agent, signature);
  const id = getBase58Decoder().decode(signature);
  try {
    await connection.sendRawTransaction(tx.serialize(), { skipPreflight: input.skipPreflight ?? false, maxRetries: 5 });
  } catch (error) {
    if (!refusedByNode(error)) return { ok: false, signature: id, reason: "sent, not read" };
    return { ok: false, reason: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : "refused" };
  }
  const read = await readBack(connection, id, TRADE_READ_TRIES);
  return { ok: Boolean(read?.ok), signature: id, reason: read ? (read.ok ? null : (refusalOf(read.logs)?.reason ?? "refused")) : "sent, not read" };
}
