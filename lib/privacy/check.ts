/**
 * The private balance's keys come from the person's wallet only. Pure rules, the same for the Portfolio block
 * and the wallet check (`/private/check`, owner's hands, on the private balance's network):
 *
 * 1. The key request — the SDK's off-chain message `TSPP/derive/v1` over the wallet's own address. The wallet's
 *    signature over it is the seed of the viewing and nullifier keys: the same wallet gives the same keys on any device,
 *    so nothing has to be kept. A wallet fits only when it signs the exact bytes it was given, the signature is valid,
 *    and two signatures of the same request are the same — otherwise keys made from it would differ every time.
 * 2. The ring's registry holds one record per address and its nullifier key never changes. Before anything is written
 *    the record is read and compared with the keys the wallet gave: the same — this balance opens here; other keys
 *    (another app, such as Solflare Private Mode, or older keys) — nothing is written.
 * 3. A version 1 transaction: does the wallet return it signed, with the message unchanged and a valid signature.
 *
 * Nothing here signs, keeps or prints a secret: functions take bytes and verdicts and give verdicts back.
 */

import { DERIVE_FROM_WALLET, KEYS_WALLETS_HELIUS, PRIVATE_NET, type PrivateNetwork } from './network.ts';

export type Verdict = 'yes' | 'no' | 'unknown';

export function sameBytes(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): Verdict {
  if (!a || !b) return 'unknown';
  return a.length === b.length && a.every((x, i) => x === b[i]) ? 'yes' : 'no';
}

/** `supportedTransactionVersions` as the wallet declares it: 'legacy', 0, 1 → strings; null when it says nothing. */
export function declaredVersions(feature: unknown): readonly string[] | null {
  const list = (feature as { supportedTransactionVersions?: unknown } | undefined)?.supportedTransactionVersions;
  if (!Array.isArray(list)) return null;
  return list.map((v) => String(v));
}

export function signsV1(versions: readonly string[] | null): Verdict {
  if (versions === null) return 'unknown';
  return versions.includes('1') ? 'yes' : 'no';
}

/* ---------------- 1. the key request ---------------- */

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK bundle is loaded at run time and typed here by use. */
type Sdk = any;
type Keys = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The exact bytes the wallet is asked to sign: the SDK's derivation message over the owner's address. */
export function keysRequest(sdk: Sdk, owner: string): Uint8Array {
  return new Uint8Array(sdk.ed25519DerivationMessage(sdk.getAddressEncoder().encode(owner)));
}

/** What the wallet gave for the request; `signedMessage` is null when it did not return the bytes it signed. */
export type KeysAnswer = Readonly<{ signedMessage: Uint8Array | null; signature: Uint8Array }>;

export type KeysFrom = Readonly<{ ok: true; keys: Keys }> | Readonly<{ ok: false; why: 'changed' }>;

/**
 * The private balance's keys from one answer to the key request. The SDK checks the signature against the request and
 * the owner itself (`TRANSACTION_INVALID_DERIVATION_SEED` otherwise); a wallet that returned other bytes (`signedFits`),
 * or signed something else, «changed» the request. The caller zeroes the signature after this.
 */
export function keysFromAnswer(sdk: Sdk, proofService: unknown, owner: string, request: Uint8Array, answer: KeysAnswer): KeysFrom {
  if (signedFits(answer.signedMessage, request, answer.signature) === 'no') return { ok: false, why: 'changed' };
  const seed = new Uint8Array(answer.signature);
  try {
    return { ok: true, keys: sdk.LocalKeys.fromDerivationSeed({ solanaPublicKey: owner, derivationSeed: seed }, proofService) };
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code ?? '');
    if (code.includes('DERIVATION_SEED')) return { ok: false, why: 'changed' };
    throw error;
  } finally {
    seed.fill(0);
  }
}

/**
 * Why a wallet cannot give the keys: no message signing, a changed request, two different signatures, or the wallet
 * itself turns the key request down for a website (`declined`) — not the person's «Cancel».
 */
export type KeysCannot = 'no-sign' | 'changed' | 'differs' | 'declined';

