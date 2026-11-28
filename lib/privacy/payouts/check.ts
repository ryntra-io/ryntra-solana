/**
 * A payout list checked before anything is signed: who each line pays, how much in the coin's smallest units, and what
 * stands in the way. Pure: what the person's own record knows (contacts from earlier payouts and the address book),
 * which `.skr` names the engine found and which recipients have a private balance are handed in — the screen reads
 * them; nothing here asks the network.
 *
 * Who a line pays is read the way «Send» reads «To» (`terminal/money/private/send-view.ts`): an address; a
 * `.skr` name only once the engine said where it points now; a `.sol` name is not one the engine reads; a name of the
 * person's own — their address book first, then whom they paid before. An address that copies the edges of
 * one they paid (`lookalikeOf`) waits for their word, as «Send» waits.
 *
 * What a line can say:
 * - stops the payout until mended or removed: no such person (`who`), a broken address (`address`), a `.sol` name
 *   (`solName`), a `.skr` name being looked up (`finding`), held by nobody (`noName`) or not answered (`unchecked`), no
 *   amount or one finer than the coin has (`amount`), a coin the private balance does not pay in (`coin`), another coin
 *   than the list's (`mixed` — one payout, one coin), the person's own wallet (`self`), too little for a link or an open
 *   payment to land (`small`), an address that looks like one paid before and is not it, until the person says it is
 *   the one (`lookalike`), a name beside an address the name does not stand for — a `.skr` name the engine points
 *   elsewhere, or a contact of another address (`nameMismatch`), a coin other than SOL to someone without a private
 *   balance (`onlyPrivate`);
 * - asks to look again, pays as it is: the same recipient twice (`duplicate`);
 * - only says: an address never paid before, once the person has paid anyone (`new`); no private balance — the
 *   payment goes by a link or in the open (`noPrivate`).
 */

import { lookalikeOf, skrNameOf } from '../../solana/skr-name.ts';
import { LINK_MIN_LAMPORTS, RING_SOL } from '../network.ts';
import { PAY_COINS, type PayCoin, type PayRow } from './list.ts';

export type Issue =
  | 'who'
  | 'address'
  | 'solName'
  | 'finding'
  | 'noName'
  | 'unchecked'
  | 'amount'
  | 'coin'
  | 'mixed'
  | 'self'
  | 'small'
  | 'lookalike'
  | 'nameMismatch'
  | 'duplicate'
  | 'new'
  | 'noPrivate'
  | 'onlyPrivate';

const STOPS: ReadonlySet<Issue> = new Set(['who', 'address', 'solName', 'finding', 'noName', 'unchecked', 'amount', 'coin', 'mixed', 'self', 'small', 'lookalike', 'nameMismatch', 'onlyPrivate']);
const ASKS: ReadonlySet<Issue> = new Set(['duplicate']);

export type Weight = 'stop' | 'ask' | 'note';

export function weightOf(issue: Issue): Weight {
  return STOPS.has(issue) ? 'stop' : ASKS.has(issue) ? 'ask' : 'note';
}

/** How a payment reaches its person: privately; a link they open; or to their wallet in the open, amount seen. */
export type Route = 'private' | 'link' | 'open';

/** For people without a private balance, the person chooses once for all of them. */
export type NoPrivateWay = 'link' | 'open';

export type CheckedRow = PayRow &
  Readonly<{
    /** Stable while the list stands: the line and what it says. */
    id: string;
    /** The address the payment goes to — written, or found by name in the person's own record. */
    address: string | null;
    /** The amount in the coin's smallest units. */
    units: bigint | null;
    issues: readonly Issue[];
    /** Null until it is known whether the recipient has a private balance. */
    route: Route | null;
  }>;

