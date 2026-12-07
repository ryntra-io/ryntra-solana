'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang, type Lang } from '@/city/lib/i18n/lang';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { barFor, excursionOf } from '@/lib/futures-journal/excursion';
import type { ReplayBar } from '@/lib/futures-journal/replay';
import type { ListMark } from '@/lib/futures-journal/review';
import type { EntryRecord } from '@/lib/futures-journal/review-marks';
import { tradeR } from '@/lib/futures-journal/strength';
import type { Trip } from '@/lib/futures-journal/trips';
import { postUrl, type ShareCard } from '@/terminal/portfolio/pnl/share';
import { callHref } from '@/terminal/predict/calls/model';
import { Figure, Icon, Info, Kick, NoteField, Panel, Picks, Quiet, cx } from '@/terminal/ui';
import { amountText, dollars, percentText, perpPrice } from '../figures';
import { ClipPanel } from './clip/ClipPanel';
import { BAR_LENGTHS, heldOf, labelKey, shareKeyOf, stopKey } from './journal-view';
import { LABEL_CODES, NOTE_MAX, type FloorMark, type LabelCode, type TripNote } from './notes';
import { TradeReplay, type ReplayBarsState } from './replay/TradeReplay';
import { shareTrip } from './share';
import { JOURNAL } from './words';
import j from './journal.module.css';

/** The market's bars over one trade, the shortest that show it whole, read once per trade. */
function useBars(trip: Trip): ReplayBarsState {
  const { symbol, openedAt, closedAt } = trip;
  const [bars, setBars] = useState<ReplayBarsState>({ status: 'reading' });
  useEffect(() => {
    const controller = new AbortController();
    const now = Date.now();
    const [tf, ms] = barFor({ openedAt, closedAt }, now, BAR_LENGTHS);
    const span = Math.max(ms * 10, ((closedAt ?? now) - openedAt) / 2);
    const to = Math.min(now, (closedAt ?? now) + span);
    const query = new URLSearchParams({ symbol, tf, ...(closedAt !== null ? { to: String(Math.round(to)) } : {}) });
    setBars({ status: 'reading' });
    fetch(`/api/solana/futures/candles?${query}`, { headers: { accept: 'application/json' }, signal: controller.signal })
      .then(async (answer) => {
        if (!answer.ok) throw new Error('bars');
        const body = (await answer.json()) as { last?: { t: number; o: number; h: number; l: number; c: number }[] };
        const from = openedAt - span;
        const list: ReplayBar[] = (body.last ?? [])
          .filter((bar) => bar.t + ms >= from && bar.t <= to)
          .map((bar) => ({ t: bar.t, o: bar.o, h: bar.l > 0 ? bar.h : bar.o, l: bar.l, c: bar.c }));
        if (!controller.signal.aborted) setBars({ status: 'ready', bars: list, barMs: ms });
      })
      .catch(() => {
        if (!controller.signal.aborted) setBars({ status: 'failed' });
      });
    return () => {
      controller.abort();
    };
  }, [symbol, openedAt, closedAt]);
  return bars;
}

type Share = Readonly<{ status: 'idle' } | { status: 'making' } | { status: 'card'; card: ShareCard } | { status: 'failed' }>;

function rText(value: number, lang: Lang): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return digits(`${sign}${Math.abs(rounded).toFixed(2)}R`, lang);
}

/**
 * One trade: its result after fees and funding, why the person entered, the interactive replay over Phoenix's bars
 * (entry, move, stop, exit), the best and the worst moment while it stood, a note and labels kept on this device, and —
 * on the person's own wallet — its 720 × 1280 clip and card for X.
 */
