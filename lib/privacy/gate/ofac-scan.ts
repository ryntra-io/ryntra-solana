/**
 * The SDN file of OFAC, read for Solana addresses — the parts the snapshot script (`scripts/privacy/ofac-sol.mjs`) and
 * the server's own read (`ofac.ts`) share: the reading of the file, the hosts it may come from, and its `Digest`. No
 * snapshot is imported here, so the script can write one from nothing.
 */

import { ADDRESS } from './core.ts';

/** The whole SDN list, as OFAC's Sanctions List Service publishes it (a redirect to the Treasury's own storage). */
export const OFAC_SDN_URL = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML';

/** The most a read may carry: the file is about 30 MB today. */
export const OFAC_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The hosts the file may come from: OFAC's service and the Treasury's storage it redirects to (seen 27.11.2026), and
 * the Treasury's own domain. A redirect anywhere else is not followed.
 */
export const OFAC_HOSTS: ReadonlySet<string> = new Set([
  'sanctionslistservice.ofac.treas.gov',
  'wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com',
]);
const MAX_REDIRECTS = 3;

/** An id type that reads like a currency address of a name this reader does not know (counted, never read). */
const ODD_TYPE = /digital|currency|crypto|wallet|solana/i;
/** A currency ticker we do not read that still names Solana. */
const ODD_TICKER = /SOL|SPL/;

/** The `idType` of a digital-currency address, and the tickers whose addresses may be Solana ones. */
const CURRENCY_ID = 'digital currency address - ';
const SOLANA_TICKERS: ReadonlySet<string> = new Set(['SOL', 'USDC', 'USDT']);
/** One entry is a few kilobytes; text that long without an entry's end is not the list. */
const MAX_PENDING_CHARS = 8 * 1024 * 1024;

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** How many bytes a base58 text stands for; `null` when it is not base58. */
export function base58Length(text: string): number | null {
  let n = 0n;
  for (const char of text) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  let bytes = 0;
  for (; n > 0n; n >>= 8n) bytes += 1;
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros += 1;
  return bytes + zeros;
}

/** A Solana address: base58 of exactly 32 bytes. */
export function isSolanaAddress(text: string): boolean {
  return ADDRESS.test(text) && base58Length(text) === 32;
}

