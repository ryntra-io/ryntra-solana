'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { STATE_WORDS, tradable } from '@/city/lib/exchange/markets';
import { leverageAt, leverageMarks, placeOfLeverage, SLIDER_STEPS } from '@/city/lib/exchange/sizing';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { stateOf, type FuturesMarket } from '@/lib/phoenix/market-data';
import { EX } from '@/city/components/exchange/words';
import { LONG_LABEL, connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { Action, AmountField, Info, Quiet, Shares, Slider, priceText, usdText, cx } from '@/terminal/ui';
import {
  DEFAULT_DRAFT,
  STOP_CHOICES,
  TAKE_CHOICES,
  TWAP_SLICE_CHOICES,
  TWAP_STEP_CHOICES_SECONDS,
  TWAP_TERM_CHOICES_SECONDS,
  checkDraft,
  localizeAgentReason,
  snapTwapTerm,
  type Draft as AgentDraft,
} from '@/terminal/agents/futures/model';
import { useFuturesAgent } from '@/terminal/agents/futures/store';
import { FUT_AGENT } from '@/terminal/agents/futures/words';
import { leverageText } from '../figures';
import { FUT } from '../words';
import s from '@/terminal/coin/ticket.module.css';
import f from '../futures.module.css';

function stepLabel(seconds: number, aw: (typeof FUT_AGENT)['en'], n: (text: string) => string): string {
  if (seconds >= 86_400 && seconds % 86_400 === 0) return n(aw.days(String(seconds / 86_400)));
  if (seconds >= 3_600 && seconds % 3_600 === 0) return n(aw.hours(String(seconds / 3_600)));
  if (seconds >= 3_600) return n(aw.hours(String(Math.round((seconds / 3_600) * 10) / 10)));
  return n(aw.mins(String(Math.max(1, Math.round(seconds / 60)))));
}

/** Keeps inline TWAP inputs across temporary tab switches or orderbook clicks while resetting priceLimit per market. */
let savedTwapDraft: AgentDraft | null = null;
let savedTwapSymbol: string | null = null;

function initialTwapDraft(symbol: string, side: 'long' | 'short', leverage: number): AgentDraft {
  const sym = symbol.toUpperCase();
  if (savedTwapDraft) {
    return {
      ...savedTwapDraft,
      symbol: sym,
      side,
      leverage,
      priceLimit: savedTwapSymbol === sym ? savedTwapDraft.priceLimit : '',
    };
  }
  return {
    ...DEFAULT_DRAFT,
    mode: 'twap',
    symbol: sym,
    side,
    leverage,
    termSeconds: 3_600,
    slices: 8,
    intervalSeconds: 300,
  };
}

/**
 * Inline TWAP ticket inside the Futures desk: reuses the perpetuals agent engine (`lib/futures-agent/**`) so the user
 * launches timed slices directly from the Futures ticket under one smart-account approval, and tracks them in «Agent».
 */
export function TwapTicket({ market, side, leverage, onLeverage }: { market: FuturesMarket; side: 'long' | 'short'; leverage: number; onLeverage: (next: number) => void }) {
  const connection = useWallet((st) => st.connection);
  const connecting = useWallet((st) => st.connecting);
  const busy = useFuturesAgent((st) => st.busy);
  const outcome = useFuturesAgent((st) => st.outcome);
  const w = useWords(EX);
  const fw = useWords(FUT);
  const aw = useWords(FUT_AGENT);
  const lang = useLang();
  const [picking, setPicking] = useState(false);
  const [ownSlices, setOwnSlices] = useState('');
  const [ownStep, setOwnStep] = useState('');
  const sym = market.symbol.toUpperCase();
  const [draft, setDraft] = useState<AgentDraft>(() => initialTwapDraft(sym, side, leverage));

  useEffect(() => {
    if (connection) setPicking(false);
  }, [connection]);

  useEffect(() => {
    useFuturesAgent.getState().clear();
    return () => useFuturesAgent.getState().clear();
  }, []);

  useEffect(() => {
    setDraft((prev) => {
      if (prev.symbol === sym) return prev;
      const next = { ...prev, symbol: sym, priceLimit: '' };
      savedTwapDraft = next;
      savedTwapSymbol = sym;
      return next;
    });
    setOwnSlices('');
    setOwnStep('');
    useFuturesAgent.getState().clear();
  }, [sym]);

  const synced: AgentDraft = { ...draft, symbol: sym, side, leverage };
  const set = (patch: Partial<AgentDraft>) => {
    useFuturesAgent.getState().clear();
    setDraft((prev) => {
      const next = { ...prev, ...patch, symbol: sym };
      savedTwapDraft = next;
      savedTwapSymbol = sym;
      return next;
    });
  };

  const marketOpen = tradable(market) && !market.isolatedOnly;
  const marketBlock = !tradable(market)
    ? stateOf(market) === 'trading'
      ? w.marketPaused
      : STATE_WORDS[stateOf(market)]
    : market.isolatedOnly
      ? w.isolatedOnly
      : null;

  const check = checkDraft(synced, connection?.address ?? null, marketOpen ? { mark: market.markPrice, maxLeverage: market.maxLeverage } : null, null);
  const n = (text: string) => digits(text, lang);
  const marks = leverageMarks(market.maxLeverage);
  const lever = Math.round(placeOfLeverage(leverage, market.maxLeverage) * SLIDER_STEPS);
  const termSeconds = synced.termSeconds ?? synced.days * 86_400;

  const issue =
    marketBlock ??
    (check.issue === 'amount'
      ? aw.amountLow
      : check.issue === 'leverage'
        ? aw.leverageHigh(String(check.leverageMax))
        : check.issue === 'stop'
          ? aw.stopBad
          : check.issue === 'take'
            ? aw.takeBad
            : check.issue === 'slices'
              ? aw.twapSlicesBad
              : check.issue === 'step'
                ? aw.twapStepBad
                : check.issue === 'sliceSmall'
                  ? aw.twapSliceSmall
                  : check.issue === 'termShort'
                    ? aw.twapTermShort
                    : check.issue === 'priceLimit'
                      ? aw.twapLimitBad
                      : null);

  const statusTone = outcome?.kind === 'on' ? 'ok' : outcome?.kind === 'refused' || outcome?.kind === 'unreachable' ? 'error' : undefined;
  const statusText =
    outcome?.kind === 'on'
      ? aw.on
      : outcome?.kind === 'walletNo'
        ? aw.walletNo
        : outcome?.kind === 'unreachable'
          ? aw.unreachable
          : outcome?.kind === 'refused' && outcome.reason
            ? aw.refused(localizeAgentReason(outcome.reason, aw))
            : null;

  const summary = [
    check.perSliceUsd ? aw.twapSummary(n(String(synced.slices)), usdText(check.perSliceUsd, lang), stepLabel(synced.intervalSeconds, aw, n)) : '',
    check.stopUsd ? aw.stopAt(priceText(check.stopUsd, lang)) : n(aw.stopPct(synced.stop || '—')),
  ]
    .filter(Boolean)
    .join(' · ');

  const start = () => {
    if (!connection) return connectOrPick(() => setPicking(true));
    if (!check.body || !marketOpen) return;
    void useFuturesAgent.getState().enable({ wallet: connection.wallet, owner: connection.address }, check.body);
  };

  const displaySlices = Math.max(2, synced.slices || 2);
  const label = aw.twapStart(n(String(displaySlices)), market.symbol);

  return (
    <>
      <fieldset className={cx(s.group, f.lever)} disabled={busy !== null}>
        <span className={f.leverHead}>
          <span>{w.leverage}</span>
          <b>{leverageText(leverage, lang)}</b>
        </span>
        <Slider label={w.leverage} min={0} max={SLIDER_STEPS} step={1} value={lever} valueText={leverageText(leverage, lang)} onChange={(at) => onLeverage(leverageAt(at / SLIDER_STEPS, market.maxLeverage))} />
        <span className={f.marks} role="group" aria-label={w.leverageSteps}>
          {marks.map((mark) => (
            <Quiet key={mark.step} size="s" className={f.mark} aria-pressed={leverage === mark.step} onClick={() => onLeverage(mark.step)}>
              {leverageText(mark.step, lang)}
            </Quiet>
          ))}
        </span>
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <AmountField label={aw.putIn} value={fieldText(synced.usd, lang)} onChange={(text) => set({ usd: fieldValue(text, lang) })} unit="USDC" placeholder={digits('0.00', lang)} />
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <span className={f.fieldLabel}>{aw.twapSlices}</span>
        <div className={f.scaleRow}>
          <Shares
            label={aw.twapSlices}
            options={TWAP_SLICE_CHOICES.map((c) => ({ id: String(c), label: n(String(c)) }))}
            value={TWAP_SLICE_CHOICES.includes(synced.slices as (typeof TWAP_SLICE_CHOICES)[number]) && !ownSlices ? String(synced.slices) : null}
            onPick={(id) => {
              setOwnSlices('');
              const nextSlices = Number(id);
              const minRun = (nextSlices - 1) * synced.intervalSeconds + 300;
              set({ slices: nextSlices, ...(termSeconds < minRun ? { termSeconds: snapTwapTerm(minRun) } : {}) });
            }}
          />
          <div className={f.scaleOwn}>
            <AmountField
              size="inline"
              whole
              label={aw.custom}
              value={ownSlices}
              placeholder={aw.custom}
              onChange={(text) => {
                setOwnSlices(text);
                const cleaned = text.replace(/[^\d]/g, '');
                if (!cleaned) return;
                const val = Number(cleaned);
                const minRun = val >= 2 ? (val - 1) * synced.intervalSeconds + 300 : 0;
                set({ slices: val, ...(val >= 2 && termSeconds < minRun ? { termSeconds: snapTwapTerm(minRun) } : {}) });
              }}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <span className={f.fieldLabel}>{aw.twapStep}</span>
        <div className={f.scaleRow}>
          <Shares
            label={aw.twapStep}
            options={TWAP_STEP_CHOICES_SECONDS.map((sec) => ({ id: String(sec), label: stepLabel(sec, aw, n) }))}
            value={TWAP_STEP_CHOICES_SECONDS.includes(synced.intervalSeconds as (typeof TWAP_STEP_CHOICES_SECONDS)[number]) && !ownStep ? String(synced.intervalSeconds) : null}
            onPick={(id) => {
              setOwnStep('');
              const nextStep = Number(id);
              const minRun = (synced.slices - 1) * nextStep + 300;
              set({ intervalSeconds: nextStep, ...(termSeconds < minRun ? { termSeconds: snapTwapTerm(minRun) } : {}) });
            }}
          />
          <div className={f.scaleOwn}>
            <AmountField
              size="inline"
              whole
              label={aw.customMin}
              value={ownStep}
              placeholder={aw.customMin}
              onChange={(text) => {
                setOwnStep(text);
                const cleaned = text.replace(/[^\d]/g, '');
                if (!cleaned) return;
                const mins = Number(cleaned);
                const nextStep = mins * 60;
                const minRun = mins >= 1 ? (synced.slices - 1) * nextStep + 300 : 0;
                set({ intervalSeconds: nextStep, ...(mins >= 1 && termSeconds < minRun ? { termSeconds: snapTwapTerm(minRun) } : {}) });
              }}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <AmountField size="s" label={aw.twapLimit} aside={aw.twapLimitHint} value={fieldText(synced.priceLimit, lang)} onChange={(text) => set({ priceLimit: fieldValue(text, lang) })} unit="USD" />
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <span className={f.fieldLabel}>{aw.stop}</span>
        <Shares label={aw.stop} value={synced.stop} options={STOP_CHOICES.map((id) => ({ id, label: n(aw.stopShare(id)) }))} onPick={(stop) => set({ stop })} />
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <span className={f.fieldLabel}>{aw.take}</span>
        <Shares label={aw.take} value={synced.take} options={TAKE_CHOICES.map((id) => ({ id, label: id ? n(aw.takeShare(id)) : aw.none }))} onPick={(take) => set({ take })} />
      </fieldset>

      <fieldset className={s.group} disabled={busy !== null}>
        <span className={f.fieldLabel}>{aw.term}</span>
        <Shares
          label={aw.term}
          value={String(termSeconds)}
          options={(TWAP_TERM_CHOICES_SECONDS.includes(termSeconds as (typeof TWAP_TERM_CHOICES_SECONDS)[number]) ? TWAP_TERM_CHOICES_SECONDS : [...TWAP_TERM_CHOICES_SECONDS, termSeconds]).map((sec) => ({
            id: String(sec),
            label: stepLabel(sec, aw, n),
          }))}
          onPick={(sec) => set({ termSeconds: Number(sec) })}
        />
      </fieldset>

      <div className={f.foot}>
        <div className={s.terms}>
          <span className={cx(s.fee, f.risk, f.footLine)}>{summary || aw.fee}</span>
          <Info label={aw.howLabel}>{aw.twapHow}</Info>
        </div>
        {issue ? (
          <p className={s.note} data-tone="warn" role="status">
            {issue}
          </p>
        ) : null}
        {statusText ? (
          <p className={s.note} data-tone={statusTone} role={statusTone === 'error' ? 'alert' : 'status'}>
            {statusText}
          </p>
        ) : null}
        {!connection ? (
          picking ? (
            <WalletPick onBack={() => setPicking(false)} />
          ) : (
            <Action className={s.go} onClick={() => connectOrPick(() => setPicking(true))} disabled={Boolean(connecting)} busy={Boolean(connecting)}>
              {connecting ? w.opening(connecting) : w.connectWallet}
            </Action>
          )
        ) : (
          <Action
            className={s.go}
            data-long={label.length > LONG_LABEL || undefined}
            data-side={side}
            disabled={busy !== null || !check.body || !marketOpen}
            busy={busy === 'enable'}
            onClick={start}
          >
            {label}
          </Action>
        )}
        <p className={f.twapSafe}>{aw.safe}</p>
        <Link href="/agent?ai=futures" className={f.twapLink}>
          {fw.twapFullLink} →
        </Link>
      </div>
    </>
  );
}
