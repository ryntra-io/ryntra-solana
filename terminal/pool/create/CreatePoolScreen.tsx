'use client';

import { useEffect, useMemo, useState } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { solShort } from '@/city/lib/earn/pier';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { textFromRaw } from '@/lib/earn/model';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Facts, Note, OneLine, Result, iconOf, iconsAfter } from '@/terminal/earn/bits';
import { lineOf } from '@/terminal/earn/PoolTicket';
import { pctText } from '@/terminal/earn/range/model';
import { useRefreshAfter } from '@/terminal/earn/useReads';
import { EARN } from '@/terminal/earn/words';
import { unbroken } from '@/terminal/pool/pool-view';
import { noticeWord } from '@/terminal/pool/two-coin/notice';
import { TWO_COIN } from '@/terminal/pool/two-coin/words';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, AmountField, CoinLogo, Kick, Page, PageHead, Panel, Quiet, QuietLink, Segment } from '@/terminal/ui';
import { FEE_CHOICES, WRAPPED_SOL, coinOf, createChoice, createFigures, startPrice, walletCoins, type CreateCoin, type CreateSide } from './model';
import { CREATE_LOCKED, useCreatePool, type CreateForm } from './store';
import { CREATE_POOL } from './words';
import e from '@/terminal/earn/earn.module.css';
import c from './create.module.css';

/** With a wallet, the exact figures follow the form after this pause, once per choice. */
const AUTO_REVIEW_MS = 450;

/**
 * «Create a pool»: a new Meteora pool of any two coins the wallet holds — a coin launched anywhere included —
 * with the person's first position in it. The two amounts make the start price, the fee is the person's; before the
 * signature what goes in of each coin, the position's deposit that comes back, the pool's accounts that stay with it, the
 * network. One amber action signs exactly the engine's Review, in one approval. `coin` — a coin the page was opened
 * for (`?coin=`), first when the wallet holds it.
 */
export function CreatePoolScreen({ coin }: { coin: string | null }) {
  const t = useWords(CREATE_POOL);
  return (
    <Page data-screen="pool-create">
      <PageHead title={t.title} />
      <ActionBody>
        <Panel tone="hi" pad="l" gap={16} edge label={t.title} className={c.form}>
          <CreateForm coin={coin} />
        </Panel>
      </ActionBody>
    </Page>
  );
}

function useForm(): CreateForm & Readonly<{ coins: readonly CreateCoin[] }> {
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const mintA = useCreatePool((st) => st.mintA);
  const mintB = useCreatePool((st) => st.mintB);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const coins = useMemo(() => walletCoins(holdings), [holdings]);
  return { owner, coins, a: coinOf(coins, mintA), b: coinOf(coins, mintB), solFree: spendable(holdings, WRAPPED_SOL) };
}

