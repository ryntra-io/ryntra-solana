/*
 * The delegate's three transactions and its status (`delegate.ts`), every outside read handed in: the server's
 * wiring is `delegate.server.ts`, the tests hand in their own. Two steps, as every move of the ticket: the build the
 * signer signs — the wallet for «enable» and «stop», the device key for the sweep — then the signed bytes, held to the
 * seal, sent once and waited for.
 */
import { ComputeBudgetProgram, PublicKey, Transaction, type Connection } from "@solana/web3.js";

import { networkFeeOf, redacted, signatureStates } from "../liquidity/studio/actions.ts";
import { BLOCKHASH_LIFE_BLOCKS, BLOCKHASH_SUBMIT_MARGIN_MS, signableWindowMs, type BlockhashLife } from "../solana/blockhash-life.ts";

import { PRIORITY_MICRO_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, tokenAmountOf } from "./collateral-actions.ts";
import { admitCollateral, checkSigned, collateralDigest, ownAta, PHOENIX_PROGRAM, PHOENIX_USD_MINT, TICKET_TTL_MS, traderAccountOf, USDC_MINT, web3Instruction, type Env, type KitInstruction } from "./collateral.ts";
import {
  CONDITIONAL_ACCOUNT_BYTES,
  DELEGATE_FLOAT_LAMPORTS,
  DELEGATE_TOPUP_MIN_LAMPORTS,
  DELEGATE_LOW_LAMPORTS,
  delegateCallsOnly,
  delegateTicketKeyConfigured,
  issueDelegateTicket,
  parseDelegateRequest,
  planDelegate,
  readDelegateTicket,
  stepInstruction,
  type DelegateFacts,
  type DelegateRequest,
  type DelegateStep,
} from "./delegate.ts";
import { admitDelegate, conditionalOrdersOf } from "./orders.ts";
import { sendSigned } from "./send.ts";

export type DelegateFailure = Readonly<{ ok: false; status: number; code: string; message: string }>;

/**
 * What the screen needs to know: whether trades in one tap are open to this wallet, whether this device's key is the
 * account's delegate now, the key's SOL and whether it runs low. No key, nothing signed.
 */
export type DelegateStatus = Readonly<{
  ok: true;
  open: boolean;
  /** Phoenix's account exists: there is something to name a delegate on. */
  account: boolean;
  /** The account's delegate is this device's key. */
  active: boolean;
  /** Another key than the wallet and this device's is the delegate (another app — phoenix.trade's one-click — or another device). */
  elsewhere: boolean;
  /** The account's swap lock stands on the chain: no delegate can swap its collateral; null — not read. */
  swapLocked: boolean | null;
  keyLamports: number | null;
  low: boolean;
  floatLamports: number;
  /** What an enable would take from the wallet now, about: the key's top-up, the TP/SL account's rent if it is not there, the fee. */
  enableLamports: number;
  /** And on top of it when the enable brings collateral: the rent of the wallet's Phoenix dollar account the deposit opens, 0 when it is there. */
  depositRentLamports: number;
}>;

export type DelegateBuild =
  | Readonly<{ ok: true; nothing: true }>
  | Readonly<{ ok: true; nothing: false; transaction: string; ticket: string; payer: string; steps: readonly DelegateStep["ix"][]; costLamports: number; depositMicro: string | null; signableMs: number; expiresAt: number }>
  | DelegateFailure;

export type DelegateSent = Readonly<{ ok: true; signature: string; state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }> | DelegateFailure;