/** One word for a wallet's answers to the key request; null — fits, or not known yet. */
export function keysCannot(facts: Readonly<{ signMessage: boolean; sameBytes: Verdict; valid: Verdict; repeatable: Verdict }>): KeysCannot | null {
  if (!facts.signMessage) return 'no-sign';
  if (facts.sameBytes === 'no' || facts.valid === 'no') return 'changed';
  if (facts.repeatable === 'no') return 'differs';
  return null;
}

/** The wallets the owner's check showed give the keys — named to a person whose wallet cannot (`network.ts`). */
export function walletsThatCan(list: readonly string[] = DERIVE_FROM_WALLET): readonly string[] {
  return [...new Set(list.map((name) => name.trim()).filter(Boolean))];
}

/**
 * The one wallet the band names to a person whose wallet cannot give the keys: the owner's checked wallets
 * first, then the ones Helius named (`KEYS_WALLETS_HELIUS`) — never the wallet the person is on. Null — none to name.
 */
export function walletToSuggest(current: string | null, list: readonly string[] = [...DERIVE_FROM_WALLET, ...KEYS_WALLETS_HELIUS]): string | null {
  const now = current?.trim().toLowerCase() ?? '';
  return walletsThatCan(list).find((name) => name.toLowerCase() !== now) ?? null;
}

/**
 * One signature of the key request through `sign` (the wallet's `solana:signMessage`): the answer; 'no-sign' — the wallet
 * has no message signing (`sign` gave null); 'declined' — the wallet itself will not serve the request (`keysDeclined`).
 * The person's «Cancel», or any refusal the wallets' sources do not name, is thrown as `KEYS_REFUSED` with the wallet's
 * own words — said on the screen as before.
 */
export async function askKeysWith(sign: () => Promise<KeysAnswer | null>): Promise<KeysAnswer | 'no-sign' | 'declined'> {
  let answer: KeysAnswer | null;
  try {
    answer = await sign();
  } catch (error) {
    if (keysDeclined(error)) return 'declined';
    const said = (error as { message?: unknown } | null)?.message;
    const failure = new Error(typeof said === 'string' ? said : String(error)) as Error & { code: string };
    failure.code = 'KEYS_REFUSED';
    throw failure;
  }
  return answer ?? 'no-sign';
}

/**
 * The codes the wallets' own sources give for a request the wallet will not serve, as opposed to the person's «Cancel»
 * (`4001` in Phantom's, Solflare's and Backpack's tables; `-3` «sign request declined» on Mobile Wallet Adapter). Every
 * one is in `WALLETS.md` with its source:
 * - `-32000` Invalid Input — Phantom, Solflare, Backpack; Phantom turns such requests down before any prompt. JSON-RPC
 *   uses `-32000` for any server error too, so it counts only with the words «Invalid Input» (`DECLINED_WORDS`);
 * - `-32601` Method Not Found — the same three tables;
 * - `-2` ERROR_INVALID_PAYLOADS «payloads invalid for signing» — Mobile Wallet Adapter (the Seeker's wallet);
 * - `6160001`, `6160002` — `@wallet-standard/errors`: the wallet or its account does not implement the feature.
 * No wallet documents a code for «this site may not have these keys»; a wallet that turns the request down another way
 * reads as a cancel, as before.
 */
const DECLINED_CODES: ReadonlySet<number> = new Set([-32601, -2, 6160001, 6160002]);
/** The wallets' own words for the same, where a wrapper keeps the words and drops the code (`WALLETS.md`). */
const DECLINED_WORDS: readonly RegExp[] = [/payloads invalid for signing/i, /\bInvalid Input\b/, /\bMethod Not Found\b/i];
/** The person's own «Cancel», by the same sources — never read as the wallet's refusal, whatever the words around it. */
const CANCEL_CODES: ReadonlySet<number> = new Set([4001, -3, 4001000]);

/** The error and what wrappers carry inside it: `cause` (Mobile Wallet Adapter's Wallet Standard), `error` (wallet-adapter). */
function errorChain(error: unknown): readonly unknown[] {
  const chain: unknown[] = [];
  let at: unknown = error;
  for (let depth = 0; depth < 4 && at !== undefined && at !== null && !chain.includes(at); depth += 1) {
    chain.push(at);
    const next = at as { cause?: unknown; error?: unknown };
    at = typeof at === 'object' ? (next.cause ?? next.error) : undefined;
  }
  return chain;
}