/* ---------------- addresses ---------------- */

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58 to bytes; null when a character is not base58. */
function fromBase58(text: string): Uint8Array | null {
  let value = 0n;
  for (const c of text) {
    const digit = B58.indexOf(c);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const c of text) {
    if (c !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** A Solana address: base58 of exactly 32 bytes. */
export function isAddress(text: string | null | undefined): text is string {
  if (!text || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  return fromBase58(text)?.length === 32;
}

/* ---------------- amounts ---------------- */

export function coinOf(symbol: string, coins: readonly PayCoin[] = PAY_COINS): PayCoin | null {
  return coins.find((c) => c.symbol === symbol.toUpperCase()) ?? null;
}

/** «1200.5» in a coin of `decimals` places as its smallest units; null when it is not a positive amount the coin can hold. */
export function unitsOf(text: string | null, decimals: number): bigint | null {
  if (!text) return null;
  const plain = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const [whole, frac = ''] = plain.split('.');
  if (frac.replace(/0+$/, '').length > decimals) return null;
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac.slice(0, decimals) || '0').padEnd(decimals, '0'));
  return units > 0n ? units : null;
}

/** Smallest units as the coin's text, nothing rounded away: 0.05, 1200.5. */
export function unitsText(units: bigint, decimals: number): string {
  const sign = units < 0n ? '-' : '';
  const abs = units < 0n ? -units : units;
  const base = 10n ** BigInt(decimals);
  const frac = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${sign}${abs / base}${frac ? `.${frac}` : ''}`;
}

/* ---------------- the check ---------------- */

/** Names and addresses the person knows: «Oleh» → the address (or the `.skr` name) Oleh stands for. */
export type Contacts = ReadonlyMap<string, string>;

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/^@/, '');

/** What the engine said of a `.skr` name (`lib/solana/skr.client.ts`); missing — being asked. */
export type NameRead = Readonly<{ state: 'FOUND'; address: string }> | Readonly<{ state: 'NOT_FOUND' }> | Readonly<{ state: 'UNAVAILABLE' }>;

const SOL_NAME = /^[^\s]+\.sol$/i;
const HANDLE_NAME = /^@?[^\s]+\.(sol|skr)$/i;
/** Characters a name can hide in: zero-width, joiners, soft hyphen, marks of direction. */
const HIDDEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff]/gu;
/** Does this read as a `.sol` / `.skr` name to a person — whatever letters or hidden characters it is written in? */
const looksLikeHandle = (said: string) => /\.\s*(sol|skr)$/iu.test(said.replace(HIDDEN, '').normalize('NFKC').trim());

/**
 * Contacts as one map: the address book first (the person named these on purpose), then the names of earlier payouts
 * that the book does not hold.
 */
export function contactsFrom(book: readonly Readonly<{ name: string; to: string }>[], paid: Contacts): Map<string, string> {
  // A `.sol` / `.skr` name in an earlier payout's line is not a contact: `.sol` is never read, `.skr` is asked anew.
  const out = new Map([...paid].filter(([name]) => !HANDLE_NAME.test(name.trim())));
  for (const contact of book) out.set(nameKey(contact.name), contact.to.trim());
  return out;
}

/** The `.skr` names a list needs the engine to look up: written on a line, or behind a contact's name. */
export function namesToFind(rows: readonly PayRow[], contacts: Contacts): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    if (!row.name) continue;
    // A `.skr` name beside an address is asked too — written, or behind a contact: the line pays only if it points there now.
    const skr = skrNameOf(row.name) ?? skrNameOf(contacts.get(nameKey(row.name)) ?? '');
    if (skr) out.add(skr);
  }
  return [...out];
}

/**
 * The coin a list pays in: the first line's coin the private balance pays in. One payout, one coin — the ring's transfer
 * carries one coin, and the fee is taken in it; lines in another are said (`mixed`).
 */
export function listCoin(rows: readonly PayRow[], coins: readonly PayCoin[] = PAY_COINS): PayCoin | null {
  for (const row of rows) {
    const coin = coins.find((c) => c.symbol === row.coin.toUpperCase());
    if (coin) return coin;
  }
  return null;
}

export type CheckInput = Readonly<{
  rows: readonly PayRow[];
  /** The paying wallet: a line paying it is refused. */
  owner: string | null;
  contacts: Contacts;
  /** Addresses the person paid before (a contact's address, or any earlier payout's). */
  paid: ReadonlySet<string>;
  /** Has the address a private balance? Missing — not read yet. */
  registered: ReadonlyMap<string, boolean>;
  /** How people without a private balance are paid. */
  way: NoPrivateWay;
  /** The coins the private balance pays in now; SOL when not handed in. */
  coins?: readonly PayCoin[];
  /** What the engine said of each `.skr` name, by the name. */
  names?: ReadonlyMap<string, NameRead>;
  /** Look-alike addresses the person said are the ones they meant. */
  accepted?: ReadonlySet<string>;
}>;

type Who = Readonly<{ address: string | null; issue: Issue | null }>;

/** Who a line pays, as «Send» reads «To». */
function whoOf(row: PayRow, contacts: Contacts, names: ReadonlyMap<string, NameRead>): Who {
  if (row.to) {
    if (!isAddress(row.to)) return { address: null, issue: 'address' };
    // A name beside an address must stand for that address: a file may say «alice.skr» or «Oleh» and carry another
    // wallet. A `.skr` name — once the engine said where it points now; a contact — its own address.
    const said = row.name?.trim() ?? '';
    const named = said ? (contacts.get(nameKey(said)) ?? null) : null;
    const skr = said ? (skrNameOf(said) ?? (named ? skrNameOf(named) : null)) : null;
    if (skr) {
      const read = names.get(skr);
      if (!read) return { address: null, issue: 'finding' };
      if (read.state === 'UNAVAILABLE') return { address: null, issue: 'unchecked' };
      if (read.state === 'NOT_FOUND' || read.address !== row.to) return { address: null, issue: 'nameMismatch' };
      return { address: row.to, issue: null };
    }
    // A name that reads as `.sol` / `.skr` and is not one the engine can read (`.sol`, other letters, hidden marks) is
    // never shown as the recipient of an address it does not stand for.
    if (said && looksLikeHandle(said)) return { address: null, issue: /sol$/i.test(said.replace(HIDDEN, '').trim()) ? 'solName' : 'nameMismatch' };
    if (named !== null && named !== row.to) return { address: null, issue: 'nameMismatch' };
    return { address: row.to, issue: null };
  }
  if (!row.name) return { address: null, issue: 'who' };
  const said = row.name.trim();
  const named = contacts.get(nameKey(said)) ?? null;
  const target = skrNameOf(said) ? said : SOL_NAME.test(said) && !named ? said : named;
  if (target === null) return { address: null, issue: 'who' };
  const skr = skrNameOf(target);
  if (skr) {
    const read = names.get(skr);
    if (!read) return { address: null, issue: 'finding' };
    if (read.state === 'NOT_FOUND') return { address: null, issue: 'noName' };
    if (read.state === 'UNAVAILABLE') return { address: null, issue: 'unchecked' };
    return isAddress(read.address) ? { address: read.address, issue: null } : { address: null, issue: 'unchecked' };
  }
  if (SOL_NAME.test(target)) return { address: null, issue: 'solName' };
  return isAddress(target) ? { address: target, issue: null } : { address: null, issue: 'address' };
}

export function checkList(input: CheckInput): CheckedRow[] {
  const coins = input.coins ?? PAY_COINS;
  const names = input.names ?? new Map<string, NameRead>();
  const accepted = input.accepted ?? new Set<string>();
  const payIn = listCoin(input.rows, coins);
  const known = [...input.paid, ...(input.owner ? [input.owner] : [])];
  const read = input.rows.map((row) => {
    const who = whoOf(row, input.contacts, names);
    const coin = coins.find((c) => c.symbol === row.coin.toUpperCase()) ?? null;
    const units = coin ? unitsOf(row.amount, coin.decimals) : null;
    return { row, who, coin, units, valid: who.address !== null };
  });
  // Only lines that would pay count as the same recipient twice.
  const counted = new Map<string, number>();
  for (const r of read) if (r.valid && r.units !== null) counted.set(r.who.address as string, (counted.get(r.who.address as string) ?? 0) + 1);
  return read.map(({ row, who, coin, units, valid }, i) => {
    const address = who.address;
    const issues: Issue[] = [];
    if (who.issue) issues.push(who.issue);
    if (!coin) issues.push('coin');
    else if (payIn && coin.symbol !== payIn.symbol) issues.push('mixed');
    if (units === null) issues.push('amount');
    if (valid && input.owner && address === input.owner) issues.push('self');
    if (valid && address !== input.owner && !input.paid.has(address as string) && !accepted.has(address as string) && lookalikeOf(known, address as string)) issues.push('lookalike');
    if (valid && units !== null && (counted.get(address as string) ?? 0) > 1) issues.push('duplicate');
    // «New» means something only once the person has paid anyone: on a first payout every address is new.
    if (valid && input.paid.size > 0 && !input.paid.has(address as string)) issues.push('new');
    const has = valid ? input.registered.get(address as string) : undefined;
    let route: Route | null = null;
    if (has === true) route = 'private';
    if (has === false) {
      route = input.way;
      issues.push('noPrivate');
      // A link carries SOL only (the private balance's own links), and an open payment of another coin would have to
      // know its token program: a coin other than SOL goes only to a private balance.
      if (coin && coin.mint !== RING_SOL) issues.push('onlyPrivate');
      // A link or an open payment of SOL lands in a wallet of its own: it must at least cover that wallet's rent.
      if (units !== null && (!coin || coin.mint === RING_SOL) && units < LINK_MIN_LAMPORTS) issues.push('small');
    }
    return { ...row, coin: coin?.symbol ?? row.coin.toUpperCase(), id: `${i}:${row.line}:${address ?? row.name ?? ''}:${row.amount ?? ''}`, address: valid ? address : null, units, issues, route };
  });
}

/** Lines that stop the payout. */
export function stopping(rows: readonly CheckedRow[]): CheckedRow[] {
  return rows.filter((row) => row.issues.some((issue) => weightOf(issue) === 'stop'));
}

/** Addresses the list pays whose private balance is not known yet — the screen reads these. */
export function toRead(rows: readonly CheckedRow[], registered: ReadonlyMap<string, boolean>): string[] {
  return [...new Set(rows.flatMap((row) => (row.address && !registered.has(row.address) ? [row.address] : [])))];
}

/** The total of the list, per coin, of the lines that pay. */
export function totals(rows: readonly CheckedRow[]): ReadonlyMap<string, bigint> {
  const out = new Map<string, bigint>();
  for (const row of rows) if (row.units !== null && !row.issues.some((i) => weightOf(i) === 'stop')) out.set(row.coin, (out.get(row.coin) ?? 0n) + row.units);
  return out;
}
