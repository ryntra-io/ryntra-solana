import type { LaunchBuildResponse, LaunchMetadataResponse, LaunchStockPairBuildResponse } from '../../../lib/api/v1/contract.ts';
import { signFreshBytes } from '../../../lib/solana/sign-fresh.ts';
import { wordsNow } from '../i18n/dict.ts';
import type { ConfigCheck } from './config-check.ts';
import type { Answer, LaunchEngine, Network } from './engine.ts';
import type { CreationChecker, LaunchFields, Phase, Signer } from './flow.ts';
import { cityLaunchOpen } from './gate.ts';
import { FIELDS_REFUSED, launchRequest, metadataBody, onlyTheLaunch } from './prepare.ts';
import { BUILD_AGED, BUILD_UNEXPECTED, CITY_CLOSED, STOCK_HALF_WAY, WALLET_REFUSED } from './refusal.ts';
import { REFUSAL_WORDS } from './words.ts';

/**
 * «Paired with a stock» from the city, start to end, on the engine's own routes:
 *
 * 1. the picture and the words go to the engine's store, as for any launch;
 * 2. **the pair** — the engine builds a config made for this one launch in the stock the creator picked
 *    (`POST /api/v1/launch/stock-pair/build`): the curve sized in the stock's own units, Meteora's badge of the stock
 *    named in it, Ryntra's partner vault its claimer. The city reads the bytes back (`config-check.ts`), the creator's
 *    wallet signs, and the engine sends it (`POST /api/v1/launch/advanced/config/submit`). The creator pays its rent;
 * 3. **the coin** — an ordinary «Розширений» build that names that config (`POST /api/v1/launch/build`), read back as
 *    every launch is (`create-check.ts`, with the config just made as the one curve it may open), signed, and sent.
 *
 * Two signatures, one after the other: the config must be on the chain before a coin can be built on it. A pair that
 * landed and a coin that did not leave the config the creator's and unused — the next press takes it up (`made`), so
 * a second rent is never asked for the same launch. Nothing here signs, counts or sends by itself.
 */

/** The coin's step stopped after the pair landed: its rent is spent, and the next press launches on the same pair. */
export { STOCK_HALF_WAY };

/** The pair this launch made and has not used: its config and its stock. */
export type StockMade = Readonly<{ config: string; quoteMint: string; creator: string; network: Network }>;

export type ConfigChecker = (args: Readonly<{ wire: string; network: Network; creator: string; config: string; quoteMint: string }>) => ConfigCheck;

