'use client';

import { useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Info, Quiet, SourceCredit, SwitchRow, TextField } from '@/terminal/ui';
import { PLAN_MODE_SHOWN_OFF, planModeTyped, type AgentCardJson, type DecisionJson } from './model';
import { useFuturesAgent } from './store';
import { FUT_AGENT } from './words';
import f from './futures-agent.module.css';

type Words = (typeof FUT_AGENT)['en'];

const percent = (value: number) => String(Number(value.toFixed(2)));

/** One decision as her journal says it: what it did, and for a skip the one reason with its number. */
export function decisionWords(decision: DecisionJson, w: Words): string {
  if (decision.verdict === 'took') return decision.code === 'TOOK_UNCHECKED' ? w.tookUnchecked(decision.symbol) : w.took(decision.symbol, decision.mode === 'plan');
  const gap = decision.figures.gapPercent?.value;
  const why =
    {
      NO_PLAN: w.whyNoPlan,
      PLAN_OLD: w.whyPlanOld,
      SIDE_DIFFERS: w.whySide,
      OUTSIDE_ZONE: w.whyZone,
      PAST_STOP: w.whyPastStop,
      TOO_SMALL: w.whySmall,
      PRICE_GAP: w.whyGap(gap === undefined ? '—' : percent(gap)),
      PRICE_STALE: w.whyStale,
      PRICE_NONE: w.whyNone,
    }[decision.code] ?? w.whyNone;
  return w.skipped(decision.symbol, why);
}

/**
 * «Trade from the day's plan» on her agent's card: the switch, her risk per trade and her gap to CoinGecko, saved by her
 * proven wallet — nothing signed or moved. The last decision stands as one line; the rest of the journal is behind
 * «Decisions». A finished agent shows only its journal.
 */
export function PlanMode({ card }: { card: AgentCardJson }) {
  const w = useWords(FUT_AGENT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const saving = useFuturesAgent((st) => st.saving === card.policy);
  const kept = card.plan ?? PLAN_MODE_SHOWN_OFF;
  const [on, setOn] = useState(kept.on);
  const [risk, setRisk] = useState(kept.riskUsd === null ? '' : String(kept.riskUsd));
  const [gap, setGap] = useState(String(kept.gapPercent));
  const [failed, setFailed] = useState(false);
  const decisions = card.decisions ?? [];
  const last = decisions[0] ?? null;
  const typed = planModeTyped(on, risk, gap);
  const changed = on !== kept.on || risk !== (kept.riskUsd === null ? '' : String(kept.riskUsd)) || gap !== String(kept.gapPercent);
  const live = card.status === 'working';
  const save = async () => {
    if (!connection || !typed) return;
    setFailed(!(await useFuturesAgent.getState().setPlan({ wallet: connection.wallet, owner: connection.address }, card.policy, typed)));
  };
  const time = (at: number) => new Date(at).toLocaleTimeString(lang === 'uk' ? 'uk-UA' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  const tail = (decision: DecisionJson) => `${decision.figures.gapPercent ? `${digits(w.gapNow(percent(decision.figures.gapPercent.value)), lang)} · ` : ''}${time(decision.at)}`;
  const journalLine = (decision: DecisionJson) => `${digits(decisionWords(decision, w), lang)} · ${tail(decision)}`;
  return (
    <div className={f.plan} data-plan-mode={kept.on ? 'on' : 'off'}>
      {live ? (
        <>
          <div className={f.row}>
            <SwitchRow label={w.planTitle} on={on} onChange={setOn} disabled={saving || !connection} />
            <Info label={w.planTitle}>{w.planHow}</Info>
          </div>
          {on || changed ? (
            <div className={f.planFields}>
              <TextField label={w.planRisk} value={risk} onChange={(text) => setRisk(text.replace(/[^\d.,]/g, ''))} max={12} bad={risk !== '' && !typed} />
              <TextField label={w.planGap} value={gap} onChange={(text) => setGap(text.replace(/[^\d.,]/g, ''))} max={6} bad={!typed} />
            </div>
          ) : null}
          {changed || failed ? (
            <div className={f.row}>
              <span className={failed ? f.issue : f.quiet}>{failed ? w.planNotSaved : typed ? '' : w.planBad}</span>
              <Quiet size="s" disabled={!typed || saving || !connection} onClick={() => void save()}>
                {w.planSave}
              </Quiet>
            </div>
          ) : null}
        </>
      ) : null}
      {last ? (
        <details className={f.journal}>
          <summary className={f.quiet}>{journalLine(last)}</summary>
          {decisions.length > 1 ? (
            <ul className={f.journalList} aria-label={w.journal}>
              {decisions.slice(1).map((decision) => (
                <li key={`${decision.at}-${decision.code}`}>
                  <span>{digits(decisionWords(decision, w), lang)}</span>
                  <span className={f.quiet}>{tail(decision)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <SourceCredit row shown={decisions.some((decision) => decision.figures.coingecko !== undefined)} />
        </details>
      ) : null}
    </div>
  );
}
