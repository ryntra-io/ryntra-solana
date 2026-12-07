'use client';

import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useNow } from '@/terminal/predict/pari/usePari';
import { CoinLogo, Kick, Panel, QuietLink, cx } from '@/terminal/ui';
import { chanceText, endText, floorHref, leftText, nearestStep, type LadderLine } from './model';
import { LADDER } from './words';
import l from './ladder.module.css';

/**
 * «Today's ladder» over the «Predictions» shelf: one row per coin with open ladder markets — the coin, its end and the
 * time left, its thresholds from the lowest up, each with the pool's chance of «Yes» and each opening its market's page,
 * the one nearest the price quietly marked — and one quiet way to a long with a floor on that coin. Quiet only: the
 * shelf keeps its own amber action. With no ladder market the shelf draws nothing here.
 */
export function LadderStrip({ lines }: { lines: readonly LadderLine[] }) {
  const w = useWords(LADDER);
  const lang = useLang();
  const now = useNow(lines.length > 0) * 1000;
  if (lines.length === 0) return null;
  const units = { d: w.unitD, h: w.unitH, m: w.unitM, s: w.unitS };
  return (
    <Panel as="section" pad="none" className={l.ladder} label={w.title}>
      <div className={l.head}>
        <Kick>{w.title}</Kick>
      </div>
      <ul className={l.rows} aria-label={w.rows} data-ladder="">
        {lines.map((line) => {
          const near = nearestStep(line.steps);
          const left = leftText(line.endsAt, now, units);
          return (
            <li key={line.asset} className={l.row} data-ladder-coin={line.asset}>
              <div className={l.coin}>
                <CoinLogo src={null} symbol={line.asset} size="s" />
                <span className={l.coinText}>
                  <span className={l.symbol}>{line.asset}</span>
                  <span className={l.when}>
                    {digits(w.until(endText(line.endsAt, now, lang)), lang)}
                    {left ? <span className={l.left}>{digits(w.left(left), lang)}</span> : null}
                  </span>
                </span>
              </div>
              <div className={l.steps}>
                {line.steps.map((step, at) => {
                  const chance = chanceText(step.chance);
                  return (
                    <QuietLink
                      key={step.id}
                      href={step.href}
                      className={cx(l.step, at === near && l.near)}
                      label={`${w.above(line.asset, step.threshold)} · ${chance === null ? w.none : w.chanceOf(digits(chance, lang))}${at === near ? ` · ${w.near}` : ''}`}
                    >
                      <span className={l.level}>{digits(step.threshold, lang)}</span>
                      <span className={l.chance}>{chance === null ? w.none : digits(chance, lang)}</span>
                      <span className={l.bar} aria-hidden="true">
                        <span className={l.barYes} style={{ transform: `scaleX(${step.chance ?? 0})` }} />
                      </span>
                    </QuietLink>
                  );
                })}
              </div>
              <QuietLink size="s" href={floorHref(line.asset)} className={l.floor}>
                {w.floor}
              </QuietLink>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
