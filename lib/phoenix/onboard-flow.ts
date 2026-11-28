/*
 * The opening of a person's Phoenix account from the ticket's first tap (`onboard.ts`), every outside read handed in:
 * the server's wiring is `onboard.server.ts`, the tests hand in their own. Two steps, as every move of the ticket: the
 * build the wallet signs, then the wallet's bytes sent on — here through Phoenix, which adds its onboarder's signature.
 */
import { PublicKey, type Connection } from "@solana/web3.js";

import { signatureStates } from "../liquidity/studio/actions.ts";
import { BLOCKHASH_LIFE_BLOCKS, BLOCKHASH_SUBMIT_MARGIN_MS, signableWindowMs, type BlockhashLife } from "../solana/blockhash-life.ts";

import { ownAta, PHOENIX_PROGRAM, TICKET_TTL_MS, traderAccountOf, USDC_MINT, type Env } from "./collateral.ts";
import {
  checkRegister,
  checkRegisterSigned,
  issueRegisterTicket,
  readRegisterTicket,
  registerCost,
  registerHeadroom,
  registerKeyConfigured,
  REGISTER_MAX_POSITIONS,
  REGISTER_MIN_USDC_MICRO,
  registerTransaction,
  registerWire,
  sendBody,
  TOKEN_ACCOUNT_BYTES,
  TRADER_ACCOUNT_BYTES,
  type RegisterIxs,
} from "./onboard.ts";
import { admitOrders } from "./orders.ts";

export type OnboardCode =
  | "ONBOARD_CLOSED"
  | "ORDERS_CLOSED"
  | "NO_USDC"
  | "NO_SOL"
  | "UPSTREAM"
  | "REFUSED"
  | "NOT_LANDED"
  | "TICKET_INVALID"
  | "TICKET_EXPIRED"
  | "SIGNED_MISMATCH"
  | "NOT_SIGNED";
export type OnboardFailure = Readonly<{ ok: false; status: number; code: OnboardCode; message: string }>;

/** The build: the bytes the wallet signs, their seal and how long they may be signed — or nothing to sign, the account being there. */
export type RegisterBuild =
  | Readonly<{ ok: true; there: true }>
  | Readonly<{ ok: true; there: false; transaction: string; ticket: string; costLamports: number; signableMs: number; expiresAt: number }>
  | OnboardFailure;
/** The send: the account opened (or there already), its registration's signature. */
export type RegisterSent = Readonly<{ ok: true; opened: boolean; signature: string | null }> | OnboardFailure;

/** The send's whole time, well inside the route's 60 s: the call to Phoenix, then the wait for the registration to land. */
const SEND_BUDGET_MS = 45_000;
const LAND_EVERY_MS = 1_500;
/** A read of the chain's that would outlast the budget is not started. */
const READ_MS = 8_000;

export type OnboardDeps = Readonly<{
  env: Env;
  now: () => number;
  connections: readonly Connection[];
  post: (path: string, body: unknown) => Promise<Readonly<{ ok: boolean; status: number; json: unknown }>>;
  /** Phoenix's own record of the wallet's account (its indexer, which follows the chain a moment later). */
  accountState: (owner: string) => Promise<string | null>;
  /** The blockhash's life on the chain, for bytes that die at `lastValidBlockHeight`. */
  blockhashLife: (connection: Connection, lastValidBlockHeight: number) => Promise<BlockhashLife>;
  sleep: (ms: number) => Promise<void>;
}>;

/** The first endpoint that answers, in order. */
async function first<T>(connections: readonly Connection[], ask: (connection: Connection) => Promise<T>): Promise<Readonly<{ value: T; connection: Connection }> | null> {
  for (const connection of connections) {
    try {
      return { value: await ask(connection), connection };
    } catch {
      /* The next endpoint. */
    }
  }
  return null;
}

const unregistered = (state: string) => state === "none" || state === "uninitialized";

