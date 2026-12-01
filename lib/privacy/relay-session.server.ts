/**
 * The relay's page session: a short-lived token the server signs and the page's SDK client carries on every
 * relay call (`sdk.client.ts`, header `RELAY_SESSION_HEADER`). On mainnet the relay answers nothing without a valid one
 * (`relay-handler.server.ts`); devnet does not ask for it, as before.
 *
 * **A proven wallet's only.** Where the relay is strict, a session is handed out only to a browser that has
 * proved a wallet to Ryntra with that wallet's own signature (`readWalletProofFrom`: its sign-in, or a separate proof —
 * never a wallet merely linked to an account). The token names that wallet, is signed over it, and lives no longer than
 * the proof itself; a token that names no wallet opens nothing there (`unproven`).
 *
 * The token names its network, the moment it runs out and its wallet (`-` where none was asked: devnet), carries a random
 * nonce, and is signed with HMAC-SHA256 over those and the caller's address. A token taken from one address does not open
 * the relay from another, one taken for one network does not open the other, and one past its time opens nothing. The
 * address itself is not in the token.
 *
 * The signing secret is derived from the network's relay key (`relay-key.server.ts`), so no new secret or variable is
 * needed: it never leaves the server, every instance derives the same one, and a new key ends every session.
 *
 * **A private link's own session.** A page that opens a link holds the link's key and, often, no proven wallet.
 * It asks for a challenge naming the link's address (`issueLinkChallenge`: signed by the server over the caller's address,
 * a minute to live), has the link's key sign it (`relay-link.ts`, `linkProofMessage`) and trades both for a session that
 * names the link (`issueLinkSession`). That session is another kind of token (`rl1`, its own secret): it never reads as a
 * wallet's session, and the relay serves it the read of that one link only (`linkCallRefusal`).
 */

import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';

import type { PrivateNetwork } from './network.ts';
import { LINK_CHALLENGE, linkProofMessage } from './relay-link.ts';
import { base58 } from './relay-tx.ts';

/** How long a session lives at most; the page asks for the next one a minute before. */
export const RELAY_SESSION_TTL_MS = 10 * 60_000;
/** The clock difference between instances a token's time may carry. */
const SKEW_MS = 60_000;
const VERSION = 'rs2';
const MAC = /^[A-Za-z0-9_-]{43}$/;
const NONCE = /^[A-Za-z0-9_-]{16}$/;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** The wallet field of a session no wallet was asked for. */
const NO_WALLET = '-';

export type RelaySession = Readonly<{ token: string; ttlMs: number }>;
export type RelaySessionVerdict = 'ok' | 'missing' | 'malformed' | 'network' | 'expired' | 'forged' | 'unproven';

function secretOf(key: string, network: PrivateNetwork): Buffer {
  return createHmac('sha256', key).update(`ryntra/privacy-relay/session/v1/${network}`).digest();
}

function macOf(key: string, network: PrivateNetwork, body: string, address: string): string {
  return createHmac('sha256', secretOf(key, network)).update(`${body}|${address}`).digest('base64url');
}

/**
 * A new session for `address` on `network`, signed with that network's relay key. `wallet` — the proven wallet it is
 * handed to; `untilMs` — when that proof runs out: the session never outlives it.
 */
export function issueRelaySession(
  input: Readonly<{ key: string; network: PrivateNetwork; address: string; nowMs: number; wallet?: string | null; untilMs?: number }>,
): RelaySession {
  const { key, network, address, nowMs } = input;
  const wallet = input.wallet ?? null;
  if (!key) throw new Error('relay key missing');
  if (wallet !== null && !WALLET.test(wallet)) throw new Error('relay session wallet unreadable');
  const until = input.untilMs;
  const expires = typeof until === 'number' && Number.isFinite(until) ? Math.min(nowMs + RELAY_SESSION_TTL_MS, Math.floor(until)) : nowMs + RELAY_SESSION_TTL_MS;
  if (expires <= nowMs) throw new Error('relay session proof run out');
  const body = `${VERSION}.${network}.${expires}.${wallet ?? NO_WALLET}.${randomBytes(12).toString('base64url')}`;
  return { token: `${body}.${macOf(key, network, body, address)}`, ttlMs: expires - nowMs };
}

/**
 * Whether `token` is a live session of `address` on `network`. `proven` — the network asks for a proven wallet's
 * session: a token that names none is `unproven`, even when the server signed it.
 */