export type DelegateDeps = Readonly<{
  env: Env;
  now: () => number;
  connections: readonly Connection[];
  /** The trader account's position authority as the chain holds it; null — no Phoenix account for this wallet. */
  readPositionAuthority: (owner: string, connection: Connection) => Promise<string | null>;
  /** The trader account's swap lock (`disablePositionAuthoritySwap`) as the chain holds it; null — not read. */
  readSwapLocked: (owner: string, connection: Connection) => Promise<boolean | null>;
  blockhashLife: (connection: Connection, lastValidBlockHeight: number) => Promise<BlockhashLife>;
  sleep: (ms: number) => Promise<void>;
  /** Phoenix's SDK: a deposit of the wallet's USDC into its own account (Ember, then Phoenix) — the collateral an enable brings. */
  buildDeposit?: (owner: string, amountMicro: bigint) => Promise<readonly KitInstruction[]>;
}>;

const READ_MS = 8_000;
const SEND_BUDGET_MS = 40_000;
const LAND_EVERY_MS = 1_500;
const UNIT_ROOM = 1.2;
const MAX_UNITS = 200_000;

const fail = (status: number, code: string, message: string): DelegateFailure => ({ ok: false, status, code, message });

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), Math.max(1, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The first endpoint that answers, in order. */
async function first<T>(connections: readonly Connection[], ask: (connection: Connection) => Promise<T>): Promise<Readonly<{ value: T; connection: Connection }> | null> {
  for (const connection of connections) {
    try {
      return { value: await within(ask(connection), READ_MS), connection };
    } catch {
      /* The next endpoint. */
    }
  }
  return null;
}

/** The chain's facts for one wallet and its device key, from one endpoint. */
async function factsOn(connection: Connection, owner: string, key: string | null, deps: DelegateDeps): Promise<DelegateFacts> {
  const [trader, authority, swapLocked, keyLamports, conditional] = await Promise.all([
    connection.getAccountInfo(new PublicKey(traderAccountOf(owner)), "confirmed"),
    deps.readPositionAuthority(owner, connection),
    deps.readSwapLocked(owner, connection),
    key ? connection.getBalance(new PublicKey(key), "confirmed") : Promise.resolve(0),
    connection.getAccountInfo(new PublicKey(conditionalOrdersOf(traderAccountOf(owner))), "confirmed"),
  ]);
  return { account: trader !== null && trader.owner.toBase58() === PHOENIX_PROGRAM, authority, swapLocked, keyLamports, conditionalAccount: conditional !== null };
}

/** Whether trades in one tap stand for this wallet and this device's key. Reading only. */
export async function readDelegate(body: unknown, deps: DelegateDeps): Promise<DelegateStatus | DelegateFailure> {
  const request = parseDelegateRequest(body);
  if (!request || request.action !== "status") return fail(400, "BAD_REQUEST", "A wallet and, if there is one, this device's key.");
  const open = admitDelegate(request.owner, deps.env).ok;
  const read = await first(deps.connections, async (connection) => {
    const [facts, dollars] = await Promise.all([factsOn(connection, request.owner, request.key, deps), connection.getAccountInfo(new PublicKey(ownAta(request.owner, PHOENIX_USD_MINT)), "confirmed")]);
    const rent = facts.conditionalAccount ? 0 : await connection.getMinimumBalanceForRentExemption(CONDITIONAL_ACCOUNT_BYTES);
    return { facts, rent, depositRent: dollars ? 0 : Number(TOKEN_ACCOUNT_RENT_LAMPORTS) };
  });
  if (!read) return fail(502, "UPSTREAM", "The network did not answer.");
  const { account, authority, keyLamports, swapLocked } = read.value.facts;
  const topUp = DELEGATE_FLOAT_LAMPORTS - (request.key ? keyLamports : 0);
  const active = authority !== null && request.key !== null && authority === request.key;
  return {
    ok: true,
    open,
    account,
    active,
    elsewhere: authority !== null && authority !== request.owner && !active,
    swapLocked,
    keyLamports: request.key ? keyLamports : null,
    low: active && keyLamports < DELEGATE_LOW_LAMPORTS,
    floatLamports: DELEGATE_FLOAT_LAMPORTS,
    enableLamports: (topUp >= DELEGATE_TOPUP_MIN_LAMPORTS ? topUp : 0) + read.value.rent + 15_000,
    depositRentLamports: read.value.depositRent,
  };
}

type RpcRequest = (method: string, args: unknown[]) => Promise<{ result?: { value?: Record<string, unknown> }; error?: { message?: string } }>;

/** A simulation of the unsigned bytes, with the lamports the named accounts hold after it (the TP/SL account's rent). */
async function simulate(connection: Connection, wire: string, watched: readonly string[] = []): Promise<Readonly<{ err: unknown; unitsConsumed: number | null; logs: readonly string[]; lamports: readonly (number | null)[] }>> {
  const request = (connection as unknown as { _rpcRequest: RpcRequest })._rpcRequest;
  const answer = await within(
    request.call(connection, "simulateTransaction", [wire, { encoding: "base64", sigVerify: false, commitment: "confirmed", ...(watched.length ? { accounts: { addresses: watched, encoding: "base64" } } : {}) }]),
    READ_MS,
  );
  if (answer.error || !answer.result?.value) throw new Error(`simulateTransaction: ${answer.error?.message ?? "no answer"}`);
  const value = answer.result.value;
  const accounts = (value.accounts as (Readonly<{ lamports?: number }> | null)[] | undefined) ?? [];
  return {
    err: value.err ?? null,
    unitsConsumed: typeof value.unitsConsumed === "number" ? value.unitsConsumed : null,
    logs: (value.logs as string[] | null | undefined) ?? [],
    lamports: watched.map((_, index) => (typeof accounts[index]?.lamports === "number" ? accounts[index]!.lamports! : null)),
  };
}

/**
 * The transaction the signer signs: «enable» and «stop» only where the orders' gate lets the wallet trade («enable»
 * also only where the delegate's own gate is open), built from the chain's facts, held to the plan, simulated and
 * sealed. Nothing to do on the chain — nothing to sign.
 */
export async function buildDelegate(body: unknown, deps: DelegateDeps): Promise<DelegateBuild> {
  const request: DelegateRequest | null = parseDelegateRequest(body);
  if (!request || request.action === "status") return fail(400, "BAD_REQUEST", "Not an action this route builds.");
  if (!delegateTicketKeyConfigured(deps.env)) return fail(503, "DELEGATE_UNAVAILABLE", "The server cannot seal a delegate's transaction now.");
  if (request.action === "enable" && !admitDelegate(request.owner, deps.env).ok) return fail(403, "DELEGATE_CLOSED", "Trades in one tap are not open for this wallet.");
  /* «Stop» and the sweep only take away: they stand always, whatever the gates say now — a closed gate never keeps a
     delegate named or SOL on a key. */
  /* Collateral the enable brings: the deposit's own stop holds for it, as for every deposit. */
  const deposit = request.depositMicro;
  if (deposit > 0n) {
    if (!admitCollateral(request.owner, deps.env, "deposit").ok) return fail(403, "ACTIONS_CLOSED", "Deposits are stopped for now. Withdrawals stay open.");
    if (!deps.buildDeposit) return fail(503, "UNAVAILABLE", "The collateral cannot be built here. Nothing was built.");
  }

  const facts = await first(deps.connections, (connection) => factsOn(connection, request.owner, request.key, deps));
  if (!facts) return fail(502, "UPSTREAM", "The network did not answer.");
  const plan = planDelegate(request, facts.value);
  if (!plan.ok) return fail(409, plan.code, plan.reason);
  if (plan.steps.length === 0 && deposit === 0n) return { ok: true, nothing: true };

  const connection = facts.connection;
  const instructions = plan.steps.map((step) => stepInstruction(step, request.owner, request.key));
  /* The wallet's Phoenix dollar account, opened on the wallet's rent by the deposit when it is not there yet. */
  let depositRent = 0;
  try {
    if (deposit > 0n) {
      const [usdc, phoenixUsd] = await within(connection.getMultipleAccountsInfo([new PublicKey(ownAta(request.owner, USDC_MINT)), new PublicKey(ownAta(request.owner, PHOENIX_USD_MINT))], "confirmed"), READ_MS);
      if (tokenAmountOf(usdc?.data) < deposit) return fail(422, "INSUFFICIENT_USDC", "The wallet holds less USDC than the collateral asked.");
      depositRent = phoenixUsd ? 0 : Number(TOKEN_ACCOUNT_RENT_LAMPORTS);
      instructions.push(...(await deps.buildDeposit!(request.owner, deposit)).map(web3Instruction));
    }
  } catch (error) {
    console.warn(`phoenix delegate: enable deposit — ${redacted(error)}`);
    return fail(502, "UPSTREAM", "Solana did not answer. Nothing was built.");
  }
  try {
    const latest = await within(connection.getLatestBlockhash("confirmed"), READ_MS);
    const wireOf = (units: number) =>
      new Transaction({ feePayer: new PublicKey(plan.payer), blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight })
        .add(...(request.action === "sweep" ? [] : [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS })]), ...instructions)
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64");
    /* The sweep carries no budget: its fee is the signature's alone, so the key ends at exactly zero. */
    const draft = await simulate(connection, wireOf(MAX_UNITS));
    const payerShort = draft.err === "AccountNotFound" || draft.err === "InsufficientFundsForFee" || (draft.err as { InsufficientFundsForRent?: { account_index?: number } } | null)?.InsufficientFundsForRent?.account_index === 0;
    if (payerShort || (draft.logs ?? []).some((line) => /insufficient lamports/i.test(line))) {
      return fail(422, request.action === "sweep" ? "NOTHING_TO_SWEEP" : "NEEDS_SOL", request.action === "sweep" ? "The key holds nothing to bring back." : "The wallet has too little SOL for this.");
    }
    if (draft.err) {
      console.warn(`phoenix delegate: ${request.action} simulation refused — ${JSON.stringify(draft.err).slice(0, 160)}`);
      return fail(422, "SIMULATION_FAILED", "The network would refuse this now.");
    }
    const units = Math.min(MAX_UNITS, Math.ceil((draft.unitsConsumed ?? 50_000) * UNIT_ROOM) + 5_000);
    const wire = wireOf(units);
    const view = Transaction.from(Buffer.from(wire, "base64"));
    const check = delegateCallsOnly(view, { owner: request.owner, key: request.key, payer: plan.payer, steps: plan.steps, depositMicro: deposit });
    if (!check.ok) {
      console.warn(`phoenix delegate: ${request.action} build refused — ${check.reason}`);
      return fail(500, "BUILD_REFUSED", check.reason);
    }
    const opens = plan.steps.some((step) => step.ix === "createConditional");
    const final = await simulate(connection, wire, opens ? [conditionalOrdersOf(traderAccountOf(request.owner))] : []);
    if (final.err) return fail(422, "SIMULATION_FAILED", "The network would refuse this now.");
    /* An account this opens and the simulation did not show is not one to ask the wallet to pay for. */
    const rent = opens ? final.lamports[0] : 0;
    if (rent === null || rent === undefined) return fail(502, "UPSTREAM", "The network did not show the TP/SL account this opens.");

    const life = await deps.blockhashLife(connection, latest.lastValidBlockHeight);
    if (life.state === "EXPIRED") return fail(503, "UPSTREAM", "Solana answered with a blockhash that has already expired.");
    const ttlMs = Math.min(life.state === "LIVE" ? life.msLeft : BLOCKHASH_LIFE_BLOCKS * life.msPerSlot, TICKET_TTL_MS);
    const signableMs = Math.min(signableWindowMs(life), Math.max(0, ttlMs - BLOCKHASH_SUBMIT_MARGIN_MS));
    const issuedAt = deps.now();
    const ticket = issueDelegateTicket({ owner: request.owner, key: request.key, action: request.action, payer: plan.payer, ...(deposit > 0n ? { depositMicro: deposit.toString() } : {}), messages: [collateralDigest(view)] }, deps.env, issuedAt, ttlMs);
    if (!ticket) return fail(503, "DELEGATE_UNAVAILABLE", "The server cannot seal a delegate's transaction now.");
    /* What the signer gives in SOL: the network fee, the key's SOL, the TP/SL account's rent and the dollar account's — every
       lamport leaving the payer. The collateral is the wallet's own still, in its own Phoenix account. */
    const moved = plan.steps.reduce((sum, step) => sum + (step.ix === "fund" ? step.lamports : 0), 0);
    const cost = Number(networkFeeOf(wire)) + moved + rent + depositRent;
    return { ok: true, nothing: false, transaction: wire, ticket, payer: plan.payer, steps: plan.steps.map((step) => step.ix), costLamports: Number(cost), depositMicro: deposit > 0n ? deposit.toString() : null, signableMs, expiresAt: issuedAt + signableMs };
  } catch (error) {
    console.warn(`phoenix delegate: ${request.action} — ${redacted(error)}`);
    return fail(502, "UPSTREAM", "Solana did not answer. Nothing was built.");
  }
}

