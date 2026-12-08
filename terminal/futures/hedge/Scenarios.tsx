'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { dollars, perpPrice } from '@/terminal/futures/figures';
import { Info } from '@/terminal/ui';
import type { Scenario, ScenarioKind } from './model';
import { FLOOR, HEDGE } from './words';
import h from './hedge.module.css';

/** A figure's tone: growth, loss, or nothing at all for a cent or less. */
const toneOf = (value: number | null): 'up' | 'down' | undefined => (value === null || Math.abs(value) < 0.005 ? undefined : value > 0 ? 'up' : 'down');

/**
 * The two legs side by side at the market's end — price · perp · bet · total, highest price first; a row whose total
 * is a loss carries a red rule at its edge, so the worst case is seen before it is read. Bet figures counted at the
 * side's price, not on the pool's curve, carry «≈» in their heading. Funding in one line; how it is counted behind «i».
 */
export function Scenarios({ rows, approx, tickUsd, columns = 'legs', liquidationApprox = false }: { rows: readonly Scenario[]; approx: boolean; tickUsd: number | null; columns?: 'legs' | 'floor'; liquidationApprox?: boolean }) {
  const w = useWords(HEDGE);
  const fw = useWords(FLOOR);
  // «With a floor»: the perp alone beside the perp with its floor — price · perp · with floor.
  const floor = columns === 'floor';
  const lang = useLang();
  const tag: Readonly<Record<ScenarioKind, string>> = { target: w.kTarget, entry: w.kEntry, line: w.kLine, stop: w.kStop, liquidation: w.kLiquidation };
  const about = approx ? '≈ ' : '';
  return (
    <div className={h.scenarios} data-hedge-scenarios={approx ? 'approx' : 'quote'} data-columns={columns}>
      <table className={h.table}>
        <thead>
          <tr>
            <th scope="col">{w.price}</th>
            <th scope="col">{floor ? fw.perpAlone : w.perp}</th>
            {floor ? null : <th scope="col">{`${about}${w.bet}`}</th>}
            <th scope="col">{`${about}${floor ? fw.withIt : w.total}`}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.kind} data-loss={row.total <= -0.005 ? '' : undefined} data-row={row.kind}>
              <th scope="row">
                <span className={h.tag}>{tag[row.kind]}</span>
                <span className={h.at}>{`${row.edge ? `${row.edge} ` : ''}${row.kind === 'liquidation' && liquidationApprox ? '≈' : ''}${perpPrice(row.price, tickUsd, lang)}`}</span>
              </th>
              <td data-tone={toneOf(row.perp)}>{dollars(row.perp, lang, true)}</td>
              {floor ? null : <td data-tone={toneOf(row.bet)}>{row.bet === null ? '—' : dollars(row.bet, lang, true)}</td>}
              <td data-tone={toneOf(row.total)} className={h.sum}>
                {dollars(row.total, lang, true)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={h.foot}>
        <span>{w.funding}</span>
        <Info label={w.outcomesAbout}>{w.outcomesInfo}</Info>
      </div>
    </div>
  );
}
