/**
 * One call of Ryntra's relay to Helius, without Next (`app/api/v1/privacy/[network]/[target]/[[...path]]/route.ts` is
 * its door): the route names the served network and its key, this decides and forwards. Its deps — the upstream fetch,
 * the Guard store, the instance's limiter, the gate and the clock — come in, so the whole call is tested as it runs.
 *
 * In order, and nothing reaches Helius or the store before every check:
 * 1. a browser call from this site (`sameSite`), within the instance's own floor (`limiter`); on strict networks an IPv6
 *    address counts by its /64 — one machine holds a whole /64;
 * 2. `session` — the page's relay session token (`relay-session.server.ts`), handed out here; on strict networks only to
 *    a browser that has proved a wallet with its own signature (`walletProof`), and the token names that wallet: no proof — 401, a session store that does not answer — 503. Or, by `POST`, to a private link that
 *    proves itself with its own key: a challenge, then a session that names the link and opens the read of
 *    that one link (`relay-link.ts`) — each challenge spent once, sessions counted per link and per address;
 * 3. a path the relay serves (`upstreamUrl`) with its method;
 * 4. strict networks (mainnet, `strictRelay`): a live session token — a proven wallet's, or a link's — or 401;
 * 5. strict networks: under `spr`, the SDK's own routes only (`sprRouteRefusal`), or 404;
 * 6. the body: its size (on strict networks `strictBodyCap`), and for RPC the rules — the open ones on devnet
 *    (`rpcAllowed`), the strict ones on mainnet (`relay-strict.ts`: one call, the ring's transactions, accounts and
 *    programs only); on strict networks the body that goes on is the one rebuilt from what was checked, an RPC call's or
 *    an indexer query's, never the bytes as they came; a link's session besides only the read of its link, or 403;
 * 7. strict networks, a transaction about to be sent: the rules before money (`relay-gate.ts`) — the gate's
 *    list held against the session's wallet and every account the transaction names, the pause of deposits; a refusal
 *    names its rule in `RELAY_REFUSAL_HEADER`;
 * 8. the shared limit (`relay-limit.server.ts`): counted only now, so a refused call writes no row — on strict networks
 *    against the address and the session's wallet (or its link), a proof besides against the prover's own ceiling, a
 *    signature looked up in the chain's history besides against the history's own; no count — 503;
 * 9. strict networks: the network's own ceiling for the day and the billing cycle, and before it the caller's own share
 *    of the day (`relay-budget.server.ts`; a link's session against a count of its own) — past it 429 with
 *    `RELAY_BUDGET`, and the call is taken back from its caller's minutes;
 * 10. Helius; on strict networks an account read's answer goes back only when every account in it is the ring's.
 *
 * It builds nothing and signs nothing; no body is logged or kept.
 */

import type { WalletProofRead } from '../account/wallet-session.ts';
import type { GuardStore } from '../guard/store.ts';
import { clientIp, rateLimitHeaders, type FixedWindowLimiter, type RateLimitDecision } from '../http-control.ts';
import { networkOf } from '../vault/identity.ts';
import type { PrivateNetwork } from './network.ts';
import { MAX_ANSWER_BYTES, MAX_BODY_BYTES, RELAY_INTENT_HEADER, RELAY_REFUSAL_HEADER, RELAY_SESSION_HEADER, passInHeaders, passOutHeaders, rpcAllowed, sameSite, strictRelay, upstreamUrl } from './relay.ts';
import { consumeRelayBudget, type BudgetSignal, type RelayBudget } from './relay-budget.server.ts';
import { NO_GATE_ANSWER, callsPool, gateParties, linkTake, ownWayBack, relayGateRefusal, type RelayGateState } from './relay-gate.ts';
import { RELAY_LIMIT, consumeRelayQuotas, relayBuckets, releaseRelayQuota, spendOnce, type RelayBucket } from './relay-limit.server.ts';
import { LINK_RELAY_LIMIT, LINK_SESSION_LIMIT, linkCallRefusal, linkRouteRefusal } from './relay-link.ts';
import { answerAllowed, historyLookups, isProofCall, sentTransaction, sprRouteRefusal, strictBodyCap, strictIndexerBody, strictRpcCheck, transactionVerdict } from './relay-strict.ts';
import {
  LINK_CHALLENGE_TTL_MS,
  isLinkSession,
  issueLinkChallenge,
  issueLinkSession,
  issueRelaySession,
  relaySessionWallet,
  verifyLinkProof,
  verifyLinkSession,
  verifyRelaySession,
} from './relay-session.server.ts';
import { readTransaction } from './relay-tx.ts';