function codeOf(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number' && Number.isFinite(code)) return code;
  if (typeof code === 'string' && /^-?\d+$/.test(code)) return Number(code);
  return null;
}

/**
 * Whether a wallet's refusal of the key request was the wallet's own, not the person's «Cancel». Only what
 * the wallets' own sources name counts (`docs/research/ryntra-private-2026-11-27/WALLETS.md`); anything else is the
 * person's cancel, said as before. The error is read for its code, name and message only — never kept or logged.
 */
export function keysDeclined(error: unknown): boolean {
  const chain = errorChain(error);
  const codes = chain.map(codeOf).filter((code): code is number => code !== null);
  if (codes.some((code) => CANCEL_CODES.has(code))) return false;
  if (codes.some((code) => DECLINED_CODES.has(code))) return true;
  return chain.some((link) => {
    const said = typeof link === 'string' ? link : typeof (link as { message?: unknown } | null)?.message === 'string' ? (link as { message: string }).message : '';
    return DECLINED_WORDS.some((re) => re.test(said));
  });
}

/**
 * Do the bytes the wallet says it signed fit the key request? The request itself — or, on Mobile Wallet Adapter (the
 * Seeker's wallet), the request with the signature after it: its Wallet Standard returns the signed payload whole
 * (`@solana-mobile/wallet-standard-mobile`, `WALLETS.md`). Null bytes say nothing. The signature itself is checked by
 * the SDK against the request either way.
 */
export function signedFits(signedMessage: Uint8Array | null | undefined, request: Uint8Array, signature: Uint8Array): Verdict {
  if (!signedMessage) return 'unknown';
  if (sameBytes(signedMessage, request) === 'yes') return 'yes';
  const whole = signedMessage.length === request.length + signature.length;
  return whole && sameBytes(signedMessage.subarray(0, request.length), request) === 'yes' && sameBytes(signedMessage.subarray(request.length), signature) === 'yes' ? 'yes' : 'no';
}

/* ---------------- 2. the ring's registry ---------------- */

/** The two public keys a registry record holds; each as bytes, or as the SDK's key object (`toBytes()`). */
export type RecordKeys = Readonly<{ nullifierPublicKey: unknown; viewingPublicKey: unknown }>;

export type Registration = 'none' | 'mine' | 'other';

function bytesOf(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  const toBytes = (value as { toBytes?: unknown } | null)?.toBytes;
  if (typeof toBytes === 'function') {
    const out = (toBytes as () => unknown).call(value);
    return out instanceof Uint8Array ? out : null;
  }
  return null;
}

/** The public half of a set of keys, as the registry compares it: nullifier and viewing public keys. */
export function publicOf(keys: Keys): RecordKeys {
  const address = keys.address();
  return { nullifierPublicKey: bytesOf(address.nullifierPublicKey), viewingPublicKey: bytesOf(address.viewingPublicKey) };
}

/**
 * Is this address registered, and with these keys? No record — 'none'; both public keys equal, byte for byte — 'mine';
 * anything else, a key missing included — 'other', and then nothing may be written for this address.
 */
export function recordVerdict(record: RecordKeys | null | undefined, mine: RecordKeys): Registration {
  if (!record) return 'none';
  const pairs = [
    [bytesOf(record.nullifierPublicKey), bytesOf(mine.nullifierPublicKey)],
    [bytesOf(record.viewingPublicKey), bytesOf(mine.viewingPublicKey)],
  ] as const;
  return pairs.every(([a, b]) => a && b && a.length > 0 && sameBytes(a, b) === 'yes') ? 'mine' : 'other';
}

/* ---------------- the block's state ---------------- */

export type PrivatePhase =
  | 'shut' // the flag is closed
  | 'none' // no wallet of the person's own
  | 'loading'
  | 'off' // the address is not registered: «Turn on» takes the keys from the wallet
  | 'locked' // registered; the wallet's keys are not in this tab yet: «Open», one signature
  | 'cannot' // this wallet does not give the keys
  | 'elsewhere' // registered with other keys: nothing is written here
  | 'ready'
  | 'failed';

