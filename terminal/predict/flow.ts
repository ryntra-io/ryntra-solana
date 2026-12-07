import { buildRefusalOf } from '../../lib/predictions/shelf/jupiter/map.ts';
import type { FillState, PmAmmActionTicket, ShelfIntent, ShelfRequest, ShelfTicket } from '../../lib/predictions/shelf/types.ts';
import type { ActionIntent } from './actions.ts';
import { SHELF_API, refusalOfBuild, refusalOfServer, type Refusal } from './model.ts';

/**
 * One prediction trade from the person's intent to the chain's answer (`solana-architect` §0):
 *
 * intent → (the person's browser asks the provider for the bytes, where the provider builds only for the asker) →
 * the server checks the bytes and simulates them on mainnet → the ticket the person reads → the wallet signs exactly
 * those bytes → the server holds them to the ticket and sends them once → the chain's word, and the provider's fill.
 *
 * Never signed twice: an unclear send is asked of the chain by its signature. Bytes too old to sign are built again, not
 * signed. Every step's network is passed in, so the tests and the stand run it without one.
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Sign = (unsignedWireBase64: string) => Promise<Readonly<{ ok: true; signed: string }> | Readonly<{ ok: false }>>;

export type FlowDeps = Readonly<{ fetch: Fetch; sign: Sign; now: () => number; sleep: (ms: number) => Promise<void> }>;

export type Built = Readonly<{ ok: true; ticket: ShelfTicket; seal: string; at: number }> | Readonly<{ ok: false; refusal: Refusal }>;

const TIMEOUT_MS = 30_000;

async function call(deps: FlowDeps, url: string, init: RequestInit): Promise<Readonly<{ status: number; body: unknown }> | null> {
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), TIMEOUT_MS);
  try {
    const response = await deps.fetch(url, { ...init, signal: bound.signal, cache: 'no-store' });
    return { status: response.status, body: (await response.json().catch(() => null)) as unknown };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const post = (deps: FlowDeps, url: string, body: unknown) => call(deps, url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });

function serverRefusal(answer: Readonly<{ status: number; body: unknown }> | null): Refusal {
  if (!answer) return 'network';
  const error = (answer.body as { error?: { code?: unknown; reason?: unknown } } | null)?.error;
  return refusalOfServer(typeof error?.code === 'string' ? error.code : `HTTP_${answer.status}`, typeof error?.reason === 'string' ? error.reason : '');
}

/** The ticket for an intent: the provider's bytes, checked and simulated by the server. */
export async function buildTicket(deps: FlowDeps, intent: ShelfIntent): Promise<Built> {
  const first = await post(deps, `${SHELF_API}/ticket`, { intent });
  if (!first || first.status !== 200) return { ok: false, refusal: serverRefusal(first) };
  const answer = first.body as { request?: ShelfRequest; ticket?: ShelfTicket; seal?: string } | null;
  let done = answer;
  if (answer?.request) {
    // The person's own browser asks the provider: the provider answers by the asker's region.
    const ask = answer.request;
    const fetched = await call(deps, ask.url, { method: ask.method, headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(ask.body) });
    if (!fetched) return { ok: false, refusal: 'network' };
    if (fetched.status !== 200) return { ok: false, refusal: refusalOfBuild(buildRefusalOf(fetched.status, fetched.body)) };
    const second = await post(deps, `${SHELF_API}/ticket`, { intent, fetched: fetched.body });
    if (!second || second.status !== 200) return { ok: false, refusal: serverRefusal(second) };
    done = second.body as typeof answer;
  }
  if (!done?.ticket || typeof done.seal !== 'string') return { ok: false, refusal: 'refused' };
  return { ok: true, ticket: done.ticket, seal: done.seal, at: deps.now() };
}

/** The server's own line for a refusal, where it gave one; an action's refusal is read by it (`actions.ts`). */
function serverReason(answer: Readonly<{ status: number; body: unknown }> | null): string | null {
  const reason = (answer?.body as { error?: { reason?: unknown } } | null)?.error?.reason;
  return typeof reason === 'string' && reason ? reason : null;
}

export type BuiltAction = Readonly<{ ok: true; ticket: PmAmmActionTicket; seal: string; at: number; signableMs: number }> | Readonly<{ ok: false; refusal: Refusal; reason: string | null }>;

/** How long an action's bytes may be signed when the server names no time, ms. */
const ACTION_SIGNABLE_MS = 45_000;

/**
 * The ticket for what a wallet does besides trading — a market created, liquidity, a result named: the server builds
 * the bytes itself, checks them and simulates them on mainnet. The same path a trade's ticket walks from here on.
 */
export async function buildAction(deps: FlowDeps, intent: ActionIntent): Promise<BuiltAction> {
  const answer = await post(deps, `${SHELF_API}/action`, { intent });
  if (!answer || answer.status !== 200) return { ok: false, refusal: serverRefusal(answer), reason: serverReason(answer) };
  const body = answer.body as { ticket?: PmAmmActionTicket; seal?: unknown; signableMs?: unknown } | null;
  if (!body?.ticket || typeof body.ticket.transaction !== 'string' || typeof body.seal !== 'string') return { ok: false, refusal: 'refused', reason: null };
  return { ok: true, ticket: body.ticket, seal: body.seal, at: deps.now(), signableMs: typeof body.signableMs === 'number' ? body.signableMs : ACTION_SIGNABLE_MS };
}

