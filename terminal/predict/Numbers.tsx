'use client';

import { Fragment } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Figure, Info, Kick } from '@/terminal/ui';
import { numbersShown, ryntraShown, type RyntraShown } from './actions';
import { useNumbers, useRyntraNumbers } from './useShelf';
import { PREDICT } from './words';
import v from './predict.module.css';

/**
 * The program's numbers over the list, one row of figures at the list's own left line: open markets, markets in all,
 * what the pools hold, creators — each read from the program's accounts. What the chain does not give is not shown and
 * not estimated. The row keeps its height while it is read; a read that never came leaves no row of dashes behind, and
 * a program with no market yet no row of zeros.
 *
 * At the row's end, once people have acted through Ryntra: how many and the volume they put through this week (or, with
 * none this week, in all), read from the chain by Ryntra's mark; the breakdown and each newest action's signature are
 * behind its «i». No one yet — no band: zero is not drawn.
 */
export function Numbers() {
  const w = useWords(PREDICT);
  const lang = useLang();
  const read = useNumbers();
  const ryntra = useRyntraNumbers();
  const band = ryntra.value ? ryntraShown(ryntra.value) : null;
  const shown = read.value ? numbersShown(read.value) : null;
  // A read that never came, or a program with no market yet, has no numbers to say: a row of zeros is not a fact.
  const program = !(read.status === 'failed' && !read.value) && !(shown && shown.total === 0);
  if (!program && !band) return null;
  const cells: readonly (readonly [string, string | null])[] = program
    ? [
        [w.nOpen, shown ? String(shown.open) : null],
        [w.nTotal, shown ? String(shown.total) : null],
        [w.nHeld, shown?.held ?? null],
        [w.nCreators, shown ? String(shown.creators) : null],
      ]
    : [];
  return (
    <dl className={v.numbers} aria-label={w.numbers} data-predict-numbers={shown ? 'live' : 'reading'}>
      {cells.map(([label, value]) => (
        <div key={label} className={v.number}>
          <dt>
            <Kick>{label}</Kick>
          </dt>
          <dd>
            <Figure size="m" value={value === null ? w.none : digits(value, lang)} />
          </dd>
        </div>
      ))}
      {band ? <ThroughRyntra band={band} /> : null}
    </dl>
  );
}

function ThroughRyntra({ band }: { band: RyntraShown }) {
  const w = useWords(PREDICT);
  const lang = useLang();
  return (
    <div className={`${v.number} ${v.via}`} data-predict-ryntra={band.window}>
      <dt>
        <Kick>{w.via}</Kick>
      </dt>
      <dd className={v.viaLine}>
        <Figure size="m" value={digits(String(band.people), lang)} />
        <span className={v.viaWord}>{w.viaPeopleWord(band.people)}</span>
        <span className={v.viaWord} aria-hidden="true">
          ·
        </span>
        <Figure size="m" value={digits(band.volume, lang)} />
        <span className={v.viaWord}>{band.window === 'week' ? w.viaWeekWord : w.viaAllWord}</span>
        <span className={v.viaInfo}>
          <Info label={w.viaInfo}>
            <span className={v.infoLines}>
              <span className={v.viaTable}>
                <span />
                <Kick className={v.viaNum}>{w.viaWeekCol}</Kick>
                <Kick className={v.viaNum}>{w.viaAllCol}</Kick>
                {band.rows.map((row) => (
                  <Fragment key={row.word}>
                    <span>{w[row.word]}</span>
                    <span className={v.viaNum}>{digits(row.week, lang)}</span>
                    <span className={v.viaNum}>{digits(row.all, lang)}</span>
                  </Fragment>
                ))}
              </span>
              {band.recent.length > 0 ? (
                <span className={v.viaRecent}>
                  <Kick>{w.viaRecent}</Kick>
                  {band.recent.map((r) => (
                    <a key={r.signature} className={v.viaAct} href={`https://solscan.io/tx/${encodeURIComponent(r.signature)}`} target="_blank" rel="noopener noreferrer nofollow" aria-label={w.viaOpen(w[r.kind])}>
                      <span>{w[r.kind]}</span>
                      <span className={v.viaWhen}>{dateText(r.at * 1000, { day: 'numeric', month: 'short' }, lang)}</span>
                      <span className={v.viaNum}>{digits(r.usd, lang)}</span>
                      <span className={v.viaWhen}>{w.solscan}</span>
                    </a>
                  ))}
                </span>
              ) : null}
              <span>{w.viaSource}</span>
            </span>
          </Info>
        </span>
      </dd>
    </div>
  );
}