/** Whether the wallet's trader account stands on the chain, owned by Phoenix: the chain's word, ahead of Phoenix's indexer. Null — unread. */
async function onChain(owner: string, deps: OnboardDeps): Promise<boolean | null> {
  const read = await first(deps.connections, (connection) => connection.getAccountInfo(new PublicKey(traderAccountOf(owner)), "confirmed"));
  if (!read) return null;
  return read.value !== null && read.value.owner.toBase58() === PHOENIX_PROGRAM;
}

/** A missing USDC token account holds none: only that answer is read as zero — any other failure is the network's. */
const missingAccount = (error: unknown) => /could not find account|Invalid param: could not find/i.test(String((error as { message?: unknown })?.message ?? error));

/**
 * The registration the wallet signs: only where the orders' gate lets this wallet trade, for a wallet whose account is
 * not there yet, that holds a dollar of USDC and the SOL the account and its first deposit cost — so nobody pays for
 * an account they cannot trade from — and only what `checkRegister` lets through.
 */
export async function buildRegister(owner: string, deps: OnboardDeps): Promise<RegisterBuild> {
  if (!registerKeyConfigured(deps.env)) return { ok: false, status: 503, code: "ONBOARD_CLOSED", message: "Registrations are not built here." };
  if (!admitOrders(owner, deps.env).ok) return { ok: false, status: 403, code: "ORDERS_CLOSED", message: "Orders are not open to this wallet." };

  const [state, chain] = await Promise.all([deps.accountState(owner), onChain(owner, deps)]);
  if (state === null || chain === null) return { ok: false, status: 502, code: "UPSTREAM", message: "Phoenix or the network did not answer." };
  if (!unregistered(state)) return { ok: true, there: true };
  // Phoenix's record follows the chain: an account the chain holds while the record still says «none» was just opened.
  if (state === "none" && chain) return { ok: true, there: true };

  const [usdc, sol, rents] = await Promise.all([
    first(deps.connections, (connection) =>
      connection.getTokenAccountBalance(new PublicKey(ownAta(owner, USDC_MINT)), "confirmed").then(
        (answer) => BigInt(answer.value.amount),
        (error: unknown) => {
          if (missingAccount(error)) return 0n;
          throw error;
        },
      ),
    ),
    first(deps.connections, (connection) => connection.getBalance(new PublicKey(owner), "confirmed")),
    first(deps.connections, (connection) => Promise.all([connection.getMinimumBalanceForRentExemption(TRADER_ACCOUNT_BYTES), connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_BYTES)])),
  ]);
  if (usdc === null || sol === null || rents === null) return { ok: false, status: 502, code: "UPSTREAM", message: "The network did not answer." };
  if (usdc.value < REGISTER_MIN_USDC_MICRO) return { ok: false, status: 409, code: "NO_USDC", message: "The wallet holds no USDC to trade." };

  const built = await deps.post("/v1/exchange/build-register-ixs", { traderAuthority: owner, txFeePayer: owner, maxPositions: REGISTER_MAX_POSITIONS });
  if (!built.ok) return { ok: false, status: 502, code: "UPSTREAM", message: "Phoenix did not build the registration." };
  const check = checkRegister(built.json, owner);
  if (!check.ok) {
    // Fails closed: a Phoenix that changed its build takes the path down until the check is read again — said in the logs.
    console.warn(`phoenix onboarding: build refused — ${check.reason}`);
    return { ok: false, status: 502, code: "REFUSED", message: `Phoenix's registration was not as expected: ${check.reason}.` };
  }
  const registration = built.json as RegisterIxs;

  const [accountRent, tokenRent] = rents.value;
  const cost = check.registers ? registerCost(accountRent) : registerCost(0);
  if (sol.value < cost + registerHeadroom(tokenRent)) return { ok: false, status: 409, code: "NO_SOL", message: "The wallet holds too little SOL." };

  const hash = await first(deps.connections, (connection) => connection.getLatestBlockhash("confirmed"));
  if (!hash) return { ok: false, status: 502, code: "UPSTREAM", message: "The network did not answer." };
  let bytes: Readonly<{ wire: string; digest: string }>;
  try {
    bytes = registerWire(registerTransaction(registration, owner, hash.value.blockhash));
  } catch {
    return { ok: false, status: 502, code: "REFUSED", message: "Phoenix's registration could not be laid out." };
  }

  // The bytes live as long as their blockhash, read from the chain; the seal dies with them.
  const life = await deps.blockhashLife(hash.connection, hash.value.lastValidBlockHeight);
  if (life.state === "EXPIRED") return { ok: false, status: 503, code: "UPSTREAM", message: "Solana answered with a blockhash that has already expired." };
  const ttlMs = Math.min(life.state === "LIVE" ? life.msLeft : BLOCKHASH_LIFE_BLOCKS * life.msPerSlot, TICKET_TTL_MS);
  const signableMs = Math.min(signableWindowMs(life), Math.max(0, ttlMs - BLOCKHASH_SUBMIT_MARGIN_MS));
  const issuedAt = deps.now();
  const ticket = issueRegisterTicket({ owner, onboarder: registration.traderOnboarder, digest: bytes.digest, registers: check.registers }, deps.env, issuedAt, ttlMs);
  if (!ticket) return { ok: false, status: 503, code: "ONBOARD_CLOSED", message: "Registrations are not built here." };
  return { ok: true, there: false, transaction: bytes.wire, ticket, costLamports: cost, signableMs, expiresAt: issuedAt + signableMs };
}