export function TripCard({
  trip,
  wallet,
  own,
  call = null,
  floor = null,
  listMark = null,
  entryRecord = null,
  autoPlayReplay = true,
  autoStartClip = false,
  allowExpand = true,
  note,
  onNote,
  onClose,
}: {
  trip: Trip;
  wallet: string;
  own: boolean;
  call?: number | null;
  /** The floor this trade was opened with, kept on this device; null — none. */
  floor?: FloorMark | null;
  listMark?: ListMark | null;
  entryRecord?: EntryRecord | null;
  autoPlayReplay?: boolean;
  autoStartClip?: boolean;
  allowExpand?: boolean;
  note: TripNote;
  onNote: (next: TripNote) => void;
  onClose: () => void;
}) {
  const w = useWords(JOURNAL);
  const lang = useLang();
  const bars = useBars(trip);
  const connection = useWallet((st) => st.connection);
  const [share, setShare] = useState<Share>({ status: 'idle' });
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState(note.note);
  useEffect(() => setText(note.note), [note.note]);

  const excursion = bars.status === 'ready' ? excursionOf(trip, bars.bars, bars.barMs) : null;
  const held = heldOf(trip, Date.now());
  const heldText = held.unit === 'minutes' ? w.minutes(digits(held.value, lang)) : held.unit === 'hours' ? w.hours(digits(held.value, lang)) : w.days(digits(held.value, lang));
  const key = shareKeyOf(trip);
  const mayShare = own && key !== null && connection?.address === wallet;
  const tone = (value: number | null | undefined): 'up' | 'down' | undefined => (value === null || value === undefined || value === 0 ? undefined : value > 0 ? 'up' : 'down');

  const plannedStop = own ? (entryRecord?.stopUsd ?? null) : null;
  const plannedRisk = own ? (entryRecord?.riskUsd ?? null) : null;
  const rMultiple = trip.closedAt !== null ? tradeR(trip, plannedRisk !== null ? { [trip.id]: plannedRisk } : undefined) : null;
  const effectiveStopPrice = trip.stopPriceUsd ?? plannedStop;
  const whyText = own ? (entryRecord?.why?.trim() ?? '') : '';

  /* A label is kept by its code and said in the language of the moment. */
  const toggle = (code: LabelCode) => onNote({ note: text, labels: note.labels.includes(code) ? note.labels.filter((one) => one !== code) : [...note.labels, code] });
  /* A result that still waits for its funding is not printed as the final one. */
  const final = (figure: string) => (trip.fundingPartial ? w.about(figure) : figure);

  const onShare = async () => {
    if (!mayShare || !connection || !key) return;
    setShare({ status: 'making' });
    const outcome = await shareTrip(
      { owner: wallet, key, lang },
      {
        prove: async () => {
          const proof = await proveWallet(connection);
          return proof.ok ? { ok: true } : { ok: false, state: proof.state };
        },
        fetch: (url, init) => fetch(url, init),
      },
    );
    setShare(outcome.ok ? { status: 'card', card: outcome.card } : outcome.code === 'DECLINED' ? { status: 'idle' } : { status: 'failed' });
  };

  return (
    <Panel pad="l" gap={18} label={w.card} className={j.tripCard}>
      <span hidden data-trip={trip.id} />
      <div className={j.head}>
        <span className={j.tripName}>
          <b>{trip.symbol}</b>
          <span className={j.side} data-side={trip.side}>
            {trip.side === 'long' ? w.long : w.short}
          </span>
          {trip.liquidated ? <span className={j.liq}>{w.liquidated}</span> : null}
          {call !== null ? (
            <Link href={callHref(call)} className={j.fromCall} data-trip-call={call}>
              {digits(w.fromCall(String(call)), lang)}
            </Link>
          ) : null}
          {floor !== null ? (
            <Link href={`/predictions/pm-amm/${encodeURIComponent(floor.event)}`} className={j.fromCall} data-trip-floor={floor.line}>
              {digits(w.withFloor(`$${floor.line.toLocaleString('en-US', { maximumFractionDigits: 2 })}`), lang)}
            </Link>
          ) : null}
          {listMark !== null ? <span className={j.markTag}>{listMark === 'list' ? w.fromList : w.offList}</span> : null}
        </span>
        <span className={j.grow} />
        <Quiet size="s" aria-label={w.closeCard} onClick={onClose}>
          <Icon name="close" size="s" />
        </Quiet>
      </div>

      <div className={j.tripFigs}>
        <Figure value={trip.closedAt === null ? '—' : final(dollars(trip.netUsd, lang, true))} size="xl" tone={trip.closedAt === null ? undefined : tone(trip.netUsd)} />
        {trip.returnPct !== null && trip.closedAt !== null ? <Figure value={final(percentText(trip.returnPct, lang, 2, true))} size="s" tone={tone(trip.returnPct)} /> : null}
        {rMultiple !== null && trip.closedAt !== null ? (
          <span className={cx(j.rBadge, rMultiple > 0 && j.up, rMultiple < 0 && j.down)}>{final(rText(rMultiple, lang))}</span>
        ) : null}
        <span className={j.when}>{`${dateText(trip.openedAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang)} · ${heldText}`}</span>
      </div>

      {whyText ? (
        <div className={j.whyBox}>
          <Kick>{w.whyEntered}</Kick>
          <p className={j.whyText}>{whyText}</p>
        </div>
      ) : null}

      <TradeReplay
        trip={trip}
        bars={bars}
        plannedStopUsd={plannedStop}
        plannedRiskUsd={plannedRisk}
        autoPlay={autoPlayReplay}
        allowExpand={allowExpand}
      />

      <dl className={j.facts}>
        <Fact name={w.entry} value={perpPrice(trip.entryPriceUsd, null, lang)} />
        <Fact name={w.exit} value={perpPrice(trip.exitPriceUsd, null, lang)} />
        <Fact name={w.stop} value={effectiveStopPrice !== null ? perpPrice(effectiveStopPrice, null, lang) : w[stopKey(trip.stop)]} />
        {rMultiple !== null ? <Fact name={w.onRisk} value={final(rText(rMultiple, lang))} tone={tone(rMultiple)} /> : null}
        <Fact name={w.size} value={amountText(trip.peakUnits, lang, 4)} />
        <Fact name={w.gross} value={dollars(trip.grossUsd, lang, true)} tone={tone(trip.grossUsd)} />
        <Fact name={w.fees} value={dollars(-trip.feesUsd, lang, true)} tone={tone(-trip.feesUsd)} />
        <Fact name={w.funding} value={trip.fundingPartial ? '—' : dollars(trip.fundingUsd, lang, true)} tone={trip.fundingPartial ? undefined : tone(trip.fundingUsd)} />
        <Fact name={w.mfe} value={excursion ? dollars(excursion.mfeUsd, lang, true) : '—'} tone={excursion ? tone(excursion.mfeUsd) : undefined} />
        <Fact name={w.mae} value={excursion ? dollars(excursion.maeUsd, lang, true) : '—'} tone={excursion ? tone(excursion.maeUsd) : undefined} />
      </dl>
      <span className={j.infoRow}>
        <Info label={w.cardAbout}>
          <span className={j.how}>
            <span>{w.mfeInfo}</span>
            <span>{w.stopInfo}</span>
            {trip.fundingPartial ? <span>{w.howPartial}</span> : null}
          </span>
        </Info>
      </span>

      <div className={j.fills}>
        <Kick>{w.fills}</Kick>
        {trip.fills.map((fill, index) => (
          <div key={`${fill.id}:${index}`} className={j.fill}>
            <span className={j.fillLeft}>
              <span className={j.fillTime}>{dateText(fill.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }, lang)}</span>
              <span className={j.side} data-side={fill.units > 0 ? 'long' : 'short'}>
                {`${fill.units > 0 ? '+' : '−'}${amountText(Math.abs(fill.units), lang, 4)}`}
              </span>
            </span>
            <span className={j.fillRight}>
              <span className={j.fillPrice}>{perpPrice(fill.priceUsd, null, lang)}</span>
              <span className={cx(j.fillNet, fill.realizedUsd > 0 && j.up, fill.realizedUsd < 0 && j.down)}>{fill.realizedUsd !== 0 ? dollars(fill.realizedUsd, lang, true) : ''}</span>
            </span>
          </div>
        ))}
      </div>

      {own ? (
        <div className={j.noteBox}>
          <Kick>{w.note}</Kick>
          <NoteField value={text} max={NOTE_MAX} placeholder={w.notePlace} label={w.note} onChange={setText} onDone={() => text !== note.note && onNote({ note: text, labels: note.labels })} />
          <Picks label={w.labels} options={LABEL_CODES.map((code) => ({ id: code, label: w[labelKey(code)] }))} chosen={note.labels} onToggle={toggle} />
          <span className={j.onDevice}>{w.onDevice}</span>
        </div>
      ) : null}

      <ClipPanel
        trip={trip}
        wallet={wallet}
        own={own}
        bars={bars.status === 'ready' ? bars.bars : bars.status === 'failed' ? [] : null}
        barMs={bars.status === 'ready' ? bars.barMs : 60_000}
        call={call}
        plannedStopUsd={plannedStop}
        plannedRiskUsd={plannedRisk}
        autoStart={autoStartClip}
      />

      {mayShare ? (
        <div className={j.shareRow}>
          {share.status === 'card' ? (
            <div className={j.cardBox}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={j.cardImage} src={share.card.image} alt={share.card.alt} width={1200} height={630} />
              <div className={j.cardActs}>
                <Quiet size="s" onClick={() => window.open(postUrl(share.card), '_blank', 'noopener,noreferrer')}>
                  {w.postX}
                </Quiet>
                <Quiet
                  size="s"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(share.card.page)
                      .then(() => setCopied(true))
                      .catch(() => setCopied(false));
                  }}
                >
                  {copied ? w.copied : w.copy}
                </Quiet>
              </div>
            </div>
          ) : (
            <Quiet size="s" disabled={share.status === 'making'} aria-busy={share.status === 'making' || undefined} onClick={() => void onShare()}>
              <Icon name="share" size="s" />
              {share.status === 'making' ? w.making : w.shareCard}
            </Quiet>
          )}
          {share.status === 'failed' ? <span className={j.fail}>{w.cardFailed}</span> : null}
        </div>
      ) : null}
    </Panel>
  );
}

/** One fact of the trade: its name, and its figure in the display face, coloured only by a move. */
function Fact({ name, value, tone }: { name: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className={j.fact}>
      <dt>{name}</dt>
      <dd className={cx(tone === 'up' && j.up, tone === 'down' && j.down)}>{value}</dd>
    </div>
  );
}