export async function runStockPairLaunch(args: Readonly<{
  engine: LaunchEngine;
  signer: Signer;
  fields: LaunchFields;
  network: Network;
  /** The stock the creator picked: its mint. */
  quoteMint: string;
  onPhase: (phase: Phase) => void;
  /** A pair this creator made for this stock and did not use: taken up instead of a new one. */
  made?: StockMade | null;
  /** Told once the pair is on the chain, so a stopped coin is taken up on it. */
  onMade?: (made: StockMade | null) => void;
  stored?: Promise<Answer<LaunchMetadataResponse>> | null;
  now?: () => number;
  ownerWord?: boolean;
  switchOpen?: boolean;
  checkConfig?: ConfigChecker;
  checkCreation?: CreationChecker;
}>): Promise<Phase> {
  const { engine, signer, fields, network, quoteMint, onPhase } = args;
  const now = args.now ?? Date.now;
  const fail = (code: string, message = '', stage: 'before' | 'send' = 'before', token: string | null = null): Phase => {
    const phase: Phase = { step: 'failed', failure: { code, stage, message, token } };
    onPhase(phase);
    return phase;
  };
  if (!cityLaunchOpen(network, args.ownerWord, args.switchOpen)) return fail(CITY_CLOSED);
  if (!engine.stockPairBuild || !engine.configSubmit) return fail(CITY_CLOSED);

  onPhase({ step: 'upload' });
  let ahead = args.stored ? await args.stored : null;
  if (ahead?.ok && (ahead.data.name !== fields.name || ahead.data.symbol !== fields.symbol)) ahead = null;
  if (ahead && !ahead.ok && !FIELDS_REFUSED.has(ahead.code)) ahead = null;
  const stored = ahead ?? (await engine.metadata(metadataBody(fields)));
  if (!stored.ok) return fail(stored.code, stored.message);

  /* ---- 1 · the pair: taken up where this creator made it for this stock, built, read back and signed otherwise. */
  const reuse = args.made && args.made.creator === signer.address && args.made.network === network && args.made.quoteMint === quoteMint ? args.made : null;
  let config = reuse?.config ?? null;
  if (!config) {
    const readConfig = args.checkConfig ?? (await import('./config-check.ts')).checkConfig;
    let again = false;
    const fresh = await signFreshBytes<LaunchStockPairBuildResponse, readonly string[], Extract<Answer<LaunchStockPairBuildResponse>, { ok: false }>>({
      build: async () => {
        onPhase({ step: 'build' });
        const built = await engine.stockPairBuild!({ creator: signer.address, quoteMint });
        if (!built.ok) return built;
        if (built.data.network !== network) return { ok: false, code: BUILD_UNEXPECTED, message: 'The engine built for another network.' };
        if (built.data.quote.mint !== quoteMint) return { ok: false, code: BUILD_UNEXPECTED, message: 'The engine built another pair.' };
        const read = readConfig({ wire: built.data.unsignedWireBase64, network, creator: signer.address, config: built.data.config, quoteMint });
        if (!read.ok) return { ok: false, code: BUILD_UNEXPECTED, message: read.reason };
        return built;
      },
      signableMsOf: (built) => built.signableMs,
      sign: async (built) => {
        onPhase({ step: 'sign', wallet: signer.wallet, costLamports: built.creatorCostLamports, again, stock: { stage: 'PAIR' } });
        const answer = await signer.sign([built.unsignedWireBase64], built.network);
        return answer.ok ? { ok: true, value: answer.signed } : answer;
      },
      onRebuild: (why) => {
        again = why === 'late';
      },
      now,
    });
    if (!fresh.ok) {
      if (fresh.stage === 'build') return fail(fresh.failure.code, fresh.failure.message);
      if (fresh.stage === 'sign') return fail(WALLET_REFUSED, fresh.reason);
      return fail(BUILD_AGED);
    }
    const [signedConfig] = fresh.signed;
    if (fresh.signed.length !== 1 || !signedConfig) return fail(WALLET_REFUSED, wordsNow(REFUSAL_WORDS).otherCount);
    onPhase({ step: 'send', stock: { stage: 'PAIR' } });
    const sent = await engine.configSubmit!({ buildId: fresh.built.buildId, creator: signer.address, signedWireBase64: signedConfig });
    /* The pair's send refused: its fate is the chain's, and no coin is built on a pair that may not be there. */
    if (!sent.ok) return fail(sent.code, sent.message, 'send');
    /* The coin stands only on the config whose bytes were read back and signed: another answer is refused before
       anything more is signed, and never kept for the next press. */
    if (sent.data.config !== fresh.built.config) return fail(BUILD_UNEXPECTED, 'The engine sent another pair than the one read.', 'send');
    config = sent.data.config;
    args.onMade?.({ config, quoteMint, creator: signer.address, network });
  }

  /* ---- 2 · the coin on that pair: an ordinary «Розширений» build naming the config, read back with it as its curve. */
  const pairConfig = config;
  const halfWay = (code: string, message: string): Phase => fail(STOCK_HALF_WAY, `${code}${message ? `: ${message}` : ''}`);
  const created = args.checkCreation ?? (await import('./create-check.ts')).checkCreation;
  const request = { ...launchRequest(signer.address, 'advanced', stored.data.metadataUri), advancedConfig: pairConfig };
  let again = false;
  const fresh = await signFreshBytes<LaunchBuildResponse, readonly string[], Extract<Answer<LaunchBuildResponse>, { ok: false }>>({
    build: async () => {
      onPhase({ step: 'build' });
      const built = await engine.build(request);
      if (!built.ok) return built;
      if (built.data.network !== network) return { ok: false, code: BUILD_UNEXPECTED, message: 'The engine built for another network.' };
      if (!onlyTheLaunch(built.data, network)) return { ok: false, code: BUILD_UNEXPECTED, message: 'The engine built more than the launch.' };
      const coin = { name: stored.data.name, symbol: stored.data.symbol, uri: stored.data.metadataUri };
      const creation = created({ wire: built.data.unsignedWireBase64, network, preset: 'advanced', creator: signer.address, token: built.data.token, payerCoveredLamports: built.data.payerCoveredLamports, coin, config: pairConfig });
      if (!creation.ok) return { ok: false, code: BUILD_UNEXPECTED, message: creation.reason };
      return built;
    },
    signableMsOf: (built) => built.signableMs,
    sign: async (built) => {
      onPhase({ step: 'sign', wallet: signer.wallet, costLamports: built.creatorCostLamports, again, stock: { stage: 'COIN' } });
      const answer = await signer.sign([built.unsignedWireBase64], built.network);
      return answer.ok ? { ok: true, value: answer.signed } : answer;
    },
    onRebuild: (why) => {
      again = why === 'late';
    },
    now,
  });
  if (!fresh.ok) {
    if (fresh.stage === 'build') return halfWay(fresh.failure.code, fresh.failure.message);
    if (fresh.stage === 'sign') return halfWay(WALLET_REFUSED, fresh.reason);
    return halfWay(BUILD_AGED, '');
  }
  const [signed] = fresh.signed;
  if (fresh.signed.length !== 1 || !signed) return halfWay(WALLET_REFUSED, wordsNow(REFUSAL_WORDS).otherCount);

  onPhase({ step: 'send', stock: { stage: 'COIN' } });
  const sent = await engine.submit({ buildId: fresh.built.buildId, creator: signer.address, signedWireBase64: signed, signedLockWireBase64: null });
  if (!sent.ok) return fail(sent.code, sent.message, 'send', fresh.built.token);
  /* The pair is used now: the next coin makes its own. */
  args.onMade?.(null);
  const done: Phase = {
    step: 'done',
    liftoff: {
      token: sent.data.token,
      signature: sent.data.signature,
      state: sent.data.state,
      network,
      name: stored.data.name,
      symbol: stored.data.symbol,
      picture: fields.picture.url,
      creator: signer.address,
      at: now(),
      sharing: null,
    },
  };
  onPhase(done);
  return done;
}
