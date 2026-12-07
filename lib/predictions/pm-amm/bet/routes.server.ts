/**
 * The pari's routes as functions of their request:
 * - `GET /api/predictions/pari?wallet=…&after=…` — a page of pari (`read.server.ts`): `{ pari, next }`;
 * - `GET /api/predictions/pari/[vault]?wallet=…` — one;
 * - `POST /api/predictions/pari/action` — a ticket: `{ kind, owner, … }` (`request.ts`) → `{ ticket, seal, at, signableMs }`;
 * - `POST /api/predictions/pari/action/send` — `{ seal, signed }` → `{ signature }`, sent once;
 * - `GET /api/predictions/pari/judge` — `{ ryntra }`: whether Ryntra's judge is set up now, so a screen offers «Ryntra
 *   judges and launches» only when an opening can take it.
 *
 * Everything the routes reach is passed in, so the tests run them without a network. Nothing here signs. The stops
 * (`RYNTRA_PREDICTIONS=closed`, `RYNTRA_PMAMM=closed`) and the counter of simulations by address hold new risk only —
 * a new pari and a stake. A launch, a result, a claim, a refund and a void are ways out: nothing counts or stops them.
 * Their cost is held otherwise: a way out reads the vault and the wallet's position before it runs anything, so a
 * wallet with nothing there is answered without a simulation, and the same way out asked again within five seconds
 * gets the same ticket — a ready one only: a refusal is asked afresh, since the moment it waited for may be the next.
 *
 * A list read for a wallet scans that wallet's positions. Past a generous number of such reads a minute from one
 * address, the list is the public one without the wallet's marks — never a refusal; a way out reads its own position.
 *
 * A seal opens one transaction: its bytes must be on the ticket's blockhash, and once a seal has been sent the same
 * bytes again are answered by their signature (the network keeps a signature once) and other bytes are refused.
 */

import { VersionedTransaction } from "@solana/web3.js";

import { FixedWindowLimiter, clientIp, publicCacheHeaders } from "../../../http-control.ts";
import { failure } from "../../failure.ts";
import { sendOnce } from "../../shelf/chain.server.ts";
import { bodyOf, shelfError, shelfJson, BUY_SIMULATIONS_A_MINUTE, type BuyLimiter } from "../../shelf/http.server.ts";
import { shelfTradingOpen } from "../../shelf/providers.server.ts";
import { sendRefusal } from "../../shelf/routes.server.ts";
import { base58 } from "../base58.ts";
import { PM_AMM_SWITCH_ENV } from "../constants.ts";
import { acceptPari, judgeAddress, pariTicket, PARI_SIGNABLE_SECONDS, type AcceptedPari, type PariTicket, type Result } from "./action.server.ts";
import { keep } from "./chain.server.ts";
import { pariList, pariOne, readCursor } from "./read.server.ts";
import { pariRequestOf, type PariRequest } from "./request.ts";
import { openPari, sealPari } from "./seal.server.ts";
import { isPariNewRisk, type PariKind, type PariTerms } from "./terms.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** How long a pari's bytes may be signed after the server built them, ms: within the life of their blockhash. */
export const PARI_SIGNABLE_MS = PARI_SIGNABLE_SECONDS * 1_000;
/** How long the same way out, asked again, gets the same ticket, ms. */
export const PARI_EXIT_SHARE_MS = 5_000;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const address = (value: string | null): string | null => (value !== null && ADDRESS.test(value) ? value : null);

const newRisk: BuyLimiter = new FixedWindowLimiter({ limit: BUY_SIMULATIONS_A_MINUTE, windowMs: 60_000, maxKeys: 5_000 });

/** Whether a ticket's simulation may run now: new risk by the asker's address; a way out always. */
export function pariAllowed(request: Request, kind: PariKind, _owner: string, limiter: BuyLimiter = newRisk): boolean {
  if (!isPariNewRisk(kind)) return true;
  return limiter.consume(clientIp(request.headers)).allowed;
}

/** The same way out asked again within `PARI_EXIT_SHARE_MS` gets the same ready ticket (its seal is new); a refusal is not kept. */
export const exitShare = () => keep<Result<PariTicket>>((ticket) => (ticket.ok ? PARI_EXIT_SHARE_MS : 0), 20_000);
const exitShared = exitShare();

/** How many list reads with a wallet one address gets a minute before the list comes without the wallet's marks. */
export const PARI_WALLET_READS_A_MINUTE = 120;
const walletReads: BuyLimiter = new FixedWindowLimiter({ limit: PARI_WALLET_READS_A_MINUTE, windowMs: 60_000, maxKeys: 5_000 });

/** Whether a list may be read with a wallet's own marks now: by the asker's address, generously. */
export function pariWalletRead(request: Request, limiter: BuyLimiter = walletReads): boolean {
  return limiter.consume(clientIp(request.headers)).allowed;
}

