import type { PariTicket } from '../../../lib/predictions/pm-amm/bet/action.server.ts';
import { base58 } from '../../../lib/predictions/pm-amm/base58.ts';
import { PARI_API, STATUS_API, refusalOf, type Refusal } from './model.ts';

/**
 * One move on a bet, from the form to the chain's word (`solana-architect` §0): the server builds the exact
 * bytes, checks them and runs them on mainnet, and seals the ticket → the person reads it → the wallet signs exactly
 * those bytes → the server holds them to the sealed ticket and sends them once → the chain's word by the signature.
 *
 * Never sent twice: an unclear send is asked of the chain by its signature. Bytes too old to sign are built again, not
 * signed. Every step's network is passed in, so the tests and the stand run it without one.
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Sign = (unsignedWireBase64: string) => Promise<Readonly<{ ok: true; signed: string }> | Readonly<{ ok: false }>>;
export type FlowDeps = Readonly<{ fetch: Fetch; sign: Sign; now: () => number; sleep: (ms: number) => Promise<void> }>;

export type { PariTicket };

/** A ticket as the person reads it: the server's sealed bytes, when they came, and how long they may be signed. */
export type BuiltPari = Readonly<{ ticket: PariTicket; seal: string; at: number; signableMs: number }>;

/** A refusal, and the server's own words for it — shown only behind «Why». */
export type Refused = Readonly<{ refusal: Refusal; reason: string }>;

export type Built = (Readonly<{ ok: true }> & BuiltPari) | (Readonly<{ ok: false }> & Refused);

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

/** The server's refusal of a call, in the screens' set, with its own words. */
export function refusedOf(answer: Readonly<{ status: number; body: unknown }> | null): Refused {
  if (!answer) return { refusal: 'network', reason: '' };
  const error = (answer.body as { error?: { code?: unknown; reason?: unknown } } | null)?.error;
  const code = typeof error?.code === 'string' ? error.code : `HTTP_${answer.status}`;
  const reason = typeof error?.reason === 'string' ? error.reason : '';
  return { refusal: answer.status >= 500 && code.startsWith('HTTP_') ? 'network' : refusalOf(code, reason), reason };
}

/** The ticket for a move: the exact bytes, checked and run on mainnet by the server, under its seal. */
export async function buildPari(deps: FlowDeps, body: Record<string, unknown>): Promise<Built> {
  const answer = await post(deps, `${PARI_API}/action`, body);
  if (!answer || answer.status !== 200) return { ok: false, ...refusedOf(answer) };
  const got = answer.body as { ticket?: PariTicket; seal?: unknown; signableMs?: unknown } | null;
  if (!got?.ticket || typeof got.ticket.transaction !== 'string' || typeof got.seal !== 'string') return { ok: false, refusal: 'refused', reason: '' };
  const signableMs = typeof got.signableMs === 'number' ? got.signableMs : 45_000;
  return { ok: true, ticket: got.ticket, seal: got.seal, at: deps.now(), signableMs };
}

/** Whether a ticket's bytes may still go to the wallet: at least ten seconds of their signing time left. */
export function pariFresh(built: Pick<BuiltPari, 'at' | 'signableMs'>, now: number): boolean {
  return now - built.at + 10_000 <= built.signableMs;
}

export type Sent =
  | Readonly<{ kind: 'sent'; signature: string }>
  /** Signed, and no clear answer came back: asked of the chain by its signature, never signed or sent anew. */
  | Readonly<{ kind: 'unclear'; signature: string | null }>
  | (Readonly<{ kind: 'refused' }> & Refused);

/**
 * The fee payer's signature — the id the chain knows the move by — read from the signed bytes themselves: a short count,
 * then 64 bytes per signature, the first one the payer's. Null when the bytes do not read so.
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
 * The wallet signs the ticket's exact bytes; the server holds them to the seal and sends them once. Once signed, no new
 * ticket is offered: a lost answer asks the server once more with the same seal and the same bytes (it sends them only
 * once, and says so), and then the chain is asked by the signature read from those bytes.
 */
export async function signAndSendPari(deps: FlowDeps, built: BuiltPari): Promise<Sent> {
  if (!pariFresh(built, deps.now())) return { kind: 'refused', refusal: 'aged', reason: '' };
  const signed = await deps.sign(built.ticket.transaction).catch(() => ({ ok: false }) as const);
  if (!signed.ok) return { kind: 'refused', refusal: 'cancelled', reason: '' };
  const signature = signatureOfSigned(signed.signed);
  const send = () => post(deps, `${PARI_API}/action/send`, { seal: built.seal, signed: signed.signed });
  let answer = await send();
  if (!answer || answer.status >= 500) answer = await send();
  if (answer?.status === 200) {
    const body = answer.body as { signature?: unknown; unclear?: unknown } | null;
    if (typeof body?.signature === 'string') return body.unclear === true ? { kind: 'unclear', signature: body.signature } : { kind: 'sent', signature: body.signature };
    return { kind: 'unclear', signature };
  }
  // The server said nothing clear about bytes already signed: they may be on their way, so the chain is asked.
  if (!answer || answer.status >= 500) return { kind: 'unclear', signature };
  return { kind: 'refused', ...refusedOf(answer) };
}

export type Landed = 'landed' | 'failed' | 'unknown';

/** The chain's word on a sent move: asked every `everyMs` until it is known or `forMs` has passed. */
export async function followPari(deps: FlowDeps, signature: string, forMs = 90_000, everyMs = 2_500): Promise<Landed> {
  const until = deps.now() + forMs;
  const query = new URLSearchParams({ signature, provider: 'pm-amm' });
  let last: Landed = 'unknown';
  while (deps.now() <= until) {
    const answer = await call(deps, `${STATUS_API}?${query}`, { method: 'GET', headers: { accept: 'application/json' } });
    const chain = answer?.status === 200 ? (answer.body as { chain?: unknown } | null)?.chain : null;
    if (chain === 'landed' || chain === 'failed') return chain;
    if (chain === 'unknown') last = 'unknown';
    await deps.sleep(everyMs);
  }
  return last;
}
