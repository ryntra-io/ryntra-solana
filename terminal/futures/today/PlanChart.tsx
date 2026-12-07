'use client';

import type { Candidate } from '@/lib/futures-brief/types';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { CHART_TALL, labelsOf, pictureOf } from './chart';
import { planPlaces, priceAt } from './sentences';
import { TODAY } from './words';
import t from './today.module.css';

/**
 * A candidate's plan on its price: the last two days by the hour, the entry zone as a band, the stop and the target as
 * lines, the levels it stands on — and beside the plot its price scale: the target, the zone, the stop and the price
 * now, each named at its own height, nothing over the price's line. A still picture of the same bars the levels were
 * read from (whose bars and when — in the card's sources); the full chart is the market's own desk, one tap away.
 */
export function PlanChart({ candidate }: { candidate: Candidate }) {
  const w = useWords(TODAY);
  const lang = useLang();
  const bars = candidate.bars?.bars ?? [];
  const picture = pictureOf(bars, candidate.plan, candidate.levels);
  const places = planPlaces(candidate.plan);
  if (!picture) return <div className={t.chart} aria-hidden="true" />;
  const pct = (y: number) => `${(y / CHART_TALL) * 100}%`;
  const name = { target: w.chartTarget, zone: w.chartZone, stop: w.chartStop, now: w.chartNow };
  return (
    <figure className={t.chart} aria-label={w.chartLabel(candidate.symbol)} data-today-chart="">
      <div className={t.plot}>
        <svg className={t.chartSvg} viewBox={`0 0 100 ${CHART_TALL}`} preserveAspectRatio="none" aria-hidden="true">
          <rect className={t.zone} x={0} width={100} y={picture.zone.top} height={Math.max(0.6, picture.zone.bottom - picture.zone.top)} />
          {picture.lines.map((line) => (
            <line key={`${line.kind}:${line.price}`} className={t.line} data-kind={line.kind} x1={0} x2={100} y1={line.y} y2={line.y} />
          ))}
          {picture.bars.map((bar) => (
            <line key={bar.x} className={t.bar} data-up={bar.up ? '' : undefined} x1={bar.x} x2={bar.x} y1={bar.top} y2={bar.bottom} />
          ))}
          <polyline className={t.close} points={picture.path} />
        </svg>
      </div>
      <div className={t.scale} data-today-scale="">
        {labelsOf(picture).map((label) => (
          <span key={label.kind} className={t.tick} data-kind={label.kind} style={{ top: pct(label.at) }}>
            <span className={t.tickName}>{name[label.kind]}</span>
            {label.price !== null ? <b className={t.tickPrice}>{priceAt(label.price, places, lang)}</b> : null}
          </span>
        ))}
      </div>
    </figure>
  );
}