/** The signed bytes, held to their seal, sent once and waited for; an answer lost on the way is the chain's to give. */
export async function sendDelegate(body: unknown, deps: DelegateDeps): Promise<DelegateSent> {
  const started = deps.now();
  const given = body && typeof body === "object" ? (body as { ticket?: unknown; signed?: unknown }) : {};
  const read = readDelegateTicket(given.ticket, deps.env, started);
  if (!read.ok) return fail(read.code === "TICKET_EXPIRED" ? 410 : 400, read.code, "The transaction is no longer valid; build it again.");
  const { ticket } = read;
  /* The gate as it stands now: an «enable» whose gate closed meanwhile sends nothing. */
  if (ticket.action === "enable" && !admitDelegate(ticket.owner, deps.env).ok) return fail(403, "DELEGATE_CLOSED", "Trades in one tap are not open for this wallet now.");
  if (ticket.depositMicro !== undefined && !admitCollateral(ticket.owner, deps.env, "deposit").ok) return fail(403, "ACTIONS_CLOSED", "Deposits are stopped for now. Withdrawals stay open.");
  const signed = checkSigned({ owner: ticket.payer, messages: ticket.messages }, Array.isArray(given.signed) ? given.signed : []);
  if (!signed.ok) return fail(422, signed.code, signed.code === "NOT_SIGNED" ? "A signature is missing or does not match." : "The signed bytes are not the ones built.");
  if (!deps.connections[0]) return fail(503, "UNAVAILABLE", "No Solana endpoint is configured.");
  const until = started + SEND_BUDGET_MS;
  /* A refusal for the rate took nothing: the same bytes again after a pause — never 40 s on a signature never sent. */
  const sent = await sendSigned(Buffer.from(signed.wire, "base64"), { connections: deps.connections, signature: signed.signature, deadline: until, callMs: READ_MS, sleep: deps.sleep, now: deps.now });
  if (sent.kind === "refused") return fail(422, sent.code, "The network refused it before it was sent. Nothing moved.");
  if (sent.kind === "busy") return fail(429, "RATE_LIMITED", "The network is busy. Nothing was sent; send again in a moment.");
  const connection = sent.connection;
  while (deps.now() + READ_MS < until) {
    const [state] = await signatureStates(connection, [signed.signature]).catch(() => [undefined]);
    if (state && state.state !== "UNKNOWN") return { ok: true, signature: signed.signature, state: state.state, reason: state.reason };
    await deps.sleep(LAND_EVERY_MS);
  }
  return { ok: true, signature: signed.signature, state: "UNKNOWN", reason: null };
}
