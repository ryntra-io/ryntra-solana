import 'server-only';
import { noteJupiterResponse } from '@/lib/solana/jupiter-budget';
import { resolveJupiterCatalogEndpoint } from '@/lib/solana/quotes';
import { createSolanaRpcHandle, withRpcDiscipline } from '@/lib/solana/rpc';
import { EMPTY_ROW, rowFromPool, rowFromSanctum, type LstFeed, type LstRow } from './feed';
import { epochsPerYear, LSTS, parseJupiterLstTokens, type Lst } from './lst';
import { decodeStakePool } from './stake-pool';

/**
 * The SOL Staking yield feed, read on the server (CSP keeps the page on its own origin): the two core SPL stake pools
 * from the chain itself, Infinity from Sanctum's public figures, plus verified LSTs discovered from Jupiter's `lst` tag
 * priced through Sanctum's live figures. Kept two minutes for every visitor; a failed upstream read falls back cleanly
 * to what answered — never an old figure called fresh and never an unverified token admitted.
 */

const SANCTUM = 'https://extra-api.sanctum.so/v1';
const SANCTUM_MS = 6_000;
const SANCTUM_BATCH = 20;
const JUPITER_PRO_LST = 'https://api.jup.ag/tokens/v2/tag?query=lst';
const JUPITER_LITE_LST = 'https://lite-api.jup.ag/tokens/v2/tag?query=lst';
const JUPITER_MS = 6_000;
const JUPITER_MAX_BYTES = 512 * 1024;
const JUPITER_LST_LIMIT = 40;
const TTL_MS = 120_000;

let cache: Readonly<{ at: number; value: LstFeed }> | null = null;
let inflight: Promise<LstFeed> | null = null;

async function sanctum(path: string): Promise<unknown> {
  const response = await fetch(`${SANCTUM}${path}`, { signal: AbortSignal.timeout(SANCTUM_MS), headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  return response.json();
}

async function fetchVerifiedJupiterLsts(): Promise<Lst[]> {
  const endpoint = resolveJupiterCatalogEndpoint();
  const url = endpoint.tier === 'pro' ? JUPITER_PRO_LST : JUPITER_LITE_LST;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (endpoint.apiKey) headers['x-api-key'] = endpoint.apiKey;
  const response = await fetch(url, { signal: AbortSignal.timeout(JUPITER_MS), headers, cache: 'no-store' });
  noteJupiterResponse(response.headers);
  if (!response.ok) return [];
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > JUPITER_MAX_BYTES) return [];
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > JUPITER_MAX_BYTES) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  return parseJupiterLstTokens(json, JUPITER_LST_LIMIT);
}

async function readSanctumBatch(lsts: readonly Lst[]): Promise<LstRow[]> {
  if (lsts.length === 0) return [];
  const chunks: Lst[][] = [];
  for (let at = 0; at < lsts.length; at += SANCTUM_BATCH) chunks.push(lsts.slice(at, at + SANCTUM_BATCH));
  const out: LstRow[] = [];
  for (const chunk of chunks) {
    const query = chunk.map((lst) => `lst=${encodeURIComponent(lst.mint)}`).join('&');
    const [apys, values] = await Promise.allSettled([sanctum(`/apy/latest?${query}`), sanctum(`/sol-value/current?${query}`)]);
    const apyBody = apys.status === 'fulfilled' ? (apys.value as { apys?: unknown }).apys : null;
    const valueBody = values.status === 'fulfilled' ? (values.value as { solValues?: unknown }).solValues : null;
    if (!apyBody && !valueBody) continue;
    for (const lst of chunk) {
      const row = rowFromSanctum(lst.id, lst.mint, lst.decimals, apyBody, valueBody, { mint: lst.mint, symbol: lst.symbol, maker: lst.maker, verified: true, fallbackKey: lst.symbol });
      if (row.rate !== null) out.push(row);
    }
  }
  return out;
}

async function readChain(): Promise<Readonly<{ pools: Map<string, Uint8Array>; epoch: bigint | null; slotsPerEpoch: number | null; slotMs: number | null }>> {
  const handle = createSolanaRpcHandle({ network: 'mainnet' });
  const pools = LSTS.flatMap((lst) => (lst.source.kind === 'stake-pool' ? [lst.source.pool] : []));
  const [accounts, info, samples] = await Promise.allSettled([
    withRpcDiscipline(handle, (abortSignal) => handle.rpc.getMultipleAccounts(pools as never, { encoding: 'base64' }).send({ abortSignal })),
    withRpcDiscipline(handle, (abortSignal) => handle.rpc.getEpochInfo().send({ abortSignal })),
    withRpcDiscipline(handle, (abortSignal) => handle.rpc.getRecentPerformanceSamples(30).send({ abortSignal })),
  ]);
  const read = new Map<string, Uint8Array>();
  if (accounts.status === 'fulfilled') {
    accounts.value.value.forEach((account, index) => {
      const data = account?.data as unknown as readonly [string, string] | undefined;
      if (data?.[0]) read.set(pools[index]!, new Uint8Array(Buffer.from(data[0], 'base64')));
    });
  }
  let slotMs: number | null = null;
  if (samples.status === 'fulfilled') {
    let slots = 0;
    let seconds = 0;
    for (const sample of samples.value) {
      slots += Number(sample.numSlots);
      seconds += Number(sample.samplePeriodSecs);
    }
    slotMs = slots > 0 ? (seconds * 1000) / slots : null;
  }
  return {
    pools: read,
    epoch: info.status === 'fulfilled' ? BigInt(info.value.epoch) : null,
    slotsPerEpoch: info.status === 'fulfilled' ? Number(info.value.slotsInEpoch) : null,
    slotMs,
  };
}

async function build(): Promise<LstFeed> {
  const sanctumLsts = LSTS.filter((lst) => lst.source.kind === 'sanctum');
  const query = sanctumLsts.map((lst) => `lst=${encodeURIComponent(lst.symbol)}`).join('&');
  const [chain, apys, values, discovered] = await Promise.allSettled([
    readChain(),
    sanctum(`/apy/latest?${query}`),
    sanctum(`/sol-value/current?${query}`),
    fetchVerifiedJupiterLsts(),
  ]);
  const c = chain.status === 'fulfilled' ? chain.value : null;
  const perYear = c && c.slotsPerEpoch !== null ? epochsPerYear(c.slotsPerEpoch, c.slotMs) : null;
  const core: LstRow[] = LSTS.map((lst) => {
    if (lst.source.kind === 'stake-pool') {
      const bytes = c?.pools.get(lst.source.pool);
      return rowFromPool(lst.id, lst.mint, bytes ? decodeStakePool(bytes) : null, c?.epoch ?? null, perYear);
    }
    const apyBody = apys.status === 'fulfilled' ? (apys.value as { apys?: unknown }).apys : null;
    const valueBody = values.status === 'fulfilled' ? (values.value as { solValues?: unknown }).solValues : null;
    return apyBody || valueBody ? rowFromSanctum(lst.id, lst.symbol, lst.decimals, apyBody, valueBody) : EMPTY_ROW(lst.id);
  });
  const extra = discovered.status === 'fulfilled' ? await readSanctumBatch(discovered.value).catch(() => []) : [];
  return { lsts: [...core, ...extra], epochsPerYear: perYear, at: new Date().toISOString() };
}

export function readLstFeed(): Promise<LstFeed> {
  if (cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.value);
  if (inflight) return inflight;
  inflight = build()
    .then((value) => {
      // A read with no figure at all is not kept: the next visitor asks again.
      if (value.lsts.some((row) => row.rate !== null)) cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
