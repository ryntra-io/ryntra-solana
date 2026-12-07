'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { deviceRisk } from '@/terminal/futures/brief/useBrief';
import { futuresHref } from '@/terminal/futures/market';
import { leaveFill } from '@/terminal/futures/prefill';
import { Info, Quiet } from '@/terminal/ui';
import { CANDLES_API, type CallView } from './model';
import { callFill, callPlanOf, markBarsOf } from '@/terminal/futures/call-plan';
import { CALLS } from './words';
import c from './calls.module.css';

type State = 'idle' | 'counting' | 'failed' | 'none';

async function barsOf(asset: string, timeframe: '1h' | '5m'): Promise<ReturnType<typeof markBarsOf>> {
  const response = await fetch(`${CANDLES_API}?${new URLSearchParams({ symbol: asset, tf: timeframe })}`, { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!response.ok) throw new Error(String(response.status));
  return markBarsOf(await response.json());
}

/**
 * «Open a perp with a plan» — the call's second action, quiet beside its one amber stake: the agent's view as a long or
 * a short, its stop where the call is wrong and its target at the line or the next level of the day, counted from the
 * market's bars at the tap. The plan goes to the perp ticket, which sizes it from the person's risk; the person reads,
 * checks and signs it there. A market that does not answer says so in one line, and the tap reads it again.
 */
export function PerpPlan({ call, size = 'm' }: { call: Pick<CallView, 'n' | 'asset' | 'kind' | 'chanceBps' | 'threshold'>; size?: 'm' | 's' }) {
  const w = useWords(CALLS);
  const router = useRouter();
  const [state, setState] = useState<State>('idle');
  const open = async () => {
    if (state === 'counting') return;
    setState('counting');
    try {
      const [hours, fives] = await Promise.all([barsOf(call.asset, '1h'), barsOf(call.asset, '5m')]);
      const now = Date.now();
      const plan = hours && fives ? callPlanOf(call, hours, fives, now) : null;
      if (!plan) {
        setState('none');
        return;
      }
      leaveFill(callFill(call.asset, call.n, plan, deviceRisk(), now), now);
      router.push(futuresHref(call.asset));
    } catch {
      setState('failed');
    }
  };
  const said = state === 'failed' ? w.perpFailed : state === 'none' ? w.perpNone : null;
  return (
    <span className={c.perpPlan} data-call-perp={state}>
      <Quiet size="s" onClick={() => void open()} disabled={state === 'counting'} aria-busy={state === 'counting'}>
        {state === 'counting' ? w.perpCounting : size === 's' ? w.perpShort : w.perpPlan}
      </Quiet>
      {size === 'm' ? <Info label={w.perpAbout}>{w.perpInfo}</Info> : null}
      {said ? (
        <span className={c.perpSaid} role="status">
          {said}
        </span>
      ) : null}
    </span>
  );
}