export function verifyRelaySession(
  input: Readonly<{ token: string | null | undefined; key: string; network: PrivateNetwork; address: string; nowMs: number; proven?: boolean }>,
): RelaySessionVerdict {
  const { token, key, network, address, nowMs } = input;
  if (!token) return 'missing';
  if (!key || token.length > 200) return 'malformed';
  const parts = token.split('.');
  if (parts.length !== 6) return 'malformed';
  const [version, named, expiresText, wallet, nonce, mac] = parts;
  if (version !== VERSION || !/^\d{1,16}$/.test(expiresText) || (wallet !== NO_WALLET && !WALLET.test(wallet)) || !NONCE.test(nonce) || !MAC.test(mac)) return 'malformed';
  if (named !== network) return 'network';
  const expected = Buffer.from(macOf(key, network, parts.slice(0, 5).join('.'), address));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'forged';
  const expires = Number(expiresText);
  if (expires <= nowMs || expires > nowMs + RELAY_SESSION_TTL_MS + SKEW_MS) return 'expired';
  if (input.proven === true && wallet === NO_WALLET) return 'unproven';
  return 'ok';
}

/**
 * The wallet a session names — read only after `verifyRelaySession` said `ok`, so the name is the server's own: the
 * mainnet relay counts its calls against that wallet as well as against the address. Null — a
 * session that names none (devnet's) or no session.
 */
export function relaySessionWallet(token: string | null | undefined): string | null {
  const parts = token?.split('.') ?? [];
  // Only a wallet's session names a wallet: a link's session (`rl1`) names a link in that place, never a wallet.
  if (parts[0] !== VERSION) return null;
  const wallet = parts[3];
  return wallet !== undefined && wallet !== NO_WALLET && WALLET.test(wallet) ? wallet : null;
}

/* ---------------- a private link's own session ---------------- */

/** How long a link's challenge lives: the page signs it at once. A minute at most — its one-time mark is kept that long. */
export const LINK_CHALLENGE_TTL_MS = 60_000;
const CHALLENGE_VERSION = 'lc1';
const LINK_VERSION = 'rl1';
const EXPIRES = /^\d{1,16}$/;
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{86}$/;

function linkMac(key: string, network: PrivateNetwork, purpose: 'challenge' | 'session', body: string, address: string): string {
  const secret = createHmac('sha256', key).update(`ryntra/privacy-relay/link-${purpose}/v1/${network}`).digest();
  return createHmac('sha256', secret).update(`${body}|${address}`).digest('base64url');
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** A base58 address as its 32 bytes; null when it is not one. */
export function addressBytes(text: string): Uint8Array | null {
  if (!WALLET.test(text)) return null;
  let value = 0n;
  for (const char of text) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  // One way of writing an address: extra leading `1`s would name the same key twice, each with counts of its own.
  return value === 0n && base58(out) === text ? out : null;
}

/**
 * The encodings of the curve's points of small order (libsodium's own list, the sign bit aside). A signature «by» one of
 * them can be made without any key, so such an address proves nothing and is never a link.
 */
const SMALL_ORDER: ReadonlySet<string> = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
]);

function smallOrder(key: Uint8Array): boolean {
  const plain = Uint8Array.from(key);
  plain[31] &= 0x7f;
  return SMALL_ORDER.has(Buffer.from(plain).toString('hex'));
}

/** The fixed head of an Ed25519 public key in SPKI form; the 32 key bytes follow. */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/** Whether `signature` is `address`'s Ed25519 signature of `message`. Never throws. */
export function signedBy(address: string, message: Uint8Array, signature: Uint8Array): boolean {
  const key = addressBytes(address);
  if (!key || signature.length !== 64 || smallOrder(key)) return false;
  try {
    return verify(null, message, createPublicKey({ key: Buffer.concat([ED25519_SPKI, key]), format: 'der', type: 'spki' }), signature);
  } catch {
    return false;
  }
}

export type LinkChallenge = Readonly<{ challenge: string; ttlMs: number }>;

/** A challenge for the link `link`, asked from `address` on `network`: what the link's key signs to be given a session. */
export function issueLinkChallenge(input: Readonly<{ key: string; network: PrivateNetwork; address: string; nowMs: number; link: string }>): LinkChallenge {
  const { key, network, address, nowMs, link } = input;
  if (!key) throw new Error('relay key missing');
  if (!WALLET.test(link)) throw new Error('relay link unreadable');
  const body = `${CHALLENGE_VERSION}.${network}.${nowMs + LINK_CHALLENGE_TTL_MS}.${link}.${randomBytes(12).toString('base64url')}`;
  return { challenge: `${body}.${linkMac(key, network, 'challenge', body, address)}`, ttlMs: LINK_CHALLENGE_TTL_MS };
}

