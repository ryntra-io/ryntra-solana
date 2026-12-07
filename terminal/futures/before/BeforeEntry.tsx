'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BUSY, useExchange } from '@/city/lib/exchange/store';
import { decimalText } from '@/city/lib/exchange/ticket';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang, type Lang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { WHY_MAX } from '@/lib/futures-journal/review-marks';
import { beforeFact, type BeforeFact } from '@/lib/futures-journal/review';
import { symbolKey } from '@/lib/phoenix/market-data';
import { AmountField, Icon, Info, TextField } from '@/terminal/ui';
import { dollars } from '../figures';
import { useGuard } from '../guard-store';
import { deviceStorage } from '../journal/notes';
import { useJournal } from '../journal/useJournal';
import { usdField } from '../prefill';
import { dayOf } from '../today/day-list';
import { beforeLine, entryOf, sizeForRisk, stopSides } from './before-view';
import { recordEntries, useBefore } from './entry-store';
import { readRule, type DayRule } from './kept';
import { BEFORE } from './words';
import b from './before.module.css';

type BW = (typeof BEFORE)['en'];

/** The history the line reads a fact from: the last month of the person's own trades. */
const FACT_DAYS = 30;

const typed = (text: string): number | null => {
  const plain = decimalText(text);
  const value = plain === null ? NaN : Number(plain);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** One fact from the person's own trades, in words: what happened, never what to do. */
function factText(fact: BeforeFact, bw: BW, lang: Lang): string {
  const n = (value: number) => digits(String(value), lang);
  const net = (value: number) => dollars(value, lang, true);
  if (fact.kind === 'streak') return bw.streak(String(fact.losses), n(fact.lost), n(fact.count));
  if (fact.kind === 'noStop') return bw.noStop(n(fact.trades), net(fact.netUsd));
  if (fact.kind === 'marketSide') return bw.marketSide(fact.symbol, fact.side === 'long' ? bw.long : bw.short, n(fact.wins), n(fact.trades), net(fact.netUsd));
  return bw.market(fact.symbol, n(fact.wins), n(fact.trades), net(fact.netUsd));
}

/**
 * The line before an entry, next to the ticket's action: why I enter, where I am wrong, how much I risk — the size
 * counted from that risk to the stop — and one fact from the person's own trades. One quiet row that opens on a tap.
 * It never holds an order back and leaves the safety stop as it is.
 */
export function BeforeEntry() {
  const bw = useWords(BEFORE);
  const lang = useLang();
  const id = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLFieldSetElement>(null);
  const symbol = useExchange((st) => st.symbol);
  const markets = useExchange((st) => st.markets);
  const draft = useExchange((st) => st.draft);
  const setDraft = useExchange((st) => st.setDraft);
  const busy = BUSY.has(useExchange((st) => st.phase));
  const guardOn = useGuard((st) => st.on);
  const wallet = useWallet((st) => st.connection?.address ?? null);
  const why = useBefore((st) => st.why);
  const risk = useBefore((st) => st.risk);
  const sized = useBefore((st) => st.sized);

  useEffect(() => recordEntries(), []);
  useEffect(() => useBefore.getState().forSymbol(symbol), [symbol]);
  // A size typed by hand after the risk set one lets the named risk go: the line then counts the risk from the size.
  useEffect(() => {
    const st = useBefore.getState();
    if (st.risk && (draft.size.kind !== 'usd' || draft.size.text !== st.sized)) st.setRisk('', null);
  }, [draft.size]);

  const mark = useMemo(() => {
    const key = symbol ? symbolKey(symbol) : null;
    const row = key ? markets.value?.markets.find((one) => symbolKey(one.symbol) === key) : undefined;
    return row && Number.isFinite(row.markPrice) ? row.markPrice : null;
  }, [markets.value, symbol]);
  const line = beforeLine(draft, mark);

  // The ticket keeps its foot — the terms and the action — stuck to the bottom of what it scrolls: the fields opened
  // here are brought into sight above it, never left under it.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const body = bodyRef.current;
      if (!body) return;
      const foot = rootRef.current?.nextElementSibling;
      const style = foot instanceof HTMLElement ? getComputedStyle(foot) : null;
      // The foot's own height, how far over the edge it stands, and a breath past its shadow.
      const under = foot instanceof HTMLElement && style?.position === 'sticky' ? foot.offsetHeight + (Number.parseFloat(style.bottom) || 0) : 0;
      body.style.scrollMarginBottom = `${under + 16}px`;
      body.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const [rule, setRule] = useState<DayRule | null>(null);
  useEffect(() => setRule(wallet ? readRule(deviceStorage(), wallet, dayOf(Date.now())) : null), [wallet]);

  const journal = useJournal(wallet, FACT_DAYS).state;
  const closed = journal?.status === 'ready' ? journal.trips.closed : null;
  const ownStop = guardOn || (line.stop !== null && !line.stopWrong);
  const fact = useMemo(
    () => (closed && symbol ? beforeFact({ closed, symbol, side: draft.side, ownStop, now: Date.now() }) : null),
    [closed, symbol, draft.side, ownStop],
  );

  /** The size that risks `riskText` between the entry and `stop`; the size stays as it is when either is missing. */
  const resize = (riskText: string, stop: number | null) => {
    const riskUsd = typed(riskText);
    const entry = entryOf(draft, mark);
    if (riskUsd === null || entry === null || stop === null || !stopSides(draft.side, entry, stop)) {
      useBefore.getState().setRisk(riskText, useBefore.getState().sized);
      return;
    }
    const size = sizeForRisk(riskUsd, entry, stop);
    const text = size === null ? null : usdField(size);
    useBefore.getState().setRisk(riskText, text);
    if (text !== null) setDraft({ size: { kind: 'usd', text } });
  };

  const onStop = (text: string) => {
    const sl = fieldValue(text);
    setDraft({ sl, tpsl: true });
    if (risk) resize(risk, typed(sl));
  };

  const counted = line.riskUsd;
  const summary = counted !== null ? bw.riskLine(dollars(counted, lang)) : rule ? rule.text : bw.prompt;
  const factLine = fact ? factText(fact, bw, lang) : null;

  return (
    <div ref={rootRef} className={b.before}>
      <div className={b.row}>
        <button type="button" className={b.head} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={bw.open} onClick={() => setOpen((was) => !was)}>
          <span className={b.word}>{bw.title}</span>
          <span className={b.line} data-tone={counted !== null ? 'set' : rule ? 'rule' : undefined}>
            {summary}
          </span>
          <Icon name="chevron" size="s" className={b.mark} />
        </button>
        <Info label={bw.about}>{bw.info}</Info>
      </div>
      {factLine ? (
        <p className={b.fact} title={factLine}>
          {factLine}
        </p>
      ) : null}
      {open ? (
        <fieldset ref={bodyRef} id={id} className={b.body} disabled={busy}>
          <TextField label={bw.why} value={why} onChange={(text) => useBefore.getState().setWhy(text.slice(0, WHY_MAX))} placeholder={bw.whyHint} max={WHY_MAX} />
          <div className={b.pair}>
            <AmountField size="s" label={bw.wrong} value={fieldText(draft.tpsl ? draft.sl : '')} onChange={onStop} unit="USD" />
            <AmountField
              size="s"
              label={bw.risk}
              value={fieldText(risk)}
              onChange={(text) => resize(fieldValue(text), line.stopWrong ? null : line.stop)}
              unit="USD"
              placeholder={counted !== null ? fieldText(counted.toFixed(2)) : digits('0.00', lang)}
            />
          </div>
          {line.stopWrong ? <p className={b.warn}>{bw.stopSide}</p> : null}
          {risk && sized ? <p className={b.note}>{bw.sizeFrom(dollars(Number(sized), lang))}</p> : null}
          {rule ? (
            <p className={b.rule}>
              <span className={b.ruleWord}>{bw.rule}</span>
              <span>{rule.text}</span>
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
