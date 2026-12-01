/**
 * A private link's own relay session — what it is asked with and what it opens. Pure: the page's keeper
 * (`relay-keeper.ts`) and the relay (`relay-handler.server.ts`) both read these rules.
 *
 * Why. A person who opens `/private/claim#k=…` may never have signed in to Ryntra, and the mainnet relay answers nothing
 * without a session of a proven wallet — so the page could not even say what the link holds. The link's seed
 * is itself an Ed25519 key (the one-time ring wallet of `flows.ts`), so the link can prove itself: the relay hands the
 * page a challenge, the link's key signs it, and the relay gives a session that names the link's address.
 *
 * What that session opens — the reads a page makes of this one link, and nothing else:
 * - the indexer's list reads by tag, only when the tags asked include the link's own address (every output of the default
 *   ring is tagged by its owner's address, and the SDK's sync asks by it), and the two follow-ups a sync makes for what
 *   it found — by nullifier (a handful at a time) and by signature. The relay cannot tell whose nullifier or signature a
 *   follow-up names: these are public records, counted like every call, and a wallet's session reads the same;
 * - `getUserRecords` for one owner — whether a wallet takes private payments, public registry data;
 * - `getBalance` of the link's own address and `getSlot`;
 * - the prover's signed policy file.
 * No proof, no transaction, no simulation, no account read, no other address's balance: taking the money needs a proven
 * wallet's session, where the gate's list is held against that wallet (`relay-gate.ts`). A link's key is free to make,
 * like a wallet — so a link session is counted against its caller's address like any other, against the link's own
 * tighter count, and against the network's ceiling (`relay-budget.server.ts`); it can spend nothing a proven wallet's
 * session could not, and less.
 *
 * The signed text is the page's own: a fixed first line, then the relay's challenge — only base64url characters and
 * dots. It starts with a letter, so the bytes are never a Solana transaction message (a legacy message opens with its
 * signature count, a versioned one with a byte above 127), and the link's key signs nothing else for the relay.
 */

/** The first line of the text a link's key signs for the relay. */
export const LINK_PROOF_DOMAIN = 'ryntra/privacy-relay/link/v1';

/** A challenge as the relay writes it and the page signs it: base64url and dots, never a line break. */
export const LINK_CHALLENGE = /^[A-Za-z0-9._-]{16,300}$/;

/** The bytes the link's key signs: the domain's line, then the challenge. */
export function linkProofMessage(challenge: string): Uint8Array {
  return new TextEncoder().encode(`${LINK_PROOF_DOMAIN}\n${challenge}`);
}

/** Calls a link session may make per minute, on top of its caller's own count: a read of one link takes a dozen. */
export const LINK_RELAY_LIMIT = 90;
/** Sessions one link is given per minute, and one caller's address. */
export const LINK_SESSION_LIMIT = Object.freeze({ link: 6, address: 12 });

/** The indexer's list reads a sync opens with: asked by tag, and the tags must hold the link's address. */
const TAG_READS: ReadonlySet<string> = new Set(['getEncryptedUtxosByTags', 'getShieldedTransactionsByTags']);
/** The follow-ups a sync makes for what it found. */
const FOLLOW_UPS: ReadonlySet<string> = new Set(['getShieldedTransactionsByNullifiers', 'getShieldedTransactionsBySignature']);
/** The most tags one read carries: the SDK asks by the owner's address and its view tags. */
export const LINK_MAX_TAGS = 8;
/** The most nullifiers one follow-up names: a link holds a note or two. */
export const LINK_MAX_NULLIFIERS = 64;

/**
 * Why a link's session does not take this route at all — told from the method and the path alone, before any body is
 * read; null — the body decides (`linkCallRefusal`). A proof's two megabytes are never read for a session that proves nothing.
 */
export function linkRouteRefusal(method: string, target: string, path: readonly string[]): string | null {
  if (target === 'policy') return method === 'GET' && path.length === 0 ? null : 'route';
  if (target === 'rpc') return method === 'POST' && path.length === 0 ? null : 'route';
  return target === 'spr' && method === 'POST' && path.length === 1 ? null : 'route';
}

type Fields = Readonly<Record<string, unknown>>;

const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});

/**
 * Why a call is not one a link's session makes; null — it passes. `body` — the call as the strict rules already checked
 * and rebuilt it (`strictRpcCheck`, `strictIndexerBody`): this narrows it further, to the read of the link `link`.
 */
export function linkCallRefusal(
  input: Readonly<{ method: string; target: string; path: readonly string[]; body: unknown; link: string }>,
): string | null {
  const { method, target, path, link } = input;
  if (target === 'policy') return method === 'GET' && path.length === 0 ? null : 'route';
  const call = fieldsOf(input.body);
  if (target === 'rpc') {
    if (method !== 'POST' || path.length) return 'route';
    const params = Array.isArray(call.params) ? call.params : [];
    if (call.method === 'getSlot') return null;
    if (call.method === 'getBalance') return params[0] === link ? null : 'address';
    return 'method';
  }
  if (target !== 'spr' || method !== 'POST' || path.length !== 1) return 'route';
  const name = path[0];
  if (call.method !== name) return 'method';
  const params = fieldsOf(call.params);
  if (TAG_READS.has(name)) {
    const tags = params.tags;
    if (!Array.isArray(tags) || tags.length === 0 || tags.length > LINK_MAX_TAGS) return 'tags';
    return tags.includes(link) ? null : 'tags';
  }
  if (name === 'getShieldedTransactionsByNullifiers') return Array.isArray(params.nullifiers) && params.nullifiers.length <= LINK_MAX_NULLIFIERS ? null : 'nullifiers';
  if (FOLLOW_UPS.has(name)) return null;
  if (name === 'getUserRecords') return Array.isArray(params.owners) && params.owners.length === 1 ? null : 'owners';
  return 'method';
}
