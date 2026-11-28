'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useAgentLadder } from '@/city/lib/launch/agent-ladder';
import { takeHold, useHoldFill } from '@/city/lib/launch/hold-fill';
import { LadderRow } from '@/terminal/agents/LadderWatch';
import type { Lang } from '@/city/lib/i18n/langs';
import { useTrade } from '@/city/lib/trade/store';
import { useWallet } from '@/city/lib/trade/wallet';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { ExplainBox, ExplainButton, Rows } from '@/terminal/coin/parts';
import { Glyph } from '@/terminal/launch/glyphs';
import { openPanel } from '@/terminal/shell/frame';
import { NARROW } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, Chip, Icon, Info, Quiet, QuietLink, Segment } from '@/terminal/ui';
import {
  LAUNCH_DECIMALS,
  LOCK_CHOICES,
  RUNGS,
  SHARE_CHOICES,
  X_CHOICES,
  coinsText,
  floorText,
  choiceKey,
  holdShown,
  rawOfSaid,
  SHARE_DEFAULT,
  multipleText,
  scheduleParts,
  shareText,
  shownBelievers,
  shownHeld,
  solText,
  type LockMonths,
  type Multiple,
  type Quote,
  type ShareBps,
  type Choice,
} from './conviction-view';
import { useIntent } from './intent';
import { HELD, readCoin, useCoinRead, useHold } from './store';
import { CONVICTION } from './words';
import c from './conviction.module.css';

/** How long the terms stand still before the engine is asked their quote. */
const QUOTE_AFTER_MS = 350;
/** A send not answered: its coin's ladders are read this often, this many times, then only on «Refresh». */
const PENDING_EVERY_MS = 6_000;
const PENDING_READS = 30;

/** A day as people read a lock's end: «18 Jun 2027», «18.06.2027». */
export function dayText(at: number, lang: Lang): string {
  return lang === 'uk' ? dateText(at, { day: '2-digit', month: '2-digit', year: 'numeric' }, lang) : dateText(at, { day: 'numeric', month: 'short', year: 'numeric' }, lang);
}

/**
 * The coin's ladder in its facts: «Creator sells only above $X · locked until D» — from the chain, through the
 * engine's read — with the rest behind its «i»; under it how many holders hold above what; and «Hold & believe» for any
 * holder, where the engine serves it and the coin is in its pool. A coin that is no Ryntra launch, or has none of it,
 * draws nothing at all.
 */