/**
 * The wallet's signed registration, held to its seal and sent through Phoenix, which adds its onboarder's signature
 * after its own simulation; then waited for, so the next read sees the account. A call to Phoenix that went quiet or
 * failed on its side may still have sent: the wallet's signature is waited for all the same, and the answer is «not
 * yet» rather than «not sent».
 */
export async function sendRegister(body: unknown, deps: OnboardDeps): Promise<RegisterSent> {
  const started = deps.now();
  const given = body && typeof body === "object" ? (body as { ticket?: unknown; signed?: unknown }) : {};
  const read = readRegisterTicket(given.ticket, deps.env, started);
  if (!read.ok) return { ok: false, status: read.code === "TICKET_EXPIRED" ? 409 : 400, code: read.code, message: "The registration is no longer valid." };
  const signed = checkRegisterSigned(read.ticket, Array.isArray(given.signed) && given.signed.length === 1 ? given.signed[0] : given.signed);
  if (!signed.ok) return { ok: false, status: 400, code: signed.code, message: "The signed bytes are not the registration built." };
  const owner = read.ticket.owner;

  // Opened in the meantime (another tab, another tap): nothing more is sent.
  if (read.ticket.registers) {
    if ((await onChain(owner, deps)) === true) return { ok: true, opened: false, signature: null };
  } else {
    const state = await deps.accountState(owner);
    if (state !== null && !unregistered(state)) return { ok: true, opened: false, signature: null };
  }

  const sent = await deps.post("/v1/exchange/send-register-ixs", sendBody(signed.wire, owner));
  // Phoenix refused the bytes outright (its simulation, its checks): nothing was sent, nothing spent.
  if (!sent.ok && sent.status >= 400 && sent.status < 500) {
    const reason = (sent.json as { error?: unknown; message?: unknown } | null)?.message ?? (sent.json as { error?: unknown } | null)?.error;
    return { ok: false, status: 502, code: "REFUSED", message: `Phoenix refused the registration${typeof reason === "string" ? `: ${reason.slice(0, 200)}` : "."}` };
  }

  // The wallet's signature is the transaction's id, whatever Phoenix's answer names.
  const signature = signed.signature;
  const until = started + SEND_BUDGET_MS;
  for (;;) {
    if (deps.now() + READ_MS > until) break;
    const states = await first(deps.connections, (connection) => signatureStates(connection, [signature]));
    const landed = states?.value[0];
    if (landed?.state === "LANDED") return { ok: true, opened: true, signature };
    if (landed?.state === "FAILED") return { ok: false, status: 502, code: "REFUSED", message: "The registration failed on the chain." };
    if (deps.now() + LAND_EVERY_MS + READ_MS > until) break;
    await deps.sleep(LAND_EVERY_MS);
  }
  return { ok: false, status: 504, code: "NOT_LANDED", message: "The registration has not landed yet; it may still land." };
}