/** Who asks a way out of which pari: the key its ticket is shared under. */
export const exitKey = (request: PariRequest): string => `${request.kind}|${request.owner}|${"vault" in request ? request.vault : ""}|${"side" in request ? request.side : ""}`;

/** The seals already sent, by their tag: the signature they carried, kept a while past the seal's own life. */
export function spentSeals(max = 20_000) {
  const spent = new Map<string, { signature: string; until: number }>();
  return {
    get(tag: string, now: number): string | null {
      const hit = spent.get(tag);
      return hit && hit.until >= now ? hit.signature : null;
    },
    set(tag: string, signature: string, until: number, now: number): void {
      spent.set(tag, { signature, until });
      if (spent.size <= max) return;
      for (const [key, row] of spent) if (row.until < now) spent.delete(key);
      while (spent.size > max) spent.delete(spent.keys().next().value as string);
    },
    /** A send the network refused outright carried nothing: the seal may be sent again. */
    drop(tag: string): void {
      spent.delete(tag);
    },
  };
}

const liveSpent = spentSeals();
/** How long after its seal's end a sent seal is remembered, ms: past the life of its bytes' blockhash. */
const SPENT_KEPT_MS = 120_000;

/** The first signature of signed bytes, base58; null when the bytes cannot be read. */
function signatureOf(signedBase64: string): string | null {
  try {
    const first = VersionedTransaction.deserialize(Uint8Array.from(Buffer.from(signedBase64, "base64"))).signatures[0];
    return first ? base58(first) : null;
  } catch {
    return null;
  }
}

/** Whether a pari action may be built and sent now: new risk only while both stops are open, a way out always. */
export function pariOpen(kind: PariKind, env: Env = process.env): boolean {
  return !isPariNewRisk(kind) || (shelfTradingOpen(env) && env[PM_AMM_SWITCH_ENV]?.trim().toLowerCase() !== "closed");
}

export type PariRouteDeps = Readonly<{
  env: Env;
  allowed(request: Request, kind: PariKind, owner: string): boolean;
  /** Whether a list may carry a wallet's own marks for this asker now. */
  walletRead(request: Request): boolean;
  ticket(request: PariRequest): Promise<Result<PariTicket>>;
  /** A way out's ticket, shared under its key for a few seconds. */
  shared(key: string, read: () => Promise<Result<PariTicket>>): Promise<Result<PariTicket>>;
  accept(terms: PariTerms, signed: string): Promise<Result<AcceptedPari>>;
  /** The seals already sent. */
  spent: ReturnType<typeof spentSeals>;
  send(wire: Uint8Array): Promise<string>;
  now(): number;
  list: typeof pariList;
  one: typeof pariOne;
}>;

const live = (): PariRouteDeps => ({
  env: process.env,
  allowed: pariAllowed,
  walletRead: (request) => pariWalletRead(request),
  ticket: (request) => pariTicket(request),
  shared: (key, read) => exitShared(key, read),
  accept: (terms, signed) => acceptPari(terms, signed),
  spent: liveSpent,
  send: sendOnce,
  now: Date.now,
  list: pariList,
  one: pariOne,
});

type Refused = Readonly<{ ok: false; code: string; message: string }>;