export type LinkProofVerdict =
  /** `nonce` — the challenge's own, to be spent once; `issuedMs` — when it was written. */
  | Readonly<{ ok: true; link: string; nonce: string; issuedMs: number }>
  | Readonly<{ ok: false; why: 'malformed' | 'network' | 'forged' | 'expired' | 'link' | 'signature' }>;

/**
 * Whether a challenge is the server's own for this caller and this link, still alive, and signed by the link's key.
 * Whether it was spent before is the caller's to ask (`spendOnce`, `relay-limit.server.ts`).
 */
export function verifyLinkProof(
  input: Readonly<{ challenge: unknown; signature: unknown; link: unknown; key: string; network: PrivateNetwork; address: string; nowMs: number }>,
): LinkProofVerdict {
  const { challenge, signature, link, key, network, address, nowMs } = input;
  if (typeof challenge !== 'string' || typeof signature !== 'string' || typeof link !== 'string' || !key) return { ok: false, why: 'malformed' };
  if (!LINK_CHALLENGE.test(challenge) || !SIGNATURE_TEXT.test(signature)) return { ok: false, why: 'malformed' };
  const parts = challenge.split('.');
  if (parts.length !== 6) return { ok: false, why: 'malformed' };
  const [version, named, expiresText, about, nonce, mac] = parts;
  if (version !== CHALLENGE_VERSION || !EXPIRES.test(expiresText) || !WALLET.test(about) || !NONCE.test(nonce) || !MAC.test(mac)) return { ok: false, why: 'malformed' };
  if (named !== network) return { ok: false, why: 'network' };
  const expected = Buffer.from(linkMac(key, network, 'challenge', parts.slice(0, 5).join('.'), address));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, why: 'forged' };
  const expires = Number(expiresText);
  if (expires <= nowMs || expires > nowMs + LINK_CHALLENGE_TTL_MS + SKEW_MS) return { ok: false, why: 'expired' };
  if (about !== link) return { ok: false, why: 'link' };
  if (!signedBy(link, linkProofMessage(challenge), new Uint8Array(Buffer.from(signature, 'base64url')))) return { ok: false, why: 'signature' };
  return { ok: true, link, nonce, issuedMs: expires - LINK_CHALLENGE_TTL_MS };
}

/** A session for the link `link`, asked from `address`: the read of that one link, for as long as any session lives. */
export function issueLinkSession(input: Readonly<{ key: string; network: PrivateNetwork; address: string; nowMs: number; link: string }>): RelaySession {
  const { key, network, address, nowMs, link } = input;
  if (!key) throw new Error('relay key missing');
  if (!WALLET.test(link)) throw new Error('relay link unreadable');
  const body = `${LINK_VERSION}.${network}.${nowMs + RELAY_SESSION_TTL_MS}.${link}.${randomBytes(12).toString('base64url')}`;
  return { token: `${body}.${linkMac(key, network, 'session', body, address)}`, ttlMs: RELAY_SESSION_TTL_MS };
}

/** Whether a token reads as a link's session — by its kind alone; whether it is a live one is `verifyLinkSession`'s to say. */
export function isLinkSession(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.startsWith(`${LINK_VERSION}.`);
}

/** The link a live link session of `address` on `network` names; null — the token is not one, in any way. */
export function verifyLinkSession(
  input: Readonly<{ token: string | null | undefined; key: string; network: PrivateNetwork; address: string; nowMs: number }>,
): string | null {
  const { token, key, network, address, nowMs } = input;
  if (!token || !key || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 6) return null;
  const [version, named, expiresText, link, nonce, mac] = parts;
  if (version !== LINK_VERSION || named !== network || !EXPIRES.test(expiresText) || !WALLET.test(link) || !NONCE.test(nonce) || !MAC.test(mac)) return null;
  const expected = Buffer.from(linkMac(key, network, 'session', parts.slice(0, 5).join('.'), address));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const expires = Number(expiresText);
  if (expires <= nowMs || expires > nowMs + RELAY_SESSION_TTL_MS + SKEW_MS) return null;
  return link;
}