/** Where the open balance's keys come from: the wallet's signature (memory only) or an older sealed copy. */
export type KeysFromWhere = 'wallet' | 'copy';

export type PhaseFacts = Readonly<{
  open: boolean;
  owner: string | null;
  /** The registry record: being read, unreadable, absent or present. */
  record: 'reading' | 'failed' | 'none' | 'some';
  /** The verdict for keys this tab holds from the wallet; null — none held. */
  inTab: Registration | null;
  /** The verdict for older keys sealed in this browser; null — none. */
  sealed: Registration | null;
  /** The wallet's last answer to the key request said it cannot. */
  cannot: KeysCannot | null;
}>;

/** The block's state from what is known, and where the keys of an open balance come from. */
export function phaseOf(facts: PhaseFacts): Readonly<{ phase: PrivatePhase; keys: KeysFromWhere | null }> {
  const at = (phase: PrivatePhase, keys: KeysFromWhere | null = null) => ({ phase, keys });
  if (!facts.open) return at('shut');
  if (!facts.owner) return at('none');
  if (facts.record === 'reading') return at('loading');
  if (facts.record === 'failed') return at('failed');
  if (facts.record === 'none') return at(facts.cannot ? 'cannot' : 'off');
  if (facts.inTab === 'mine') return at('ready', 'wallet');
  if (facts.sealed === 'mine') return at('ready', 'copy');
  if (facts.inTab === 'other') return at('elsewhere');
  if (facts.cannot) return at('cannot');
  return at('locked');
}

/* ---------------- the wallet check's report ---------------- */

export type CheckReport = Readonly<{
  wallet: string;
  address: string | null;
  device: 'phone' | 'desktop';
  versions: readonly string[] | null;
  signMessage: boolean;
  /** The wallet gives the keys through `tspp:deriveSeed` — asked first where it has it. */
  deriveSeed?: boolean;
  /**
   * The key request, asked twice. `refused` — what the wallet said when it did not sign; `declined` — that refusal was
   * the wallet's own, not the person's «Cancel» (`keysDeclined`).
   */
  keys: Readonly<{ sameBytes: Verdict; valid: Verdict; repeatable: Verdict; refused: string | null; declined?: boolean }>;
  v1: Readonly<{ signed: Verdict; messageKept: Verdict; valid: Verdict; landed: string | null; refused: string | null }>;
  /**
   * The registry record for this address against the wallet's keys; 'unread' — not checked yet; 'locked' — a record is
   * there, and the wallet gave no keys to compare it with.
   */
  registry: Registration | 'unread' | 'failed' | 'locked';
}>;

/** A phone or a computer, from the browser's own words — for the owner's matrix only. */
export function deviceOf(userAgent: string): 'phone' | 'desktop' {
  return /Mobi|Android|iPhone|iPad|Seeker|Saga/i.test(userAgent) ? 'phone' : 'desktop';
}

export type CheckLine = 'yes' | 'no' | 'refused' | 'unasked';

/** Check 1: does the wallet give the private balance's keys? */
export function keysLine(report: CheckReport): Readonly<{ line: CheckLine; why: KeysCannot | null }> {
  const why = keysCannot({ ...report.keys, signMessage: report.signMessage || Boolean(report.deriveSeed) });
  if (why) return { line: 'no', why };
  if (report.keys.refused && report.keys.declined) return { line: 'no', why: 'declined' };
  if (report.keys.refused) return { line: 'refused', why: null };
  const { sameBytes: kept, valid, repeatable } = report.keys;
  if (kept !== 'no' && valid === 'yes' && repeatable === 'yes') return { line: 'yes', why: null };
  return { line: 'unasked', why: null };
}

/** Check 2: does the wallet sign the private balance's version 1 transactions? */
export function v1Line(report: CheckReport): Readonly<{ line: CheckLine; why: 'not-declared' | 'changed' | null }> {
  if (report.v1.refused) return { line: 'refused', why: signsV1(report.versions) === 'no' ? 'not-declared' : null };
  if (report.v1.signed === 'unknown') return { line: 'unasked', why: signsV1(report.versions) === 'no' ? 'not-declared' : null };
  if (report.v1.signed === 'yes' && report.v1.messageKept === 'yes' && report.v1.valid === 'yes') return { line: 'yes', why: null };
  return { line: 'no', why: 'changed' };
}

