'use client';

import { useEffect, useMemo, useState } from 'react';
import { useExchange } from '@/city/lib/exchange/store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { startWallets, useWallet } from '@/city/lib/trade/wallet';
import { connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { Action, ActionBody, AmountField, Info, Kick, Page, PageHead, Panel, PanelFoot, Segment, Select, Shares, Slider, SwitchRow, Tabs, TextField, Title, priceText, usdText } from '@/terminal/ui';
import { useBriefRead } from '@/terminal/futures/brief/useBrief';
import { currentDaySymbols } from '@/terminal/futures/today/day-list';
import { AgentTabs } from '../scout/AgentTabs';
import { SCOUT } from '../scout/words';
import { FuturesAgentCards } from './FuturesAgentCards';
import { DAY_CHOICES, STOP_CHOICES, TAKE_CHOICES, TWAP_SLICE_CHOICES, TWAP_STEP_CHOICES_SECONDS, TWAP_TERM_CHOICES_SECONDS, checkDraft, draftFromSaid, localizeAgentReason, snapTwapTerm, type AgentMode, type Draft } from './model';
import { readFuturesAgent, type FuturesAgentSide } from './say';
import { useFuturesAgent } from './store';
import { FUT_AGENT } from './words';
import f from './futures-agent.module.css';

const MARKETS = ['SOL', 'BTC', 'ETH'] as const;

/** A choice list with the said value kept first-class: «7 %» said stands among the ready ones. */
const withSaid = <T,>(ready: readonly T[], said: T): readonly T[] => (ready.includes(said) ? ready : [...ready, said]);

function formatStep(seconds: number, w: (typeof FUT_AGENT)['en'], n: (text: string) => string): string {
  if (seconds >= 86_400 && seconds % 86_400 === 0) return n(w.days(String(seconds / 86_400)));
  if (seconds >= 3_600 && seconds % 3_600 === 0) return n(w.hours(String(seconds / 3_600)));
  if (seconds >= 3_600) return n(w.hours(String(Math.round((seconds / 3_600) * 10) / 10)));
  return n(w.mins(String(Math.max(1, Math.round(seconds / 60)))));
}

/**
 * The futures agent on the Agents shelf: the budget ticket — Auto or TWAP mode, any active Phoenix market, what she
 * puts in, leverage, stop and take, side, schedule (for TWAP), term — and one approval of her wallet; beside it, her
 * agents at work, each with its live position or TWAP progress, result and «Stop and all to wallet».
 */
export function FuturesAgentScreen({ said }: { said: string | null }) {
  const w = useWords(FUT_AGENT);
  const shelf = useWords(SCOUT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const connecting = useWallet((st) => st.connecting);
  const markets = useExchange((st) => st.markets.value?.markets ?? null);
  const busy = useFuturesAgent((st) => st.busy);
  const outcome = useFuturesAgent((st) => st.outcome);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFromSaid(said ? readFuturesAgent(said) : null));
  const [ownSlices, setOwnSlices] = useState('');
  const [ownStepMin, setOwnStepMin] = useState('');
  useEffect(() => startWallets(), []);
  useEffect(() => void useExchange.getState().loadMarkets(), []);
  useEffect(() => {
    useFuturesAgent.getState().clear();
    return () => useFuturesAgent.getState().clear();
  }, []);
  useEffect(() => {
    setDraft(draftFromSaid(said ? readFuturesAgent(said) : null));
    setOwnSlices('');
    setOwnStepMin('');
  }, [said]);

  const activeSymbols = useMemo(() => {
    const set = new Set<string>(MARKETS);
    if (markets) {
      for (const entry of markets) {
        if (entry.status === 'active' && !entry.isolatedOnly) set.add(entry.symbol.toUpperCase());
      }
    }
    set.add(draft.symbol.toUpperCase());
    return Array.from(set);
  }, [markets, draft.symbol]);

  const market = useMemo(() => {
    const listed = markets?.find((entry) => entry.symbol.toUpperCase() === draft.symbol.toUpperCase() && entry.status === 'active' && !entry.isolatedOnly);
    return listed ? { mark: listed.markPrice, maxLeverage: listed.maxLeverage } : null;
  }, [markets, draft.symbol]);
  /* The day's plans this browser already holds — the analysis read on «Today», or the markets pinned there. Only a hint: the switch stays as she leaves it. */
  const planned = useBriefRead((st) => st.brief?.candidates.some((one) => one.symbol.toUpperCase() === draft.symbol.toUpperCase()) ?? false);
  const [pinned, setPinned] = useState<readonly string[]>([]);
  useEffect(() => setPinned(currentDaySymbols()), []);
  const inPlan = planned || pinned.some((symbol) => symbol.toUpperCase() === draft.symbol.toUpperCase());
  const owner = connection?.address ?? null;
  const check = checkDraft(draft, owner, markets === null ? { mark: null, maxLeverage: null } : market, null);
  const set = (patch: Partial<Draft>) => {
    useFuturesAgent.getState().clear();
    setDraft((now) => ({ ...now, ...patch }));
  };
  const n = (text: string) => digits(text, lang);
  const issue =
    check.issue === 'amount'
      ? w.amountLow
      : check.issue === 'leverage'
        ? w.leverageHigh(String(check.leverageMax))
        : check.issue === 'stop'
          ? w.stopBad
          : check.issue === 'take'
            ? w.takeBad
            : check.issue === 'slices'
              ? w.twapSlicesBad
              : check.issue === 'step'
                ? w.twapStepBad
                : check.issue === 'sliceSmall'
                  ? w.twapSliceSmall
                  : check.issue === 'termShort'
                    ? w.twapTermShort
                    : check.issue === 'priceLimit'
                      ? w.twapLimitBad
                      : check.issue === 'plan'
                        ? w.planBad
                        : check.issue === 'market' && markets !== null
                        ? w.notMarket
                        : null;
  const said_ =
    outcome?.kind === 'on'
      ? w.on
      : outcome?.kind === 'stopped'
        ? w.stopped
        : outcome?.kind === 'home'
          ? w.allBack
          : outcome?.kind === 'walletNo'
            ? w.walletNo
            : outcome?.kind === 'unreachable'
              ? w.unreachable
              : outcome?.kind === 'refused' && outcome.reason
                ? w.refused(localizeAgentReason(outcome.reason, w))
                : null;
  const isTwap = draft.mode === 'twap';
  const sum = isTwap
    ? [
        check.perSliceUsd ? w.twapSummary(n(String(draft.slices)), usdText(check.perSliceUsd, lang), formatStep(draft.intervalSeconds, w, n)) : '',
        check.stopUsd ? w.stopAt(priceText(check.stopUsd, lang)) : n(w.stopPct(draft.stop || '—')),
        w.fee,
      ]
        .filter(Boolean)
        .join(' · ')
    : [
        check.positionUsd ? w.position(usdText(check.positionUsd, lang)) : '',
        check.body?.plan?.riskUsd ? w.planSum(usdText(check.body.plan.riskUsd, lang)) : check.stopUsd ? w.stopAt(priceText(check.stopUsd, lang)) : n(w.stopPct(draft.stop || '—')),
        w.fee,
      ]
        .filter(Boolean)
        .join(' · ');

  const start = () => {
    if (!connection) return connectOrPick(() => setPicking(true));
    if (!check.body) return;
    void useFuturesAgent.getState().enable({ wallet: connection.wallet, owner: connection.address }, check.body);
  };

  const pickMode = (mode: AgentMode) => {
    if (mode === draft.mode) return;
    set({
      mode,
      termSeconds: mode === 'twap' ? (draft.termSeconds ?? snapTwapTerm((draft.slices - 1) * draft.intervalSeconds + 300)) : null,
    });
  };

  const pickSymbol = (symbol: string) => {
    if (symbol.toUpperCase() === draft.symbol.toUpperCase()) return;
    set({ symbol: symbol.toUpperCase(), priceLimit: '' });
  };

  const activeTermSeconds = draft.termSeconds ?? draft.days * 86_400;

  const ticket = (
    <Panel tone="hi" gap={16} edge>
      <div className={f.head}>
        <Title as="h2">{w.title}</Title>
        <Info label={w.howLabel}>
          <span className={f.facts}>
            <span>{isTwap ? w.twapHow : w.howTrade}</span>
            <span>{w.howMoney}</span>
            <span>{w.howFee}</span>
            <span>{w.howRisk}</span>
          </span>
        </Info>
      </div>
      {picking && !connection ? (
        <WalletPick onBack={() => setPicking(false)} />
      ) : (
        <>
          <Tabs<AgentMode>
            fill
            label={w.title}
            value={draft.mode}
            onChange={pickMode}
            items={[
              { id: 'auto', label: w.modeAuto },
              { id: 'twap', label: w.modeTwap },
            ]}
          />
          <div className={f.field}>
            <Kick>{w.market}</Kick>
            <div className={f.marketPick}>
              <Shares label={w.market} value={draft.symbol} options={withSaid<string>(MARKETS, draft.symbol).slice(0, 4).map((id) => ({ id, label: `${id}-PERP` }))} onPick={pickSymbol} />
              {activeSymbols.length > 3 ? (
                <Select
                  className={f.marketSelect}
                  aria-label={w.allMarkets}
                  value={draft.symbol}
                  options={activeSymbols.map((sym) => ({ value: sym, label: `${sym}-PERP` }))}
                  onChange={pickSymbol}
                />
              ) : null}
            </div>
          </div>
          <AmountField label={w.putIn} value={fieldText(draft.usd, lang)} onChange={(text) => set({ usd: fieldValue(text, lang) })} unit="USDC" />
          <div className={f.field}>
            <div className={f.row}>
              <Kick>{w.leverage}</Kick>
              <span className={f.value}>{w.leverageValue(String(check.leverage))}</span>
            </div>
            <Slider label={w.leverage} min={1} max={check.leverageMax} value={check.leverage} onChange={(leverage) => set({ leverage })} valueText={w.leverageValue(String(check.leverage))} />
          </div>
          {isTwap ? (
            <>
              <div className={f.field}>
                <Kick>{w.twapSlices}</Kick>
                <div className={f.inlineField}>
                  <Shares
                    label={w.twapSlices}
                    value={TWAP_SLICE_CHOICES.includes(draft.slices as (typeof TWAP_SLICE_CHOICES)[number]) && !ownSlices ? String(draft.slices) : null}
                    options={TWAP_SLICE_CHOICES.map((count) => ({ id: String(count), label: n(String(count)) }))}
                    onPick={(id) => {
                      setOwnSlices('');
                      const nextSlices = Number(id);
                      const minTerm = (nextSlices - 1) * draft.intervalSeconds + 300;
                      set({ slices: nextSlices, ...(activeTermSeconds < minTerm ? { termSeconds: snapTwapTerm(minTerm) } : {}) });
                    }}
                  />
                  <div className={f.inlineOwn}>
                    <AmountField
                      size="inline"
                      whole
                      label={w.custom}
                      value={ownSlices}
                      placeholder={w.custom}
                      onChange={(text) => {
                        setOwnSlices(text);
                        const cleaned = text.replace(/[^\d]/g, '');
                        if (!cleaned) return;
                        const num = Number(cleaned);
                        const minTerm = num >= 2 ? (num - 1) * draft.intervalSeconds + 300 : 0;
                        set({ slices: num, ...(num >= 2 && activeTermSeconds < minTerm ? { termSeconds: snapTwapTerm(minTerm) } : {}) });
                      }}
                    />
                  </div>
                </div>
              </div>
              <div className={f.field}>
                <Kick>{w.twapStep}</Kick>
                <div className={f.inlineField}>
                  <Shares
                    label={w.twapStep}
                    value={TWAP_STEP_CHOICES_SECONDS.includes(draft.intervalSeconds as (typeof TWAP_STEP_CHOICES_SECONDS)[number]) && !ownStepMin ? String(draft.intervalSeconds) : null}
                    options={TWAP_STEP_CHOICES_SECONDS.map((sec) => ({ id: String(sec), label: formatStep(sec, w, n) }))}
                    onPick={(id) => {
                      setOwnStepMin('');
                      const nextStep = Number(id);
                      const minTerm = (draft.slices - 1) * nextStep + 300;
                      set({ intervalSeconds: nextStep, ...(activeTermSeconds < minTerm ? { termSeconds: snapTwapTerm(minTerm) } : {}) });
                    }}
                  />
                  <div className={f.inlineOwn}>
                    <AmountField
                      size="inline"
                      whole
                      label={w.customMin}
                      value={ownStepMin}
                      placeholder={w.customMin}
                      onChange={(text) => {
                        setOwnStepMin(text);
                        const cleaned = text.replace(/[^\d]/g, '');
                        if (!cleaned) return;
                        const mins = Number(cleaned);
                        const nextStep = mins * 60;
                        const minTerm = mins >= 1 ? (draft.slices - 1) * nextStep + 300 : 0;
                        set({ intervalSeconds: nextStep, ...(mins >= 1 && activeTermSeconds < minTerm ? { termSeconds: snapTwapTerm(minTerm) } : {}) });
                      }}
                    />
                  </div>
                </div>
              </div>
              <AmountField size="s" label={w.twapLimit} aside={w.twapLimitHint} value={fieldText(draft.priceLimit, lang)} onChange={(text) => set({ priceLimit: fieldValue(text, lang) })} unit="USD" />
            </>
          ) : null}
          <div className={f.pair}>
            <div className={f.field}>
              <Kick>{w.stop}</Kick>
              <Shares label={w.stop} value={draft.stop} options={withSaid<string>(STOP_CHOICES, draft.stop).map((id) => ({ id, label: n(w.stopShare(id)) }))} onPick={(stop) => set({ stop })} />
            </div>
            <div className={f.field}>
              <Kick>{w.take}</Kick>
              <Shares label={w.take} value={draft.take} options={withSaid<string>(TAKE_CHOICES, draft.take).map((id) => ({ id, label: id ? n(w.takeShare(id)) : w.none }))} onPick={(take) => set({ take })} />
            </div>
          </div>
          <div className={f.field}>
            <Kick>{w.side}</Kick>
            <Segment<FuturesAgentSide>
              label={w.side}
              value={draft.side}
              onChange={(side) => set({ side })}
              items={[
                { id: 'auto', label: w.sideAuto },
                { id: 'long', label: w.long, tone: 'buy' },
                { id: 'short', label: w.short, tone: 'sell' },
              ]}
            />
          </div>
          <div className={f.field}>
            <Kick>{w.term}</Kick>
            {isTwap ? (
              <Shares
                label={w.term}
                value={String(activeTermSeconds)}
                options={withSaid<number>(TWAP_TERM_CHOICES_SECONDS, activeTermSeconds).map((sec) => ({ id: String(sec), label: formatStep(sec, w, n) }))}
                onPick={(sec) => set({ termSeconds: Number(sec) })}
              />
            ) : (
              <Shares label={w.term} value={String(draft.days)} options={withSaid<number>(DAY_CHOICES, draft.days).map((days) => ({ id: String(days), label: n(w.days(String(days))) }))} onPick={(days) => set({ days: Number(days), termSeconds: null })} />
            )}
          </div>
          {/* «Trade from the day's plan» from the first entry: off until she turns it on; her risk and gap open with it. One entry only — a TWAP keeps its schedule. */}
          {isTwap ? null : (
            <div className={f.plan} data-plan-start={draft.plan ? 'on' : 'off'}>
              <div className={f.row}>
                <SwitchRow label={w.planTitle} on={draft.plan} onChange={(plan) => set({ plan })} />
                <Info label={w.planTitle}>{w.planHow}</Info>
              </div>
              {draft.plan ? (
                <div className={f.planFields}>
                  <TextField label={w.planRisk} value={draft.planRisk} onChange={(text) => set({ planRisk: text.replace(/[^\d.,]/g, '') })} max={12} bad={check.issue === 'plan' && draft.planRisk !== ''} />
                  <TextField label={w.planGap} value={draft.planGap} onChange={(text) => set({ planGap: text.replace(/[^\d.,]/g, '') })} max={6} bad={check.issue === 'plan' && draft.planGap !== ''} />
                </div>
              ) : inPlan ? (
                <p className={f.quiet} data-plan-hint="">
                  {w.planHint(`${draft.symbol}-PERP`)}
                </p>
              ) : null}
            </div>
          )}
          {/* The sum, the one action and its line stay in sight at the window's foot while the form scrolls. */}
          <PanelFoot>
            {issue ? <p className={f.issue}>{issue}</p> : <p className={f.line}>{sum}</p>}
            <Action onClick={start} busy={busy === 'enable' || Boolean(connecting)} disabled={busy !== null || Boolean(connection && !check.body)}>
              {connection ? (isTwap ? w.twapStart(n(String(draft.slices)), `${draft.symbol}-PERP`) : w.start(`${draft.symbol}-PERP`)) : w.connect}
            </Action>
            <p className={f.quiet} role="status">
              {said_ ?? `${w.safe} ${connection ? w.signs : ''}`}
            </p>
          </PanelFoot>
        </>
      )}
    </Panel>
  );

  return (
    <Page kind="studio" data-futures-agent-screen="">
      <PageHead title={shelf.agents} tabs={<AgentTabs value="futures" />} />
      <ActionBody
        sideLabel={w.atWork}
        side={
          <Panel gap={12} edge>
            <Title as="h2">{w.atWork}</Title>
            <FuturesAgentCards />
          </Panel>
        }
      >
        {ticket}
      </ActionBody>
    </Page>
  );
}