export function ConvictionFact({ mint }: { mint: string | null | undefined }) {
  const w = useWords(CONVICTION);
  const lang = useLang();
  const id = mint ?? '';
  const coin = useCoinRead(id);
  useEffect(() => {
    if (mint) void readCoin(mint);
  }, [mint]);
  const held = shownHeld(coin.read);
  const believers = shownBelievers(coin.read);
  const can = holdShown(coin.read, coin.door);
  // The person's agent holds this coin for her: its one line while the ladder waits for the pool, «Stop» beside it.
  const owner = useWallet((st) => st.connection?.address ?? null);
  useEffect(() => {
    if (owner) void useAgentLadder.getState().load(owner);
  }, [owner]);
  const agent = useAgentLadder((st) => (mint && owner ? (st.rows?.find((row) => row.coin === mint && (row.status === 'watching' || row.status === 'partial')) ?? null) : null));
  if (!mint || ((coin.status !== 'ready' || (!held && !believers && !can)) && !agent)) return null;
  const sym = coin.read?.symbol ? `$${coin.read.symbol}` : '';
  const parts = held ? scheduleParts(held.schedule, held.lockedUntil) : null;
  const rows: (readonly [string, string])[] = held
    ? [
        [w.inLadder, `${coinsText(held.coinsInLadderRaw, LAUNCH_DECIMALS, lang)} ${sym}`.trim()],
        ...(parts ? [[w.frees, w.freesHow(dayText(parts.from, lang), digits(String(parts.everyDays), lang))] as const] : []),
        ...(held.nextReleaseAt !== null ? [[w.nextFree, dayText(held.nextReleaseAt, lang)] as const] : []),
        ...(held.lockedUntil !== null ? [[w.allFree, dayText(held.lockedUntil, lang)] as const] : []),
      ]
    : [];
  return (
    <div className={c.fact} data-conviction="fact">
      {agent && !held ? <LadderRow row={agent} /> : null}
      {held ? (
        <div className={c.factHead}>
          <span className={c.factSign} aria-hidden="true">
            <Glyph name="lock" small />
          </span>
          <b className={c.factLine} data-conviction-line="">
            {/* The line wraps as words do; only the date keeps together, never broken across two lines. */}
            <CreatorLine words={w.creatorLine} price={floorText(held.floorPriceUsd, lang)} date={held.lockedUntil !== null ? dayText(held.lockedUntil, lang) : '—'} />
          </b>
          <Info label={w.creatorInfo}>
            <span className={c.infoBody}>
              <Rows rows={rows} />
              {held.ladderShareOfFirstBuyBps !== null ? <span className={c.infoNote}>{w.ofFirstBuy(shareText(held.ladderShareOfFirstBuyBps, lang))}</span> : null}
              <span>{w.buysBack(floorText(held.floorPriceUsd, lang))}</span>
              <span>{w.proceeds}</span>
              <span>{w.onlyThis}</span>
            </span>
          </Info>
        </div>
      ) : null}
      {believers ? (
        <span className={c.believers} data-conviction-holders="">
          {w.holdersAbove(believers.count, digits(believers.count.toLocaleString('en-US'), lang), floorText(believers.floorPriceUsd, lang))}
        </span>
      ) : null}
      {can && !agent ? (
        <Quiet full className={c.holdBtn} data-conviction-act="hold" onClick={() => useHold.getState().show(mint)}>
          <Glyph name="lock" small />
          {w.hold}
        </Quiet>
      ) : null}
    </div>
  );
}

/** The creator's line as words wrap it; only its date keeps together, never broken across two lines. */
function CreatorLine({ words, price, date }: { words: (price: string, date: string) => string; price: string; date: string }) {
  const MARK = '\u0000';
  const [before = '', after = ''] = words(price, MARK).split(MARK);
  return (
    <>
      {before}
      <span className={c.keep}>{date}</span>
      {after}
    </>
  );
}

/**
 * «Hold & believe» — the sheet over the coin (from the right on a desk, from the bottom on a phone): the floor above
 * the price, the lock, for a holder the part of their coins; then the engine's quote of exactly those terms in one line,
 * the rest behind «i», and one action — one approval of the wallet for every transaction the engine built. The
 * creator's own ladder is the same sheet: «Put my coins in the ladder», the engine's amount of the first buy. A link
 * with `#hold` (from «My coins») opens it with the creator's word from the Launch form.
 */
export function HoldSheet({ mint, sym }: { mint: string; sym: string }) {
  const open = useHold((st) => st.open && st.mint === mint);
  const coin = useCoinRead(mint);
  const can = holdShown(coin.read, coin.door);
  // `#hold` — the way in from «My coins»: once the coin's door is known, the sheet opens with the creator's word.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || typeof window === 'undefined' || window.location.hash !== '#hold') return;
    if (coin.door === 'reading' || coin.status === 'reading') return;
    asked.current = true;
    if (!can) return;
    const intents = useIntent.getState();
    intents.wake();
    const word = useIntent.getState().kept?.[mint];
    useHold.getState().show(mint, word ? { x: word.x, months: word.months } : undefined);
  }, [mint, can, coin.door, coin.status]);
  // «Hold my KITE above ×2 for 6 months» said to the agent on this coin: the sheet opens filled with it — once.
  const fill = useHoldFill((st) => (st.fill?.mint === mint ? st.fill.id : null));
  const phase = useHold((st) => st.phase);
  const busy = useHold((st) => HELD.has(st.phase) || (st.mint === mint && st.phase === 'pending'));
  useEffect(() => {
    // Taken only when the sheet will take its terms: not while a signature is out, not over this coin's waiting send.
    if (fill === null || !can || busy) return;
    const taken = takeHold(mint);
    if (!taken) return;
    const custom = taken.amount !== null ? rawOfSaid(taken.amount) : null;
    const shareOk = taken.share !== null && taken.share > 0 && taken.share <= 100;
    // A part or a count said and not read is not «All»: the person picks it, and the agent's mark is not shown.
    const unread = (taken.amount !== null && custom === null) || (taken.share !== null && !shareOk);
    const share = shareOk ? Math.round(taken.share! * 100) : SHARE_DEFAULT;
    useHold.getState().show(mint, { x: taken.x, months: taken.lockMonths, share, custom }, !unread);
  }, [fill, can, mint, busy, phase]);
  if (!open || !can || !coin.read) return null;
  return <Sheet mint={mint} sym={sym} network={coin.read.network} creator={coin.read.creator} />;
}

