'use client';

import { useId, useMemo } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { perpPrice } from '@/terminal/futures/figures';
import type { BetLeg, PerpLeg } from './model';
import { AXIS_CHARS, axisUsd, labelRows, payoffOf, type PayoffMark, type PayoffPoint } from './payoff';
import { PAYOFF } from './payoff-words';
import h from './hedge.module.css';

/* The picture's own units: it scales to the ticket's width, a unit near a pixel on a desk and on a phone. */
const W = 340;
const RIGHT = 6;
const TOP = 8;
const PLOT = 112;
const ROW = 28;
/** A name's width under the axis, per letter, at the micro type: a little wider than the face, so two never touch. */
const LETTER = 6.6;
/** The dollar axis's figures stand right-aligned this far left of the plot. */
const AXIS_GAP = 6;
/** Room left of the plot for the widest figure the axis writes. */
const GUTTER = Math.ceil(AXIS_GAP + AXIS_CHARS * LETTER);

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signedUsd = (value: number) => `${value < 0 ? '−' : '+'}${usd(Math.abs(value))}`;

const pathOf = (points: readonly PayoffPoint[], x: (price: number) => number, y: (value: number) => number) =>
  points.map((point, i) => `${i ? 'L' : 'M'}${x(point.price).toFixed(2)} ${y(point.usd).toFixed(2)}`).join(' ');

/**
 * What the position comes to at every price the coin may stand at when the bet's market ends: the perp alone (a quiet
 * dashed line) and the perp with the bet (mint over zero, flare under it), the entry, the line and the exit named under
 * the axis. The bet pays on the price at the end, so the second line steps exactly at the line and runs parallel to the
 * perp on both sides. With `at`, one plain line under it: under (over) the line at that moment the bet pays this, and
 * costs that. Still — no motion.
 */
export function PayoffChart({ perp, bet, tickUsd, kind, at = null }: { perp: PerpLeg; bet: BetLeg; tickUsd: number | null; kind: 'floor' | 'bet'; at?: string | null }) {
  const w = useWords(PAYOFF);
  const lang = useLang();
  const raw = useId();
  const id = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  const chart = useMemo(() => payoffOf(perp, bet), [perp, bet]);
  if (!chart) return null;

  const x = (price: number) => GUTTER + ((price - chart.lo) / (chart.hi - chart.lo)) * (W - GUTTER - RIGHT);
  const y = (value: number) => TOP + ((chart.high - value) / (chart.high - chart.low)) * PLOT;
  const zero = y(0);
  const bottom = TOP + PLOT;

  const tag = (mark: PayoffMark) => (mark.kind === 'line' ? (kind === 'floor' ? w.floor : w.line) : w[mark.kind]);
  // The ticket's own estimate of the liquidation carries «≈» until Phoenix's figure comes.
  const about = (mark: PayoffMark) => (mark.approx ? '≈' : '');
  const names = chart.marks.map((mark) => ({ mark, tag: tag(mark), price: `${about(mark)}${perpPrice(mark.price, tickUsd, lang)}` }));
  const rows = labelRows(
    names.map((name) => ({ x: x(name.mark.price), width: Math.max(name.tag.length, name.price.length) * LETTER })),
    W,
  );
  const rowCount = Math.max(1, ...rows.map((one) => one.row + 1));
  const height = bottom + 6 + rowCount * ROW;

  // The dollar axis: zero, and the highest and lowest figures where they stand clear of it.
  const values = [...chart.perp, ...chart.total].map((point) => point.usd);
  const ticks = [0, Math.max(...values), Math.min(...values)].filter((value, i) => i === 0 || Math.abs(y(value) - zero) >= 14);

  const legend = kind === 'floor' ? w.withFloor : w.withBet;
  const figures = { entry: chart.at.entry, line: chart.at.line, exit: chart.at.exit };
  // The picture in words: at each named price, the perp alone and with the bet.
  const said = names
    .map((name) => {
      const one = name.mark.kind === 'entry' ? figures.entry : name.mark.kind === 'line' ? figures.line : figures.exit;
      // English figures throughout, turned to the language's once: a price already in Ukrainian digits is not read twice.
      const price = `${about(name.mark)}${perpPrice(name.mark.price, tickUsd, 'en')}`;
      return one ? `${name.tag} ${price}: ${w.perp} ${signedUsd(one.perp)}, ${legend} ${signedUsd(one.total)}` : `${name.tag} ${price}`;
    })
    .join('; ');
  const label = digits(`${w.label}. ${said}`, lang);
  return (
    <div className={h.payoff} data-payoff={kind} data-payoff-line={chart.line} data-payoff-at={JSON.stringify(figures, (_, value) => (typeof value === 'number' ? Math.round(value * 100) / 100 : value))}>
      <div className={h.legend} aria-hidden="true">
        <span className={h.key}>
          <svg className={h.swatch} viewBox="0 0 16 4">
            <line x1="0" y1="2" x2="16" y2="2" className={h.pPerp} />
          </svg>
          {w.perp}
        </span>
        <span className={h.key}>
          <svg className={h.swatch} viewBox="0 0 16 4">
            <line x1="0" y1="2" x2="8" y2="2" className={h.pUp} />
            <line x1="8" y1="2" x2="16" y2="2" className={h.pDown} />
          </svg>
          {legend}
        </span>
      </div>
      <svg className={h.chart} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label}>
        <defs>
          <clipPath id={`${id}-up`}>
            <rect x={GUTTER} y={0} width={W - GUTTER} height={zero} />
          </clipPath>
          <clipPath id={`${id}-down`}>
            <rect x={GUTTER} y={zero} width={W - GUTTER} height={height - zero} />
          </clipPath>
        </defs>
        {names.map((name, i) => {
          const at = x(name.mark.price);
          const labelTop = bottom + 6 + rows[i]!.row * ROW;
          return <line key={`g-${name.mark.kind}`} x1={at} y1={TOP} x2={at} y2={labelTop} className={name.mark.kind === 'line' ? h.pGuideLine : h.pGuide} />;
        })}
        <line x1={GUTTER} y1={zero} x2={W - RIGHT} y2={zero} className={h.pZero} />
        {ticks.map((value, i) => (
          <text key={`t-${i}`} x={GUTTER - AXIS_GAP} y={y(value) + 4} textAnchor="end" className={h.pAxis}>
            {digits(axisUsd(value), lang)}
          </text>
        ))}
        <path d={pathOf(chart.perp, x, y)} className={h.pPerp} />
        <path d={pathOf(chart.total, x, y)} className={h.pUp} clipPath={`url(#${id}-up)`} />
        <path d={pathOf(chart.total, x, y)} className={h.pDown} clipPath={`url(#${id}-down)`} />
        {names.map((name, i) => {
          const place = rows[i]!;
          const width = Math.max(name.tag.length, name.price.length) * LETTER;
          const centre = place.left + width / 2;
          const top = bottom + 6 + place.row * ROW;
          return (
            <g key={`n-${name.mark.kind}`} data-payoff-mark={name.mark.kind}>
              <text x={centre} y={top + 11} textAnchor="middle" className={h.pTag}>
                {name.tag}
              </text>
              <text x={centre} y={top + 24} textAnchor="middle" className={h.pPrice}>
                {name.price}
              </text>
            </g>
          );
        })}
      </svg>
      {at ? (
        <p className={h.headline} data-payoff-headline="">
          {digits(w.headline(chart.edge,perpPrice(chart.line, tickUsd, 'en'), at, usd(bet.wins), usd(bet.stake)), lang)}
        </p>
      ) : null}
    </div>
  );
}
