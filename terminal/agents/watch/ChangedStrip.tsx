'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { proofCanAct, revalidateWalletFact, subscribeWalletFact, unknownWalletFact, walletFact } from '@/lib/account/wallet-proof-store.client';
import type { ChangedRow } from '@/lib/assistant/changed/collect';
import { startSaved, useSaved } from '@/terminal/market/saved';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Chip, Icon, Kick, Quiet, QuietLink } from '@/terminal/ui';
import { WATCH_WORDS } from './words';
import wcss from './watch.module.css';

const SEEN_STORAGE_PREFIX = 'ryntra.changed.seen.v1:';
const FALLBACK_SPAN_MS = 24 * 3_600_000;

type ChangedResponse = Readonly<{
  owner: string | null;
  sinceMs: number;
  computedAt: string;
  headline: string;
  items: readonly ChangedRow[];
}>;

function storageKey(owner: string | null): string {
  return `${SEEN_STORAGE_PREFIX}${owner ?? 'public'}`;
}

function readSinceMs(owner: string | null): number {
  try {
    const raw = window.localStorage.getItem(storageKey(owner));
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= Date.now()) return parsed;
  } catch {
    /* ignore storage errors */
  }
  return Date.now() - FALLBACK_SPAN_MS;
}

function recordSeenNow(owner: string | null): void {
  try {
    window.localStorage.setItem(storageKey(owner), String(Date.now()));
  } catch {
    /* ignore storage errors */
  }
}

/**
 * Compact «Що змінилося» strip mounted on Market (desktop + mobile) and mobile Agent tab.
 * - When `mobileOnly` is true, checks `useNarrow()` before rendering or running any effect/fetch on desktop.
 * - Never shows an amber CTA so the host screen keeps strictly one primary action.
 * - Strictly isolates per-wallet data and clears personal state on wallet switch/disconnect/error.
 */
export function ChangedStrip({ mobileOnly = false, compact = false }: { mobileOnly?: boolean; compact?: boolean }) {
  const narrow = useNarrow();
  if (mobileOnly && !narrow) return null;
  return <ChangedStripBody compact={compact} />;
}

/** The rows the strip keeps room for while its read is on its way: as many as the market's answer usually holds. */
const WAIT_ROWS = [0, 1, 2, 3] as const;