export type RelayDeps = Readonly<{
  fetch: typeof fetch;
  /** The Guard store; a store that cannot be had is a refusal (503), never a pass. */
  store: () => GuardStore;
  /** The instance's floor in front of the shared count. */
  limiter: FixedWindowLimiter;
  now: () => number;
  /**
   * The wallet this browser proved to Ryntra with the wallet's own signature (`readWalletProofFrom` in `lib/session.ts`:
   * the sign-in or a separate proof, never a link alone). Asked only when a strict network hands out a session.
   */
  walletProof: (request: Request) => Promise<WalletProofRead>;
  /**
   * The rules before money, asked on strict networks before a transaction is sent: the pause, the list's age
   * and a mark for each address. One that throws or answers null is no answer — nothing is clear then.
   */
  gate: (addresses: readonly string[]) => Promise<RelayGateState | null>;
  /** The network's ceilings; the defaults when absent (`relay-budget.server.ts`). */
  budget?: RelayBudget;
  /** Where a ceiling's signal goes — 70 %, 90 %, spent: the server's log. */
  signal?: (signal: BudgetSignal) => void;
}>;

export type RelayCall = Readonly<{ network: PrivateNetwork; key: string; target: string; path: readonly string[] }>;

const NO_STORE = { 'cache-control': 'no-store' } as const;

function empty(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...NO_STORE, ...headers } });
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...NO_STORE, ...headers } });
}

const refusedNoStore = () => empty(503, { 'retry-after': '30' });

/**
 * The page's session. Where the relay is open (devnet) it is handed out as before and never asked for. Where it is strict,
 * only to a proven wallet: the token names it and lives no longer than its proof.
 */
async function session(request: Request, call: RelayCall, deps: RelayDeps, address: string): Promise<Response> {
  const { network, key } = call;
  const nowMs = deps.now();
  if (!strictRelay(network)) return json(issueRelaySession({ key, network, address, nowMs }));
  const read = await deps.walletProof(request).catch((): WalletProofRead => ({ status: 'unavailable' }));
  if (read.status === 'unavailable') return refusedNoStore();
  const proof = read.status === 'ok' && read.proof.chain === 'solana' && read.proof.via !== 'link' ? read.proof : null;
  const untilMs = proof ? Date.parse(proof.expiresAt) : NaN;
  if (!proof || !(untilMs > nowMs)) return json({ error: 'PROVE_WALLET' }, 401);
  try {
    return json(issueRelaySession({ key, network, address, nowMs, wallet: proof.address, untilMs }));
  } catch {
    return json({ error: 'PROVE_WALLET' }, 401);
  }
}

/** The most a link's question carries: its address, the challenge and the signature. */
const LINK_BODY_BYTES = 1_024;
const LINK_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * A private link's own session, on strict networks: `POST { link }` — a challenge for that link, signed by the
 * server for this caller; `POST { link, challenge, signature }` — the session, when the link's key signed that challenge.
 * A challenge is spent once; sessions are counted per link and per caller's address, in the shared store.
 */