function passOn(refused: Refused): Response {
  const known = ["VALIDATION_ERROR", "FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "PROVIDER_UNAVAILABLE", "QUOTE_UNAVAILABLE", "QUOTE_EXPIRED", "ORDER_REFUSED", "UNAVAILABLE"] as const;
  const code = (known as readonly string[]).includes(refused.code) ? (refused.code as (typeof known)[number]) : "PROVIDER_UNAVAILABLE";
  return shelfError(failure(code, refused.message));
}

/** A pari's ticket: the exact unsigned bytes, checked and simulated on mainnet, with their seal. */
export async function pariTicketAnswer(request: Request, given: Partial<PariRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const intent = pariRequestOf(await bodyOf(request));
  if (!intent) return shelfError(failure("VALIDATION_ERROR", "intent"));
  if (!pariOpen(intent.kind, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  if (!deps.allowed(request, intent.kind, intent.owner)) return shelfError(failure("RATE_LIMITED", "busy"));
  const ticket = isPariNewRisk(intent.kind) ? await deps.ticket(intent) : await deps.shared(exitKey(intent), () => deps.ticket(intent));
  if (!ticket.ok) return passOn(ticket);
  const at = deps.now();
  const seal = sealPari(ticket.value.terms, at + PARI_SIGNABLE_MS, deps.env);
  if (!seal) return shelfError(failure("UNAVAILABLE", "seal"));
  return shelfJson({ ticket: ticket.value, seal, at, signableMs: PARI_SIGNABLE_MS });
}

/**
 * The wallet's signed pari transaction, sent once: `{ signature }`, or `{ signature, unclear: true }` when the network
 * gave no clear answer — then the chain is asked by the signature, never sent to again.
 */
export async function pariSendAnswer(request: Request, given: Partial<PariRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const body = (await bodyOf(request)) as { seal?: unknown; signed?: unknown } | null;
  if (typeof body?.seal !== "string" || typeof body.signed !== "string" || body.signed.length > 4_000) return shelfError(failure("VALIDATION_ERROR", "body"));
  const now = deps.now();
  const opened = openPari(body.seal, now, deps.env);
  if (!opened.ok) return shelfError(opened.reason === "AGED" ? failure("QUOTE_EXPIRED", "aged") : failure("ORDER_REFUSED", "signed:SEAL"));
  if (!pariOpen(opened.terms.kind, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  /* A seal already sent: the same bytes are answered by their signature, never sent again; other bytes are refused. */
  const tag = body.seal.slice(body.seal.lastIndexOf(".") + 1);
  const sent = deps.spent.get(tag, now);
  if (sent !== null) return sent === signatureOf(body.signed) ? shelfJson({ signature: sent, unclear: true }) : shelfError(failure("ORDER_REFUSED", "signed:SPENT"));
  const accepted = await deps.accept(opened.terms, body.signed);
  if (!accepted.ok) return passOn(accepted);
  deps.spent.set(tag, accepted.value.signature, opened.until + SPENT_KEPT_MS, now);
  try {
    return shelfJson({ signature: await deps.send(accepted.value.wire) });
  } catch (error) {
    const refused = sendRefusal(error);
    if (refused) {
      deps.spent.drop(tag);
      return shelfError(refused);
    }
    return shelfJson({ signature: accepted.value.signature, unclear: true });
  }
}

function walletOf(url: URL): { ok: true; wallet: string | null } | { ok: false } {
  const raw = url.searchParams.get("wallet");
  if (raw === null || raw === "") return { ok: true, wallet: null };
  const wallet = address(raw);
  return wallet ? { ok: true, wallet } : { ok: false };
}

const downOf = (code: string) => shelfError(failure(code === "NOT_FOUND" ? "NOT_FOUND" : "PROVIDER_UNAVAILABLE", code === "NOT_FOUND" ? "pari" : "down"));

/**
 * A page of pari; a wallet's own figures are its own page's to read fresh, the list alone is the same for everyone. Past
 * `PARI_WALLET_READS_A_MINUTE` reads with a wallet from one address, the same public page without the wallet's marks.
 * `?mine=1` with a wallet: only that wallet's pari, every page of them; past the count it is not read — a 429 — since a
 * page without the wallet's marks is not its own.
 */
export async function pariListAnswer(request: Request, given: Partial<PariRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const url = new URL(request.url);
  const read = walletOf(url);
  if (!read.ok) return shelfError(failure("VALIDATION_ERROR", "wallet"));
  const cursor = url.searchParams.get("after");
  const after = cursor ? readCursor(cursor) : null;
  if (cursor && !after) return shelfError(failure("VALIDATION_ERROR", "after"));
  const mine = url.searchParams.get("mine") === "1";
  if (mine && read.wallet === null) return shelfError(failure("VALIDATION_ERROR", "wallet"));
  const wallet = read.wallet !== null && deps.walletRead(request) ? read.wallet : null;
  if (mine && wallet === null) return shelfError(failure("RATE_LIMITED", "wallet reads"));
  const answer = await deps.list(wallet, {}, after, mine);
  if (!answer.ok) return downOf(answer.code);
  return wallet ? shelfJson(answer.value) : shelfJson(answer.value, publicCacheHeaders(10, 20));
}

/** One pari by its vault's address. */
export async function pariOneAnswer(request: Request, vault: string, given: Partial<PariRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  if (!address(vault)) return shelfError(failure("VALIDATION_ERROR", "vault"));
  const read = walletOf(new URL(request.url));
  if (!read.ok) return shelfError(failure("VALIDATION_ERROR", "wallet"));
  const answer = await deps.one(vault, read.wallet);
  if (!answer.ok) return downOf(answer.code);
  return read.wallet ? shelfJson(answer.value) : shelfJson(answer.value, publicCacheHeaders(10, 20));
}

/**
 * Whether Ryntra's judge is set up now: `{ ryntra }`. The same for everyone, so it may be kept a little; an opening reads
 * the judge afresh and refuses what it cannot take.
 */
export function pariJudgeAnswer(env: Env = process.env): Response {
  return shelfJson({ ryntra: judgeAddress(env) !== null }, publicCacheHeaders(30, 60));
}