function Sheet({ mint, sym, network, creator }: { mint: string; sym: string; network: string; creator: string }) {
  const w = useWords(CONVICTION);
  const lang = useLang();
  const box = useRef<HTMLDivElement>(null);
  const wallet = useWallet((st) => st.connection);
  const connection = wallet ? { wallet: wallet.wallet, address: wallet.address } : null;
  const address = connection?.address ?? null;
  const role = address === null ? null : address === creator ? ('creator' as const) : ('holder' as const);
  const choice = useHold((st) => st.choice);
  const phase = useHold((st) => st.phase);
  const asked = useHold((st) => st.quote);
  const refusal = useHold((st) => st.refusal);
  const landed = useHold((st) => st.landed);
  const tokenRaw = useHold((st) => st.tokenRaw);
  const filled = useHold((st) => st.filled);
  const held = HELD.has(phase);
  // The terms stand still while a signature is out or a send waits on the chain: nothing is built over it.
  const locked = held || phase === 'pending';
  // Only the quote of exactly the terms on the sheet stands: one of other terms is never shown while the new one is asked.
  const quote = asked && address && (held || asked.key === choiceKey(address, choice, role, tokenRaw)) ? asked.value : null;
  const ids = { how: useId(), title: useId() };
  const [how, setHow] = useState(false);

  // A send of this coin and wallet not yet settled — before a reload, from another coin's sheet — is taken up first.
  useEffect(() => {
    useHold.getState().resume(mint, address);
  }, [mint, address]);

  // While a send waits on the chain, its ladders are read now and then — a while, not for ever; «Refresh» stays.
  useEffect(() => {
    if (phase !== 'pending') return;
    let left = PENDING_READS;
    void useHold.getState().check();
    const timer = setInterval(() => {
      left -= 1;
      if (left <= 0) clearInterval(timer);
      void useHold.getState().check();
    }, PENDING_EVERY_MS);
    return () => clearInterval(timer);
  }, [phase]);

  // What a holder's wallet holds of the coin: a holder always names an amount of it (the creator's is the engine's own).
  useEffect(() => {
    void useHold.getState().holdings(mint, role === 'holder' && address && wallet ? { wallet: wallet.wallet, address } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mint, address, role]);

  // The engine's quote of exactly the terms on the sheet, once they stand still.
  useEffect(() => {
    if (!address || !wallet || held || phase === 'done' || phase === 'refused' || phase === 'failed') return;
    const timer = setTimeout(() => void useHold.getState().ask({ wallet: wallet.wallet, address }, role), QUOTE_AFTER_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, choice.x, choice.months, choice.share, tokenRaw, role, phase]);

  // The sheet takes the focus as it opens; Escape closes it (never while a signature is out), Tab walks its own controls
  // only; the focus goes back after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-conviction="close"]')?.focus({ preventScroll: true });
    const stops = () => Array.from(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]') ?? []).filter((one) => one.tabIndex !== -1);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const all = stops();
        if (!all.length) return;
        const at = all.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : at === all.length - 1 ? 0 : at + 1;
        event.preventDefault();
        all[next]?.focus();
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      useHold.getState().close();
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const connect = useCallback(() => {
    // A phone's wallet lives in the frame's own sheet: this sheet gives way to it.
    if (window.matchMedia(NARROW).matches) {
      useHold.getState().close();
      openPanel('sheet');
    }
    connectWallet();
  }, []);

  const title = role === 'creator' ? w.putTitle(sym) : w.holdTitle(sym);
  return (
    <>
      <div className={c.scrim} aria-hidden="true" onClick={() => useHold.getState().close()} />
      <div ref={box} className={c.sheet} role="dialog" aria-modal="true" aria-labelledby={ids.title} data-conviction="sheet" data-phase={phase}>
        <div className={c.bar}>
          <span id={ids.title} className={c.barTitle}>
            {title}
          </span>
          <button type="button" className={c.close} data-conviction="close" aria-label={w.close} disabled={held} onClick={() => useHold.getState().close()}>
            <Icon name="close" />
          </button>
        </div>
        {phase === 'done' && landed ? (
          <Done landed={landed} sym={sym} network={network} />
        ) : (
          <div className={c.body}>
            {filled ? (
              <span className={c.filled} data-conviction-filled="">
                <Chip tone="warn">{w.filled}</Chip>
              </span>
            ) : null}
            <LadderPicture quote={quote} x={choice.x} lang={lang} />
            <div className={c.pick}>
              <span className={c.pickName}>{w.floor}</span>
              <fieldset className={c.bare} disabled={locked}>
                <Segment<string> label={w.floor} value={String(choice.x)} onChange={(x) => useHold.getState().choose({ x: Number(x) as Multiple })} items={X_CHOICES.map((x) => ({ id: String(x), label: multipleText(x, lang) }))} />
              </fieldset>
            </div>
            <div className={c.pick}>
              <span className={c.pickName}>{w.lockFor}</span>
              <fieldset className={c.bare} disabled={locked}>
                <Segment<string> label={w.lockFor} value={String(choice.months)} onChange={(m) => useHold.getState().choose({ months: Number(m) as LockMonths })} items={LOCK_CHOICES.map((m) => ({ id: String(m), label: w.months(digits(String(m), lang)) }))} />
              </fieldset>
            </div>
            {role !== 'creator' ? (
              <div className={c.pick}>
                <span className={c.pickName}>{w.coins}</span>
                <fieldset className={c.bare} disabled={locked || (tokenRaw === null && address !== null && choice.custom === null)}>
                  <Segment<string> label={w.coins} value={choice.custom !== null ? 'said' : String(choice.share)} onChange={(s) => s !== 'said' && useHold.getState().choose({ share: Number(s) as ShareBps })} items={shareItems(choice, sym, lang, w.all)} />
                </fieldset>
              </div>
            ) : null}
            <div className={c.lineBlock}>
              <div className={c.lineRow} data-conviction-quote={phase}>
                <QuoteLine quote={quote} reading={address !== null && quote === null && (phase === 'quoting' || phase === 'idle' || phase === 'quoted')} refused={phase === 'refused' || phase === 'failed' || phase === 'pending' ? refusal : null} x={choice.x} months={choice.months} sym={sym} lang={lang} />
                {quote ? <ExplainButton label={w.details} open={how} controls={ids.how} onToggle={() => setHow((was) => !was)} /> : null}
              </div>
              {how && quote ? (
                <ExplainBox id={ids.how}>
                  <QuoteDetails quote={quote} sym={sym} lang={lang} creator={role === 'creator'} />
                </ExplainBox>
              ) : null}
            </div>
            <SheetAct quote={quote} sym={sym} lang={lang} connected={connection !== null} onConnect={connect} onPress={() => connection && void useHold.getState().press(connection, network, role)} />
            <p className={c.hood}>
              <Glyph name="lock" small />
              <span>{w.hood}</span>
            </p>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The parts of a holder's coins: a quarter, a half, all — and, where the agent's sentence named another part or a count
 * of coins, that one too, chosen, so the sheet shows exactly what it will ask.
 */
function shareItems(choice: Choice, sym: string, lang: Lang, all: string): { id: string; label: string }[] {
  const items = SHARE_CHOICES.map((one) => ({ id: String(one), label: one === 10_000 ? all : shareText(one, lang) }));
  if (choice.custom !== null) return [...items, { id: 'said', label: `${coinsText(choice.custom, LAUNCH_DECIMALS, lang)} ${sym}` }];
  if (!(SHARE_CHOICES as readonly number[]).includes(choice.share)) return [...items, { id: String(choice.share), label: shareText(choice.share, lang) }];
  return items;
}

/**
 * The ladder as a picture: rungs above the floor, more coins higher (Bid-Ask), the floor's line with its price, and the
 * price now under it. Only the shape is drawn; every figure in it is the engine's quote, or the multiple before one.
 */
function LadderPicture({ quote, x, lang }: { quote: Quote | null; x: Multiple; lang: Lang }) {
  const w = useWords(CONVICTION);
  return (
    <div className={c.picture} aria-hidden="true" data-conviction-picture="">
      <span className={c.rungs}>
        {RUNGS.map((height, index) => (
          <span key={index} className={c.rung} style={{ ['--h' as string]: `${Math.round(height * 100)}%`, ['--i' as string]: index }} />
        ))}
      </span>
      <span className={c.floorLine}>
        <span className={c.floorTag}>{quote ? floorText(quote.floorPriceUsd, lang) : multipleText(x, lang)}</span>
      </span>
      {quote ? (
        <span className={c.nowTag}>
          <span className={c.nowDot} />
          {`${w.priceNow} ${floorText(quote.priceNowUsd, lang)}`}
        </span>
      ) : null}
    </div>
  );
}

/** The one line before the signature: the floor, the lock's end, the rent and any fee — or what stops it, in words. */
function QuoteLine({ quote, reading, refused, x, months, sym, lang }: { quote: Quote | null; reading: boolean; refused: ReturnType<typeof useHold.getState>['refusal']; x: Multiple; months: LockMonths; sym: string; lang: Lang }) {
  const w = useWords(CONVICTION);
  if (refused) {
    const words = refused === 'noCoins' ? w.noCoins(sym) : refused === 'notEnough' ? w.notEnough(sym) : refused === 'noPool' ? w.noPool(sym) : w[refused];
    return (
      <span className={c.refused} role="status" data-conviction-refusal={refused}>
        {words}
      </span>
    );
  }
  if (reading) return <span className={c.lineWait} aria-busy="true" />;
  if (!quote) return <span className={c.line}>{w.lineSoon(multipleText(x, lang), w.monthsLong(digits(String(months), lang)))}</span>;
  const until = quote.schedule?.endsAt ?? null;
  const fee = BigInt(quote.feeLamports) > 0n ? ` · ${w.lineFee(solText(quote.feeLamports, lang))}` : '';
  return (
    <span className={c.line} data-conviction-line="">
      {w.line(floorText(quote.floorPriceUsd, lang), until !== null ? dayText(until, lang) : w.monthsLong(digits(String(months), lang)), solText(quote.rentLamports, lang))}
      {fee}
    </span>
  );
}

/** Behind the line's «i»: the figures of the quote, the schedule, and what the ladder does — said plainly. */
function QuoteDetails({ quote, sym, lang, creator }: { quote: Quote; sym: string; lang: Lang; creator: boolean }) {
  const w = useWords(CONVICTION);
  const parts = scheduleParts(quote.schedule);
  const rows: (readonly [string, string])[] = [
    [w.coins, `${coinsText(quote.amountRaw, quote.coin.decimals, lang)} ${sym}`],
    [w.priceNow, floorText(quote.priceNowUsd, lang)],
    [w.floor, floorText(quote.floorPriceUsd, lang)],
    ...(quote.topPriceUsd !== null ? [[w.top, floorText(quote.topPriceUsd, lang)] as const] : []),
    ...(parts ? [[w.frees, w.freesHow(dayText(parts.from, lang), digits(String(parts.everyDays), lang))] as const] : []),
    ...(parts?.until ? [[w.allFree, dayText(parts.until, lang)] as const] : []),
    [w.rent, solText(quote.rentLamports, lang)],
    ...(BigInt(quote.feeLamports) > 0n ? [[w.fee, solText(quote.feeLamports, lang)] as const] : []),
  ];
  return (
    <span className={c.infoBody} data-conviction-details="">
      <Rows rows={rows} />
      <span>{w.buysBack(floorText(quote.floorPriceUsd, lang))}</span>
      <span>{w.proceeds}</span>
      {creator ? <span>{w.onlyThis}</span> : null}
    </span>
  );
}

/** The sheet's one action: connect, or put the coins in — and where the signature is while it is out. */
function SheetAct({ quote, sym, lang, connected, onConnect, onPress }: { quote: Quote | null; sym: string; lang: Lang; connected: boolean; onConnect: () => void; onPress: () => void }) {
  const w = useWords(CONVICTION);
  const phase = useHold((st) => st.phase);
  const refusal = useHold((st) => st.refusal);
  if (!connected) return <Action onClick={onConnect} data-conviction-act="connect">{w.connect}</Action>;
  const busy = phase === 'building' || phase === 'signing' || phase === 'sending';
  if (busy) {
    return (
      <Action busy data-conviction-act={phase}>
        {phase === 'building' ? w.building : phase === 'signing' ? w.confirm : w.sending}
      </Action>
    );
  }
  // Nothing of the coin to put in: the way on is to buy it — the coin's own ticket, on its buy side.
  if (phase === 'refused' && refusal === 'noCoins') {
    return (
      <Action
        onClick={() => {
          useHold.getState().close();
          useTrade.getState().setSide('buy');
        }}
        data-conviction-act="buy"
      >
        {w.buy(sym)}
      </Action>
    );
  }
  // Sent and not answered: the coin is read again — nothing is built twice.
  if (phase === 'pending') {
    return (
      <Action onClick={() => void useHold.getState().check()} data-conviction-act="check">
        {w.checkAgain}
      </Action>
    );
  }
  if (phase === 'refused' || phase === 'failed') {
    return (
      <Action onClick={() => useHold.getState().again()} data-conviction-act="again">
        {w.tryAgain}
      </Action>
    );
  }
  const amount = quote ? coinsText(quote.amountRaw, quote.coin.decimals, lang) : null;
  const ready = quote !== null && BigInt(quote.amountRaw) > 0n && phase === 'quoted';
  return (
    <Action onClick={onPress} disabled={!ready} data-conviction-act="put">
      {amount && BigInt(quote!.amountRaw) > 0n ? w.putAct(amount, sym) : w.putPlain}
    </Action>
  );
}

/** The ladder landed: the coins hold above the floor until the lock's end — and one way out of the sheet. */
function Done({ landed, sym, network }: { landed: NonNullable<ReturnType<typeof useHold.getState>['landed']>; sym: string; network: string }) {
  const w = useWords(CONVICTION);
  const lang = useLang();
  const signature = landed.signatures[landed.signatures.length - 1] ?? null;
  return (
    <div className={c.done} role="status" data-conviction="done">
      <span className={c.doneSign} aria-hidden="true">
        <Icon name="check" size="l" />
      </span>
      <b className={c.doneTitle}>{w.doneTitle(landed.symbol ? `$${landed.symbol}` : sym, floorText(landed.floorPriceUsd, lang))}</b>
      {landed.until !== null ? <span className={c.doneLine}>{w.doneLine(dayText(landed.until, lang))}</span> : null}
      <Action onClick={() => useHold.getState().close()}>{w.doneAct}</Action>
      {signature ? (
        <a className={c.tx} href={explorerTxUrl(network === 'solana:devnet' ? 'devnet' : 'mainnet', signature)} target="_blank" rel="noreferrer">
          {w.transaction}
          <Icon name="arrow" size="s" />
        </a>
      ) : null}
    </div>
  );
}

/** «My coins» on the Launch screen: a quiet word that this coin is in its pool, and the way to its ladder. */
export function PutCoinsRow({ mint, symbol, href }: { mint: string; symbol: string; href: string }) {
  const w = useWords(CONVICTION);
  return (
    <div className={c.putRow} data-conviction="mine" data-mint={mint}>
      <span className={c.putWords}>
        <Glyph name="lock" small />
        <span>{w.inPool(`$${symbol.replace(/^\$+/, '')}`)}</span>
      </span>
      <QuietLink href={`${href}#hold`} size="s">
        {w.putCoins}
      </QuietLink>
    </div>
  );
}