function CreateForm({ coin }: { coin: string | null }) {
  const w = useWords(EARN);
  const t = useWords(CREATE_POOL);
  const two = useWords(TWO_COIN);
  const lang = useLang();
  const typed = useCreatePool((st) => st.typed);
  const feeBps = useCreatePool((st) => st.feeBps);
  const phase = useCreatePool((st) => st.phase);
  const reviewed = useCreatePool((st) => st.reviewed);
  const reserve = useCreatePool((st) => st.reserve);
  const notice = useCreatePool((st) => st.notice);
  const outcome = useCreatePool((st) => st.outcome);
  const connection = useWallet((st) => st.connection);
  const form = useForm();
  const { owner, coins, a, b, solFree } = form;
  const [open, setOpen] = useState<CreateSide | null>(null);
  const choice = useMemo(() => createChoice(owner, a, b, typed, feeBps, solFree, reserve ?? undefined), [owner, a, b, typed, feeBps, solFree, reserve]);
  const shown = reviewed && choice.key && reviewed.key === choice.key ? reviewed : null;
  const figures = shown && a && b ? createFigures(shown.review, a, b) : null;

  // The coin the page was opened for stands first, once the wallet shows it.
  useEffect(() => {
    if (coin && coins.some((one) => one.mint === coin) && !useCreatePool.getState().mintA) useCreatePool.getState().pickA(coin);
  }, [coin, coins]);
  // The exact figures of what is on the form, while the person reads it.
  useEffect(() => {
    if (!connection || !choice.key || phase !== 'idle' || notice || shown) return;
    const timer = setTimeout(() => void useCreatePool.getState().prepare(connection, form), AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
  }, [connection, choice.key, phase, notice, shown, form]);

  if (outcome) return <CreateOutcome />;

  const held = (one: CreateCoin | null) => (one ? w.balance(digits(textFromRaw(one.spendableRaw, one.decimals, Math.min(one.decimals, 4)) || '0', lang)) : undefined);
  const asset = (one: CreateCoin | null) => (one ? { symbol: one.symbol, icon: iconOf(one.mint), also: iconsAfter(one.mint) } : { symbol: t.pick, icon: null });
  const price = startPrice(a, b, typed);
  const short = choice.problem === 'a' ? a : choice.problem === 'b' ? b : null;
  const problem = !choice.problem || choice.problem === 'pick' ? null : choice.problem === 'same' ? t.same : choice.problem === 'format' ? w.pFormat : short ? t.short(short.symbol) : choice.problem === 'sol' ? t.shortSol : null;
  const word = notice && notice.code !== 'POOL_EXISTS' ? noticeWord(notice.code === 'AMOUNT_ZERO' ? 'FORMAT' : notice.code) : null;
  const said = word ? (word.book === 'two' ? two[word.key] : notice!.code === 'AMOUNT_ZERO' ? w.pFormat : w[word.key]) : null;
  const waiting = phase === 'reviewing' || CREATE_LOCKED.has(phase);
  const label = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : t.create;
  const press = () => {
    if (!connection) return connectWallet();
    if (shown) void useCreatePool.getState().confirm(connection, form);
    else void useCreatePool.getState().prepare(connection, form);
  };
  const sol = (lamports: bigint) => digits(solShort(lamports), lang);
  const field = (side: CreateSide) => {
    const one = side === 'a' ? a : b;
    return (
      <>
        <AmountField
          label={side === 'a' ? t.first : t.second}
          aside={held(one)}
          value={typed[side]}
          onChange={(text) => useCreatePool.getState().setTyped(side, text)}
          asset={asset(one)}
          onAsset={() => setOpen(open === side ? null : side)}
          assetLabel={t.pick}
          assetOpen={open === side}
        />
        {open === side ? (
          coins.length ? (
            <div className={c.coins} role="menu" aria-label={t.pick}>
              {coins.map((item) => (
                <button
                  key={item.mint}
                  type="button"
                  role="menuitemradio"
                  aria-checked={item.mint === one?.mint}
                  className={c.coin}
                  onClick={() => {
                    (side === 'a' ? useCreatePool.getState().pickA : useCreatePool.getState().pickB)(item.mint);
                    setOpen(null);
                  }}
                >
                  <CoinLogo src={iconOf(item.mint)} also={iconsAfter(item.mint)} symbol={item.symbol} />
                  <span className={c.coinName}>{item.symbol}</span>
                  <span className={c.coinHeld}>{digits(textFromRaw(item.spendableRaw, item.decimals, Math.min(item.decimals, 4)) || '0', lang)}</span>
                </button>
              ))}
            </div>
          ) : (
            <Note tone="plain">{connection ? t.noCoins : w.connect}</Note>
          )
        ) : null}
      </>
    );
  };

  return (
    <>
      <fieldset className={e.form} disabled={CREATE_LOCKED.has(phase)} data-create-pool="">
        {field('a')}
        {field('b')}
        <div className={e.choice}>
          <Kick>{t.fee}</Kick>
          <Segment<string> label={t.fee} value={String(feeBps)} onChange={(id) => useCreatePool.getState().setFee(Number(id))} items={FEE_CHOICES.map((bps) => ({ id: String(bps), label: t.feeName(digits(String(bps / 100), lang)) }))} />
        </div>
      </fieldset>
      {a && b && price !== null ? (
        <OneLine label={t.start} line={t.price(a.symbol, digits(figures ? figures.price : String(Number(price.toPrecision(8))), lang), b.symbol)}>
          <p>{t.priceWhy}</p>
        </OneLine>
      ) : null}
      {/* The start price against the market's: a warning before the signature, never a refusal — the price is the person's. */}
      {figures && figures.startGapPct !== null ? (
        <OneLine tone="warn" label={t.start} line={t.startFar(digits(pctText(Math.abs(figures.startGapPct)), lang), figures.startGapPct > 0 ? 'above' : 'below')}>
          <p>{t.startFarWhy}</p>
        </OneLine>
      ) : null}
      {figures?.coinFee ? (
        <OneLine label={w.coinFeeLabel} line={t.coinFee}>
          <p>{t.coinFeeWhy}</p>
        </OneLine>
      ) : null}
      <OneLine label={w.poolDetails} line={lineOf([t.curve, `${t.yourFee} ${t.feeName(digits(String(feeBps / 100), lang))}`, w.ryntraNone].map((part) => unbroken(part)))}>
        <Facts
          rows={[
            [w.dGoesIn, figures ? digits(figures.goesIn.join(' + '), lang) : null],
            [w.dDeposit, figures && figures.depositBack > 0n ? `${sol(figures.depositBack)} SOL · ${w.dDepositBack}` : null],
            [t.kept, figures && figures.kept > 0n ? `${sol(figures.kept)} SOL · ${t.keptBack}` : null],
            [w.dNetwork, figures ? `${sol(figures.network)} SOL` : null],
          ]}
        />
        <p>{t.feeWhy}</p>
        <p>{t.yoursWhy}</p>
        <p>{w.keysText}</p>
      </OneLine>
      {problem ? <Note>{problem}</Note> : null}
      {notice?.code === 'POOL_EXISTS' ? (
        <Note tone="plain">
          {t.exists}
          {notice.pool ? (
            <>
              {' · '}
              <QuietLink href={`/pool/${notice.pool}?tab=position`} size="s">
                {t.openIt}
              </QuietLink>
            </>
          ) : null}
        </Note>
      ) : said ? (
        <Note tone={notice!.tone}>{said}</Note>
      ) : null}
      <Action onClick={press} busy={waiting} disabled={waiting || (connection !== null && (choice.problem !== null || !choice.key))}>
        {connection ? label : w.connect}
      </Action>
    </>
  );
}

/** How the creation ended, in plain words: done, not at all, or not known yet — never sent twice. */
function CreateOutcome() {
  const w = useWords(EARN);
  const t = useWords(CREATE_POOL);
  const outcome = useCreatePool((st) => st.outcome);
  const sent = useCreatePool((st) => st.sent);
  const phase = useCreatePool((st) => st.phase);
  const connection = useWallet((st) => st.connection);
  useRefreshAfter(outcome?.kind === 'done', connection?.address ?? null);
  if (!outcome) return null;
  const good = outcome.kind === 'done';
  const signature = outcome.kind === 'failed' ? outcome.signature : 'signatures' in outcome ? (outcome.signatures.at(-1) ?? null) : null;
  const word = good ? t.done : outcome.kind === 'partial' ? w.partial : outcome.kind === 'failed' ? w.failed : w.unknown;
  const pool = sent?.review.preview.pool ?? null;
  return (
    <>
      <Result good={good} word={word} line={good ? t.doneLine : null} link={signature ? explorerTxUrl('mainnet', signature) : null} linkLabel={w.explorer} />
      {good && pool ? (
        <QuietLink href={`/pool/${pool}`} size="s">
          {t.openPool}
        </QuietLink>
      ) : null}
      {outcome.kind === 'unknown' ? (
        <Action onClick={() => void useCreatePool.getState().recheck()} busy={phase === 'sending'} disabled={phase === 'sending'}>
          {w.checking}
        </Action>
      ) : (
        <Quiet full onClick={() => useCreatePool.getState().again()}>
          {good ? w.ok : w.again}
        </Quiet>
      )}
    </>
  );
}