function ChangedStripBody({ compact }: { compact: boolean }) {
  const w = useWords(WATCH_WORDS);
  const lang = useLang();
  const locale = lang === 'uk' ? 'uk' : 'en';
  const connection = useWallet((st) => st.connection);
  const fact = useSyncExternalStore(subscribeWalletFact, walletFact, unknownWalletFact);
  const savedMints = useSaved((st) => st.mints);
  const owner = connection?.address ?? null;
  const provenHere = owner !== null && proofCanAct(fact, owner);
  const savedKey = savedMints.slice(0, 20).join(',');
  const effectiveFactStatus = owner ? fact.status : 'guest';
  const effectiveSavedKey = owner && provenHere ? savedKey : '';

  const [data, setData] = useState<ChangedResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seqRef = useRef(0);
  const seenRenderedRef = useRef(false);

  useEffect(() => startSaved(), []);

  /* Record seen cursor cleanly when leaving the page (only if this wallet actually viewed rendered rows). */
  useEffect(() => {
    const onHide = () => {
      if (seenRenderedRef.current) recordSeenNow(owner);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
    };
  }, [owner]);

  useEffect(() => {
    const mySeq = ++seqRef.current;
    const ctrl = new AbortController();
    seenRenderedRef.current = false;
    /* Always clear prior wallet/locale payload immediately so previous account data never lingers. */
    setData(null);
    setFailed(false);

    const run = async () => {
      let usePersonal = provenHere;
      if (owner && effectiveFactStatus !== 'known') {
        const refreshed = await revalidateWalletFact().catch(() => walletFact());
        if (seqRef.current !== mySeq) return;
        usePersonal = proofCanAct(refreshed, owner);
      }

      const qs = new URLSearchParams({ locale });
      if (usePersonal && owner) {
        qs.set('personal', '1');
        qs.set('wallet', owner);
        qs.set('since', String(readSinceMs(owner)));
        if (effectiveSavedKey) qs.set('saved', effectiveSavedKey);
      }
      const res = await fetch(`/api/changed?${qs.toString()}`, {
        headers: { accept: 'application/json' },
        cache: usePersonal ? 'no-store' : 'default',
        credentials: 'same-origin',
        signal: ctrl.signal,
      }).catch(() => null);
      if (seqRef.current !== mySeq) return;
      if (!res || !res.ok) {
        setData(null);
        setFailed(true);
        return;
      }
      const body = (await res.json().catch(() => null)) as ChangedResponse | null;
      if (seqRef.current !== mySeq) return;
      if (!body || !Array.isArray(body.items)) {
        setData(null);
        setFailed(true);
        return;
      }
      /* Unconditionally drop any response whose owner does not match the active wallet. */
      if (body.owner !== null && body.owner !== owner) {
        setData(null);
        return;
      }
      setData(body);
      seenRenderedRef.current = true;
    };

    void run();
    return () => {
      ctrl.abort();
    };
  }, [locale, owner, provenHere, effectiveFactStatus, effectiveSavedKey, attempt]);

  const scopeLabel = (scope: ChangedRow['scope']) =>
    scope === 'own' ? w.scopeOwn : scope === 'coins' ? w.scopeCoins : w.scopeMarket;

  const scopeTone = (scope: ChangedRow['scope']): 'warn' | 'ok' | 'plain' =>
    scope === 'own' ? 'warn' : scope === 'coins' ? 'ok' : 'plain';

  return (
    <section className={wcss.strip} aria-label={w.changedKick} data-terminal="changed-strip" data-compact={compact ? '' : undefined}>
      <div className={wcss.stripHead}>
        <div className={wcss.stripTitleGroup}>
          <Kick>{w.changedKick}</Kick>
          <p className={wcss.stripHeadline}>
            {failed ? w.changedFailed : data ? data.headline : w.changedLoading}
          </p>
        </div>
        {!compact ? (
          <div className={wcss.stripActions}>
            <QuietLink size="s" href="/agent?ai=watch&tab=check">
              {w.checkLink}
            </QuietLink>
            <QuietLink size="s" href="/agent?ai=watch">
              {w.watchLink}
            </QuietLink>
          </div>
        ) : null}
      </div>

      {failed ? (
        <div className={wcss.stripActions}>
          <Quiet size="s" onClick={() => setAttempt((n) => n + 1)}>
            {w.changedRetry}
          </Quiet>
        </div>
      ) : data && data.items.length > 0 ? (
        <div className={wcss.rows}>
          {data.items.map((item) => (
            <Link key={item.id} href={item.href} className={wcss.row}>
              <span className={wcss.rowScope}>
                <Chip tone={scopeTone(item.scope)}>{scopeLabel(item.scope)}</Chip>
              </span>
              <span className={wcss.rowMain}>
                <span className={wcss.rowTitle}>{item.title}</span>
                <span className={wcss.rowDetail}>{item.detail}</span>
              </span>
              <span className={wcss.rowFigure} data-tone={item.tone === 'neutral' ? undefined : item.tone}>
                {item.figure}
              </span>
              <span className={wcss.rowArrow} aria-hidden="true">
                <Icon name="arrow" size="s" />
              </span>
            </Link>
          ))}
        </div>
      ) : data ? (
        <p className={wcss.mutedLine}>{w.changedEmpty}</p>
      ) : (
        // While the read is on its way the rows' place is kept: the tiles and the Pulse under the strip do
        // not jump down when the rows come.
        <div className={wcss.rows} aria-hidden="true" data-wait="">
          {WAIT_ROWS.map((n) => (
            <span key={n} className={`${wcss.row} ${wcss.rowWait}`}>
              <span className={wcss.rowScope} />
              <span className={wcss.rowMain}>
                <span className={wcss.rowTitle}>{'\u00a0'}</span>
                <span className={wcss.rowDetail}>{'\u00a0'}</span>
              </span>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