/** Characters no address holds: spaces of any kind, soft hyphens, zero-width and direction marks. */
const INVISIBLE = /[\s­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** An element's text as XML means it: a CDATA wrapper opened, character references and the five entities read. */
function textOf(xml: string): string {
  return xml
    .replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (all, dec, hex, name) => {
      if (name) return NAMED[name];
      const code = dec ? Number(dec) : Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
}

/** An address as written in the file, with what cannot be part of it taken out. */
export function addressOf(raw: string): string {
  return textOf(raw).replace(INVISIBLE, '');
}

/** An `idType` as written: references read, invisible marks out, runs of spaces as one. */
function typeOf(raw: string): string {
  return textOf(raw)
    .replace(/[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What one pass over the SDN file found. */
export type SdnScan = Readonly<{
  /** The list's publication date, `YYYY-MM-DD`; `null` — the file did not say. */
  published: string | null;
  /** The record count the file states. */
  records: number | null;
  /** The entries actually in it. */
  entries: number;
  /** Digital-currency addresses of any kind. */
  currencyIds: number;
  /** Solana addresses, each once, in the file's order. */
  addresses: readonly string[];
  /** The file's own end, `</sdnList>`, was read: a body cut short never is. */
  closed: boolean;
  /** Ids whose type reads like a currency address but is not one this reader knows — a renamed `idType`, counted for the log. */
  oddTypes: number;
  /** Entries marked SOL that do not read as a Solana address even cleaned — counted and reported, never used. */
  rejected: readonly string[];
}>;

/** Text that cannot be the SDN list: no entry ends within megabytes. */
export class NotSdnList extends Error {
  constructor() {
    super('not the SDN list');
  }
}

function dateOf(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[1]}-${m[2]}`;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * A pass over the SDN file as it arrives, piece by piece: only whole entries are read, so a tag cut between two
 * pieces is never misread, and nothing but the pending entry is held.
 */
export function sdnScanner() {
  let pending = '';
  let published: string | null = null;
  let records: number | null = null;
  let entries = 0;
  let currencyIds = 0;
  let closed = false;
  let oddTypes = 0;
  const addresses = new Set<string>();
  const rejected: string[] = [];

  const read = (text: string): void => {
    if (published === null) {
      const m = /<Publish_Date>([^<]*)<\/Publish_Date>/.exec(text);
      if (m) published = dateOf(m[1]);
    }
    if (records === null) {
      const m = /<Record_Count>\s*(\d{1,9})\s*<\/Record_Count>/.exec(text);
      if (m) records = Number(m[1]);
    }
    entries += text.match(/<sdnEntry>/g)?.length ?? 0;
    if (text.includes('</sdnList>')) closed = true;
    for (const [, id] of text.matchAll(/<id>([\s\S]*?)<\/id>/g)) {
      const type = typeOf(/<idType>([\s\S]*?)<\/idType>/.exec(id)?.[1] ?? '');
      if (!type.toLowerCase().startsWith(CURRENCY_ID)) {
        if (ODD_TYPE.test(type)) oddTypes += 1;
        continue;
      }
      currencyIds += 1;
      const ticker = type.slice(CURRENCY_ID.length).replace(INVISIBLE, '').toUpperCase();
      const address = addressOf(/<idNumber>([\s\S]*?)<\/idNumber>/.exec(id)?.[1] ?? '');
      if (!SOLANA_TICKERS.has(ticker)) {
        // A ticker we do not read that names Solana, or carries a Solana-shaped address (a renamed «SOL»): counted for
        // the log, never read as a mark.
        if (ODD_TICKER.test(ticker) || isSolanaAddress(address)) oddTypes += 1;
        continue;
      }
      if (isSolanaAddress(address)) addresses.add(address);
      else if (ticker === 'SOL') rejected.push(address);
    }
  };

  return {
    push(text: string): void {
      pending += text;
      const cut = pending.lastIndexOf('</sdnEntry>');
      if (cut >= 0) {
        const end = cut + '</sdnEntry>'.length;
        read(pending.slice(0, end));
        pending = pending.slice(end);
      }
      if (pending.length > MAX_PENDING_CHARS) throw new NotSdnList();
    },
    end(): SdnScan {
      read(pending);
      pending = '';
      return { published, records, entries, currencyIds, addresses: [...addresses], rejected: [...rejected], closed, oddTypes };
    },
  };
}

/** The whole file at once. */
export function scanSdn(xml: string): SdnScan {
  const scanner = sdnScanner();
  scanner.push(xml);
  return scanner.end();
}

/**
 * Whether a scan adds up: the file states its date and its record count, holds exactly that many entries, and carries
 * digital-currency addresses at all. Anything else is a broken or foreign file, not an empty list.
 */
export function scanAddsUp(scan: SdnScan): boolean {
  return Boolean(scan.closed && scan.published && scan.records && scan.entries === scan.records && scan.currencyIds > 0);
}

/**
 * Why a scan is no list: `not_sdn` — it does not add up; `no_solana` — it does, but holds no Solana address. The list
 * holds Solana addresses today, so a file without one is a changed format (a renamed `idType`), not an empty list.
 * `null` — a list.
 */
export function scanFault(scan: SdnScan): 'not_sdn' | 'no_solana' | null {
  if (!scanAddsUp(scan)) return 'not_sdn';
  if (!scan.addresses.length) return 'no_solana';
  return null;
}

/** A sha-256 in hex from a digest header: OFAC's `sha-256<hex>`, RFC 3230 `sha-256=<b64>`, RFC 9530 `sha-256=:<b64>:`. */
export function digestOf(header: string | null | undefined): string | null {
  const m = /sha-256\s*[=:]*\s*([0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)/i.exec(header ?? '');
  if (!m) return null;
  if (m[1].length === 64) return m[1].toLowerCase();
  return [...atob(m[1])].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

/** The digest a response states for its own body, under any of the header's names. */
export function digestIn(headers: Headers): string | null {
  return digestOf(headers.get('repr-digest')) ?? digestOf(headers.get('content-digest')) ?? digestOf(headers.get('digest'));
}

/** Whether a URL is one the file may be read from: https on a Treasury host, nothing else in the authority. */
export function treasuryUrl(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return OFAC_HOSTS.has(url.hostname) || url.hostname.endsWith('.treas.gov');
}

/** A promise that gives up when the signal does, even if the work under it does not listen. */
export function raced<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    run.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    run.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}

export type SdnFetch =
  | Readonly<{ ok: true; response: Response; digest: string | null }>
  | Readonly<{ ok: false; reason: 'host' | 'redirects' | 'http'; status: number; host?: string }>;

/**
 * The file's response, redirects followed by hand and only to Treasury hosts. `digest` — the sha-256 the response
 * carrying the body states for it, when it states one (OFAC's GET does not today: its `Digest` is on HEAD only).
 */
export async function fetchSdn(url: string, init: Readonly<{ signal: AbortSignal; fetchImpl?: typeof fetch }>): Promise<SdnFetch> {
  const fetchImpl = init.fetchImpl ?? fetch;
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return { ok: false, reason: 'host', status: 0 };
  }
  for (let hop = 0; ; hop += 1) {
    if (!treasuryUrl(at)) return { ok: false, reason: 'host', status: 0, host: at.hostname };
    const response = await raced(fetchImpl(at.href, { signal: init.signal, cache: 'no-store', redirect: 'manual', headers: { 'accept-encoding': 'identity' } }), init.signal);
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      void response.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) return { ok: false, reason: 'redirects', status: response.status };
      try {
        at = new URL(location, at);
      } catch {
        return { ok: false, reason: 'host', status: response.status };
      }
      continue;
    }
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: 'http', status: response.status };
    }
    return { ok: true, response, digest: digestIn(response.headers) };
  }
}