/** May the private balance take its keys from this wallet's signature? Only when every key-request check says yes. */
export function derivationFit(report: CheckReport): Verdict {
  const { line } = keysLine(report);
  return line === 'yes' ? 'yes' : line === 'no' ? 'no' : 'unknown';
}

const REGISTRY_TEXT: Record<CheckReport['registry'], string> = {
  unread: 'not checked',
  failed: 'could not read the registry',
  none: 'not turned on for this address yet',
  mine: 'turned on with the keys this wallet gives — Ryntra opens it',
  other: 'turned on with other keys (another app or older keys) — Ryntra writes nothing',
  locked: 'turned on; the wallet gave no keys to compare — Ryntra writes nothing',
};

/** The network as the report names it, and what its last line says when no v1 transaction was sent there. */
const REPORT_NETWORK: Record<PrivateNetwork, Readonly<{ name: string; where: string; notSent: string }>> = {
  devnet: { name: 'test network', where: 'the test network', notSent: 'not sent' },
  // The check sends nothing on mainnet (`WalletCheckScreen.tsx`): the line says so rather than wait for a landing.
  mainnet: { name: 'mainnet', where: 'mainnet', notSent: 'not sent — the check sends nothing on mainnet' },
};

/**
 * The report as the plain text the owner copies and forwards to the lead: three result lines first, then the facts —
 * one a line, no secret in it (signatures are compared and dropped, never kept). The network is the private balance's
 * own (`PRIVATE_NET`): a report copied on mainnet never says «test network».
 */
export function reportText(report: CheckReport, at: Date, network: PrivateNetwork = PRIVATE_NET): string {
  const net = REPORT_NETWORK[network];
  const keys = keysLine(report);
  const v1 = v1Line(report);
  const keysText = {
    yes: 'yes — same bytes, valid, the same signature twice',
    no: { 'no-sign': 'no — the wallet does not sign messages', changed: 'no — the wallet changed the request', differs: 'no — two signatures differ', declined: 'no — the wallet turns the key request down by itself' }[keys.why ?? 'no-sign'],
    refused: `refused — ${report.keys.refused ?? ''}`.trim(),
    unasked: 'not checked',
  }[keys.line];
  const v1Text = {
    yes: 'yes — signed, message unchanged, valid',
    no: 'no — the wallet changed the transaction',
    refused: `refused — ${report.v1.refused ?? ''}`.trim(),
    unasked: v1.why === 'not-declared' ? 'not checked (version 1 not declared)' : 'not checked',
  }[v1.line];
  const lines = [
    `Ryntra wallet check · ${net.name} · ${at.toISOString()}`,
    `wallet: ${report.wallet} · ${report.device}`,
    `account: ${report.address ?? '—'}`,
    '',
    `1. key request: ${keysText}`,
    `2. v1 transaction: ${v1Text}`,
    `3. already registered: ${REGISTRY_TEXT[report.registry]}`,
    '',
    `signTransaction versions: ${report.versions ? report.versions.join(', ') : 'not declared'}`,
    `signs v1: ${signsV1(report.versions)}`,
    `signMessage: ${report.signMessage ? 'yes' : 'no'}`,
    `tspp:deriveSeed: ${report.deriveSeed ? 'yes' : 'no'}`,
    `key request returned byte for byte: ${report.keys.sameBytes}`,
    `key request signature valid: ${report.keys.valid}`,
    `two key request signatures equal: ${report.keys.repeatable}`,
    `keys from the wallet's signature: ${derivationFit(report)}`,
    `v1 signed: ${report.v1.signed}`,
    `v1 message unchanged: ${report.v1.messageKept}`,
    `v1 signature valid: ${report.v1.valid}`,
    `v1 landed on ${net.where}: ${report.v1.landed ?? net.notSent}`,
  ];
  return lines.join('\n');
}