async function linkSession(request: Request, call: RelayCall, deps: RelayDeps, address: string): Promise<Response> {
  const { network, key } = call;
  if (Number(request.headers.get('content-length') ?? 0) > LINK_BODY_BYTES) return empty(413);
  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return empty(400);
  }
  if (bytes.byteLength > LINK_BODY_BYTES) return empty(413);
  const body = parseJson(bytes);
  const fields = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as { link?: unknown; challenge?: unknown; signature?: unknown };
  const link = typeof fields.link === 'string' && LINK_ADDRESS.test(fields.link) ? fields.link : null;
  if (!link) return empty(400);
  const nowMs = deps.now();
  if (fields.challenge === undefined && fields.signature === undefined) return json(issueLinkChallenge({ key, network, address, nowMs, link }));
  const proof = verifyLinkProof({ challenge: fields.challenge, signature: fields.signature, link, key, network, address, nowMs });
  if (!proof.ok) return json({ error: 'LINK_PROOF' }, 401);
  let store: GuardStore;
  try {
    store = deps.store();
  } catch {
    return refusedNoStore();
  }
  const rate = await consumeRelayQuotas(store, {
    network,
    nowMs,
    buckets: [
      { subject: `link-session:link:${link}`, limit: LINK_SESSION_LIMIT.link },
      { subject: `link-session:address:${address}`, limit: LINK_SESSION_LIMIT.address },
    ],
  });
  if (rate.kind !== 'counted') return refusedNoStore();
  if (!rate.decision.allowed) return empty(429, rateLimitHeaders(rate.decision));
  // The challenge goes once: the same signed challenge sent again opens nothing.
  const once = await spendOnce(store, { network, subject: `link-nonce:${proof.nonce}`, untilMs: proof.issuedMs + LINK_CHALLENGE_TTL_MS });
  if (once === 'unavailable') return refusedNoStore();
  if (once === 'again') return json({ error: 'LINK_PROOF' }, 401);
  return json(issueLinkSession({ key, network, address, nowMs, link }));
}

/** A JSON-RPC refusal, as the SDK reads one: the call's own id when it was one call. `refusal` — the relay's own rule, named in its header. */
function rpcRefusal(body: unknown, message: string, refusal?: string): Response {
  const id = !Array.isArray(body) && typeof body === 'object' && body !== null ? ((body as { id?: unknown }).id ?? null) : null;
  return json({ jsonrpc: '2.0', id, error: { code: -32601, message } }, 200, refusal ? { [RELAY_REFUSAL_HEADER]: refusal } : {});
}

/** The shared count against every bucket of the call; its refusal is the relay's refusal. */
async function sharedLimit(store: GuardStore, network: PrivateNetwork, buckets: readonly RelayBucket[], nowMs: number, local: RateLimitDecision): Promise<RateLimitDecision | null> {
  const answer = await consumeRelayQuotas(store, { network, buckets, nowMs });
  if (answer.kind === 'counted') return answer.decision;
  if (answer.kind === 'local') return local;
  return null;
}

/** A call the network's ceiling refused never reached Helius: it goes back from every count of its caller's. */
async function giveBack(store: GuardStore, network: PrivateNetwork, buckets: readonly RelayBucket[], nowMs: number): Promise<void> {
  await Promise.all(buckets.map((bucket) => releaseRelayQuota(store, { network, address: bucket.subject, nowMs, weight: bucket.weight })));
}

/** A rebuilt body as the bytes that go. */
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));