/** A built ticket of either kind, as the wallet and the send need it: a trade's ticket carries its own life, an action's stands beside it. */
export type Signable = Readonly<{ ticket: Readonly<{ transaction: string; signableMs?: number }>; seal: string; at: number; signableMs?: number }>;

/** Whether a ticket's bytes may still go to the wallet: at least ten seconds of their life left (`lib/solana/blockhash-life.ts`). */
export function ticketFresh(built: Pick<Signable, 'ticket' | 'at' | 'signableMs'>, now: number): boolean {
  return now - built.at + 10_000 <= (built.signableMs ?? built.ticket.signableMs ?? 0);
}

export type Sent =
  | Readonly<{ kind: 'sent'; signature: string }>
  /**
   * Signed, and no clear answer came back: the bytes may be on their way, so only the chain is asked, by the signature
   * read from those bytes — never signed or sent anew. `null` only when the signed bytes do not read as a transaction.
   */
  | Readonly<{ kind: 'unclear'; signature: string | null }>
  | Readonly<{ kind: 'refused'; refusal: Refusal; reason?: string | null }>;

/** Where a signed ticket is sent: a trade's to the shelf's send, an action's to its own. */
export type SendTo = 'send' | 'action/send';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58 of raw bytes, as the chain writes a signature. */
function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  for (; n > 0n; n /= 58n) out = BASE58[Number(n % 58n)] + out;
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/**
 * The fee payer's signature — the id the chain knows the transaction by — read from the signed bytes themselves: a
 * short count, then 64 bytes per signature, the first one the payer's. Null when the bytes do not read so.
 */
export function signatureOfSigned(signedWireBase64: string): string | null {
  try {
    const raw = atob(signedWireBase64);
    const count = raw.charCodeAt(0);
    if (count < 1 || count > 127 || raw.length < 65) return null;
    const first = Uint8Array.from(raw.slice(1, 65), (ch) => ch.charCodeAt(0));
    return first.some((b) => b !== 0) ? base58(first) : null;
  } catch {
    return null;
  }
}

/**
 * The wallet signs the ticket's exact bytes; the server holds them to the ticket and sends them once. Once signed, no
 * new ticket is offered: a lost answer asks the server once more with the same seal and the same signed bytes — the
 * chain takes a transaction by its signature once, so the same bytes can never act twice — and then the chain is asked
 * by the signature read from those bytes. A refusal is said only when the server answered the first send: after an
 * answer that never came, whatever the second one says, the first may be on its way.
 */
export async function signAndSend(deps: FlowDeps, built: Signable, to: SendTo = 'send'): Promise<Sent> {
  if (!ticketFresh(built, deps.now())) return { kind: 'refused', refusal: 'aged' };
  const signed = await deps.sign(built.ticket.transaction).catch(() => ({ ok: false }) as const);
  if (!signed.ok) return { kind: 'refused', refusal: 'cancelled' };
  const signature = signatureOfSigned(signed.signed);
  const send = () => post(deps, `${SHELF_API}/${to}`, { seal: built.seal, unsigned: built.ticket.transaction, signed: signed.signed });
  const first = await send();
  const lost = !first || first.status >= 500;
  const answer = lost ? await send() : first;
  if (answer?.status === 200) {
    const body = answer.body as { signature?: unknown; unclear?: unknown } | null;
    if (typeof body?.signature === 'string') return body.unclear === true ? { kind: 'unclear', signature: body.signature } : { kind: 'sent', signature: body.signature };
    return { kind: 'unclear', signature };
  }
  // Sent or not, the server did not say clearly: the chain is asked, nothing is signed or sent anew from here.
  if (lost) return { kind: 'unclear', signature };
  return { kind: 'refused', refusal: serverRefusal(answer), reason: serverReason(answer) };
}

export type Settled = Readonly<{ chain: 'landed' | 'failed' | 'unknown'; fill: FillState | null }>;

/**
 * The chain's word on a sent trade, and the provider's fill when it fills after landing: asked every `everyMs` until
 * both are known or `forMs` has passed. What is not known by then stays «not known yet» — read again later, not sent.
 */
export async function follow(deps: FlowDeps, signature: string, ticket: Readonly<{ provider: string; track?: string | null }>, forMs = 90_000, everyMs = 2_500): Promise<Settled> {
  const until = deps.now() + forMs;
  let last: Settled = { chain: 'unknown', fill: null };
  const query = new URLSearchParams({ signature, provider: ticket.provider, ...(ticket.track ? { track: ticket.track } : {}) });
  while (deps.now() <= until) {
    const answer = await call(deps, `${SHELF_API}/status?${query}`, { method: 'GET', headers: { accept: 'application/json' } });
    const body = answer?.status === 200 ? (answer.body as Partial<Settled> | null) : null;
    if (body && (body.chain === 'landed' || body.chain === 'failed' || body.chain === 'unknown')) last = { chain: body.chain, fill: body.fill ?? null };
    if (last.chain === 'failed') return last;
    if (last.chain === 'landed' && (!ticket.track || last.fill === 'filled' || last.fill === 'failed')) return last;
    await deps.sleep(everyMs);
  }
  return last;
}
