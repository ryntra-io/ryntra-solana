'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { CheckBlockRow, MarketCheckBlocks } from '@/lib/assistant/changed/market-check.server';
import { Action, Icon, Kick, Panel, QuietLink, SourceCredit, Title } from '@/terminal/ui';
import { WATCH_WORDS } from './words';
import wcss from './watch.module.css';

type CheckApiResponse = Readonly<{
  computedAt: string;
  check?: MarketCheckBlocks;
}>;

function formatClock(iso: string, locale: 'en' | 'uk'): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(ms));
}

function CheckList({ rows, empty }: { rows: readonly CheckBlockRow[]; empty: string }) {
  if (rows.length === 0) return <p className={wcss.mutedLine}>{empty}</p>;
  return (
    <div className={wcss.rows}>
      {rows.map((row) => (
        <Link key={row.id} href={row.href} className={wcss.checkRow}>
          <span className={wcss.rowMain}>
            <span className={wcss.rowTitle}>{row.name}</span>
            <span className={wcss.rowDetail}>{row.why}</span>
          </span>
          <span className={wcss.checkFigureCol}>
            <span className={wcss.rowFigure} data-tone={row.tone === 'neutral' ? undefined : row.tone}>
              {row.keyFigure}
            </span>
            {row.secondaryFigure ? <span className={wcss.checkSubFig}>{row.secondaryFigure}</span> : null}
          </span>
        </Link>
      ))}
    </div>
  );
}

/**
 * 3-block «Перевірити ринок» view: Perps (Phoenix) · Coins (Solana pools via CoinGecko) · Predictions (Daily call & closing pari).
 * Strictly read-only — carries one amber CTA («Refresh check») and links directly to each terminal screen.
 */
export function MarketCheckPanel() {
  const w = useWords(WATCH_WORDS);
  const lang = useLang();
  const locale = lang === 'uk' ? 'uk' : 'en';
  const [blocks, setBlocks] = useState<MarketCheckBlocks | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setBusy(true);
    setFailed(false);
    const qs = new URLSearchParams({ mode: 'check', locale });
    if (tick > 0) qs.set('refresh', '1');
    void fetch(`/api/changed?${qs.toString()}`, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: ctrl.signal,
    })
      .then(async (res) => {
        if (!alive) return;
        if (!res.ok) {
          setFailed(true);
          setBusy(false);
          return;
        }
        const body = (await res.json().catch(() => null)) as CheckApiResponse | null;
        if (!alive) return;
        if (!body?.check) {
          setFailed(true);
        } else {
          setBlocks(body.check);
        }
        setBusy(false);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setBusy(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [locale, tick]);

  return (
    <div data-terminal="market-check">
      <Panel tone="hi" pad="l" gap={16} label={w.checkHead}>
        <div className={wcss.checkTop}>
          <div className={wcss.rowMain}>
            <Title as="h2">{w.checkHead}</Title>
            <p className={wcss.mutedLine}>
              {blocks ? `${w.checkSub} · ${w.checkUpdated(formatClock(blocks.computedAt, locale))}` : w.checkSub}
            </p>
          </div>
          <Action full={false} busy={busy} disabled={busy} onClick={() => setTick((n) => n + 1)}>
            {w.checkRefresh}
          </Action>
        </div>

        {failed ? <p className={wcss.statusNote} data-tone="down">{w.changedFailed}</p> : null}

        <div className={wcss.checkGrid}>
          {/* Block 1: Perps (Phoenix) */}
          <Panel gap={12} label={w.blockPerps}>
            <Kick>{w.blockPerps}</Kick>
            <CheckList
              rows={blocks?.perps.rows ?? []}
              empty={
                busy
                  ? w.changedLoading
                  : blocks?.perps.status === 'stand_aside'
                    ? w.perpsStandAside
                    : w.perpsUnavailable
              }
            />
            <div className={wcss.checkFoot}>
              <QuietLink size="s" href="/futures/today">
                {w.perpsOpenToday}
                <Icon name="arrow" size="s" />
              </QuietLink>
            </div>
          </Panel>

          {/* Block 2: Coins (Solana active & fresh pools) */}
          <Panel gap={12} label={w.blockCoins}>
            <Kick>{w.blockCoins}</Kick>
            <CheckList rows={blocks?.coins.rows ?? []} empty={busy ? w.changedLoading : w.coinsEmpty} />
            <div className={wcss.checkFoot}>
              <SourceCredit source="coingecko" shown={Boolean(blocks?.coins.coingeckoUsed)} />
            </div>
          </Panel>

          {/* Block 3: Predictions (Daily call & closing pari) */}
          <Panel gap={12} label={w.blockPredictions}>
            <Kick>{w.blockPredictions}</Kick>
            <CheckList rows={blocks?.predictions.rows ?? []} empty={busy ? w.changedLoading : w.predictionsEmpty} />
            <div className={wcss.checkFoot}>
              <QuietLink size="s" href="/predictions">
                {w.predictionsOpen}
                <Icon name="arrow" size="s" />
              </QuietLink>
            </div>
          </Panel>
        </div>
      </Panel>
    </div>
  );
}