function parseJson(bytes: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export async function relayCall(request: Request, call: RelayCall, deps: RelayDeps): Promise<Response> {
  const { network, key, target, path } = call;
  const self = new URL(request.url);
  if (!sameSite(request.headers)) return empty(403);
  const strict = strictRelay(network);
  const ip = clientIp(request.headers);
  // On strict networks an IPv6 address counts by its /64: one machine holds a whole /64, a key per address would hand it
  // a limit per address. Devnet counts as before.
  const address = strict ? networkOf(ip) : ip;
  const local = deps.limiter.consume(address);
  if (!local.allowed) return empty(429, rateLimitHeaders(local));

  if (target === 'session') {
    if (path.length) return empty(404);
    if (request.method === 'GET') return session(request, call, deps, address);
    // A link's own session is asked only where a session is asked for at all.
    if (request.method === 'POST' && strict) return linkSession(request, call, deps, address);
    return empty(405);
  }

  const upstream = upstreamUrl(target, [...path], self.search, key, network);
  if (!upstream) return empty(404);
  if ((target === 'rpc' && request.method !== 'POST') || (target === 'policy' && request.method !== 'GET')) return empty(405);
  const token = request.headers.get(RELAY_SESSION_HEADER);
  /* The link a link's session names; null — a wallet's session. Told by the token's kind, checked by that kind's own rules. */
  let link: string | null = null;
  if (strict) {
    if (isLinkSession(token)) {
      link = verifyLinkSession({ token, key, network, address, nowMs: deps.now() });
      if (link === null) return empty(401);
    } else if (verifyRelaySession({ token, key, network, address, nowMs: deps.now(), proven: true }) !== 'ok') {
      return empty(401);
    }
  }
  /* The proven wallet of the session — never a link's address: a link's session names no wallet. */
  const wallet = strict && link === null ? relaySessionWallet(token) : null;
  // A link's session never reaches the prover or a route read by GET: refused before any body is read.
  if (link !== null && linkRouteRefusal(request.method, target, path)) return empty(403, { [RELAY_REFUSAL_HEADER]: 'LINK_READ_ONLY' });
  // Under `spr`, the SDK's own routes only: nothing else Helius serves there is reached with Ryntra's key.
  if (strict && target === 'spr' && sprRouteRefusal(request.method, path, self.search)) return empty(404);

  let body: ArrayBuffer | undefined;
  /* On strict networks, the body that goes on: rebuilt from what was checked, so Helius reads what the relay read. */
  let forward: Uint8Array<ArrayBuffer> | undefined;
  let parsed: unknown = null;
  let calls: readonly unknown[] | null = null;
  if (request.method === 'POST') {
    const cap = strict ? strictBodyCap(target, path) : MAX_BODY_BYTES;
    // The size is checked before the body is read, and again after (a body may come without a length).
    if (Number(request.headers.get('content-length') ?? 0) > cap) return empty(413);
    try {
      body = await request.arrayBuffer();
    } catch {
      return empty(400);
    }
    if (body.byteLength > cap) return empty(413);
    if (target === 'rpc') {
      parsed = parseJson(body);
      if (strict) {
        const check = strictRpcCheck(parsed, wallet);
        if (!check.ok) return rpcRefusal(parsed, 'Not served here.');
        calls = check.calls;
        forward = utf8(check.body);
      } else if (!rpcAllowed(parsed)) {
        return rpcRefusal(parsed, 'Method not served here.');
      }
    } else if (strict && target === 'spr' && path.length === 1) {
      // An indexer query: the SDK's own shape and the method its path names, rebuilt.
      parsed = parseJson(body);
      const query = strictIndexerBody(path[0], parsed);
      if (query === null) return rpcRefusal(parsed, 'Not served here.');
      forward = utf8(query);
    }
  }

  // A link's session reads its own link and nothing else: no proof, no transaction, no other address.
  if (link !== null && linkCallRefusal({ method: request.method, target, path, body: target === 'rpc' ? (calls?.[0] ?? null) : parsed, link })) {
    return empty(403, { [RELAY_REFUSAL_HEADER]: 'LINK_READ_ONLY' });
  }

  // The rules before money, where a changed page cannot step around them: asked before the transaction is
  // counted or sent, against the session's wallet and every account it names.
  const sent = strict && calls ? sentTransaction(calls) : null;
  const sentRead = sent ? readTransaction(sent) : null;
  if (sent) {
    if (!sentRead) return rpcRefusal(parsed, 'Not served here.');
    const state = await deps.gate(gateParties(sentRead, wallet)).catch(() => null);
    // The private balance's own transaction: the ring's, a link's fee top-up — or a route that carries the pool's own
    // instruction beside it (the one-transaction swap), so a deposit never steps around a silent list behind a route.
    const held = relayGateRefusal({ read: sentRead, wallet, state: state ?? NO_GATE_ANSWER, ring: transactionVerdict(sent) !== 'foreign' || callsPool(sentRead) });
    if (held) return rpcRefusal(parsed, 'Held by the rules before money.', held);
  }

  // Counted only now: a call refused above never writes a row in the store. On strict networks against the
  // address and the session's wallet, a proof besides against the prover's own ceiling, and
  // each signature a call looks up in the chain's history besides against the history's own, tighter one; a
  // link's session against its link's own count besides.
  const proof = isProofCall(request.method, target, path);
  const buckets: readonly RelayBucket[] = strict
    ? [...relayBuckets({ address, wallet, proof, history: calls ? historyLookups(calls) : 0 }), ...(link !== null ? [{ subject: `link:${link}`, limit: LINK_RELAY_LIMIT }] : [])]
    : [{ subject: address, limit: RELAY_LIMIT.limit }];
  let store: GuardStore;
  try {
    store = deps.store();
  } catch {
    return refusedNoStore();
  }
  const nowMs = deps.now();
  const rate = await sharedLimit(store, network, buckets, nowMs, local);
  if (!rate) return refusedNoStore();
  if (!rate.allowed) return empty(429, rateLimitHeaders(rate));

  // The network's own ceiling: every call that spends Ryntra's Helius key — the policy file does not.
  // A proven wallet's exit path («Return», stop, taking its own link back) has a dedicated reserve so busy or unverified
  // traffic never blocks exit. For `sendTransaction`, exit is proven from the signed bytes (`ownWayBack`) — a deposit or
  // foreign transfer never unlocks the exit reserve even if it carries the intent header.
  if (strict && target !== 'policy') {
    // A link's session spends its own, smaller count: links never take the reads a wallet needs to bring money back.
    const kind = link !== null ? 'linkReads' : proof ? 'proofs' : 'reads';
    const exitIntent = request.headers.get(RELAY_INTENT_HEADER) === 'exit';
    const exit = wallet !== null && link === null && (sentRead ? ownWayBack(sentRead, wallet) || (exitIntent && linkTake(sentRead, wallet)) : exitIntent);
    const spent = await consumeRelayBudget(store, { network, kind, nowMs, budget: deps.budget, address, wallet, exit, signal: deps.signal });
    if (spent.kind === 'refused' || spent.kind === 'spent') {
      await giveBack(store, network, buckets, nowMs);
      if (spent.kind === 'refused') return refusedNoStore();
      // A proven wallet's way back waits for the next window of its pace — said apart, so the page says «in a few minutes».
      return empty(429, { 'retry-after': String(Math.min(spent.retryAfterSeconds, 3_600)), [RELAY_REFUSAL_HEADER]: spent.window === 'pace' ? 'RELAY_PACE' : 'RELAY_BUDGET' });
    }
  }

  const outgoing = passInHeaders(request.headers);
  if (forward !== undefined) outgoing.set('content-type', 'application/json');
  const answer = await deps.fetch(upstream, { method: request.method, headers: outgoing, body: forward ?? body, cache: 'no-store', signal: AbortSignal.timeout(55_000) }).catch(() => null);
  if (!answer) return empty(502);
  const headers = passOutHeaders(answer.headers);
  for (const [name, value] of Object.entries(rateLimitHeaders(rate))) headers.set(name, value);
  if (Number(answer.headers.get('content-length') ?? 0) > MAX_ANSWER_BYTES) return empty(502);
  let bytes: ArrayBuffer;
  try {
    bytes = await answer.arrayBuffer();
  } catch {
    // The answer broke off on its way (a reset, the timeout): Helius gave nothing whole to hand back.
    return empty(502);
  }
  if (bytes.byteLength > MAX_ANSWER_BYTES) return empty(502);
  if (calls && !answerAllowed(calls, new Uint8Array(bytes))) return rpcRefusal(parsed, 'Account not served here.');
  return new Response(bytes, { status: answer.status, headers });
}
