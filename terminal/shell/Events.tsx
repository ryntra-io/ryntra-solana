'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { visibleEvents, type FeedEvent } from '@/city/lib/feed/feed';
import { ago } from '@/city/lib/feed/format';
import { hasNews, useFeedPanel } from '@/city/lib/feed/panel';
import { shownKinds } from '@/city/lib/feed/settings';
import { useFeed } from '@/city/lib/feed/store';
import { FEED, retell } from '@/city/lib/feed/words';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { spotIcon } from '@/city/lib/search/rank';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { proofCanAct, revalidateWalletFact, subscribeWalletFact, unknownWalletFact, walletFact } from '@/lib/account/wallet-proof-store.client';
import { terminalNoteHref } from '@/lib/assistant/changed/collect';
import type { InboxRecord } from '@/lib/monitoring/store';
import { shownText } from '@/lib/world/text-safety/clean';
import { lookalikeOf } from '@/lib/world/text-safety/lookalike';
import { logoChain } from '@/terminal/market/depth-view';
import { CoinLogo, Icon, Quiet, Tabs, cx } from '@/terminal/ui';
import { closePanel, openPanel, togglePanel, useFrame, useWhere } from './frame';
import { coinHref, shelfHref, shelfOn } from './shelves';
import { useDismiss } from './useDismiss';
import { useMarket } from './useMarket';
import { NARROW } from './useNarrow';
import { connectWallet } from './Wallet';
import { SHELL, WALLET } from './words';
import s from './shell.module.css';

/** Events in the panel at most. */
const LISTED = 8;
const MINE_LISTED = 12;
const MINE_POLL_MS = 90_000;

type BellTab = 'mine' | 'market';

type MineState = Readonly<{
  owner: string | null;
  status: 'idle' | 'loading' | 'proof' | 'ready';
  notes: readonly InboxRecord[];
  unread: number;
}>;

/** The time now, again every half minute, so «4 min» stays right without a read. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function connectFromBell(): void {
  closePanel('events');
  if (typeof window !== 'undefined' && window.matchMedia(NARROW).matches) openPanel('sheet');
  connectWallet();
}

/**
 * The events under the bell:
 * - «Мої» (Mine): personal inbox notes (Dozor, stops, orders, bots, tasks) from `/api/monitoring`, silently read only when wallet is proven.
 * - «Ринок» (Market): the city's own live market feed.
 * A quiet amber dot lights whenever either personal unread notes > 0 OR live market news arrived.
 */
export function Events() {
  const w = useWords(SHELL);
  const lang = useLang();
  const locale = lang === 'uk' ? 'uk' : 'en';
  const open = useFrame((st) => st.panel === 'events');
  const seen = useFeedPanel((st) => st.seen);
  const newest = useFeed((st) => (st.memory.events.length ? Math.max(...st.memory.events.map((event) => event.id)) : null));
  const connection = useWallet((st) => st.connection);
  const fact = useSyncExternalStore(subscribeWalletFact, walletFact, unknownWalletFact);
  const owner = connection?.address ?? null;
  const provenHere = owner !== null && proofCanAct(fact, owner);
  const wrap = useRef<HTMLDivElement>(null);

  const ownerRef = useRef<string | null>(owner);
  ownerRef.current = owner;
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const [mine, setMine] = useState<MineState>({ owner: null, status: 'idle', notes: [], unread: 0 });

  // The feed's driver after the screen: it brings the city's trade and launch engines with it, and the bell
  // has nothing to ring before the first events come anyway.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    void import('@/city/lib/feed/driver').then(({ startFeed }) => {
      if (!gone) stop = startFeed();
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  // The visit's first events are taken as seen; while the panel is open, so is everything that arrives.
  useEffect(() => {
    if (newest === null) return;
    if (open) useFeedPanel.setState((st) => ({ seen: Math.max(st.seen ?? 0, newest) }));
    else useFeedPanel.getState().settle(newest);
  }, [newest, open]);
  useDismiss(open, wrap, () => closePanel('events'));

  const refreshMine = useCallback(
    async (activeOwner: string) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const mySeq = ++seqRef.current;

      const currentFact = walletFact().status === 'known' ? walletFact() : await revalidateWalletFact().catch(() => walletFact());
      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return;
      if (!proofCanAct(currentFact, activeOwner)) {
        setMine({ owner: activeOwner, status: 'proof', notes: [], unread: 0 });
        return;
      }

      const res = await fetch('/api/monitoring', {
        headers: { accept: 'application/json', 'accept-language': locale },
        cache: 'no-store',
        credentials: 'same-origin',
        signal: ctrl.signal,
      }).catch(() => null);
      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return;
      if (!res) {
        setMine((prev) => (prev.status === 'loading' ? { owner: activeOwner, status: 'ready', notes: [], unread: 0 } : prev));
        return;
      }
      if (res.status === 401) {
        await revalidateWalletFact({ fresh: true }).catch(() => null);
        if (seqRef.current === mySeq && ownerRef.current === activeOwner) {
          setMine({ owner: activeOwner, status: 'proof', notes: [], unread: 0 });
        }
        return;
      }
      if (!res.ok) {
        setMine((prev) => (prev.status === 'loading' ? { owner: activeOwner, status: 'ready', notes: [], unread: 0 } : prev));
        return;
      }

      const headerWallet = res.headers.get('x-ryntra-wallet');
      const body = (await res.json().catch(() => null)) as { recent?: readonly InboxRecord[]; unread?: number } | null;
      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return;
      if (!body || !Array.isArray(body.recent)) {
        setMine((prev) => (prev.status === 'loading' ? { owner: activeOwner, status: 'ready', notes: [], unread: 0 } : prev));
        return;
      }

      /* Strictly reject any response carrying another wallet's cookie identity or notes so stale sessions never leak. */
      if (headerWallet !== activeOwner || body.recent.some((row) => row.owner !== activeOwner)) {
        await revalidateWalletFact({ fresh: true }).catch(() => null);
        if (seqRef.current === mySeq && ownerRef.current === activeOwner) {
          setMine({ owner: activeOwner, status: 'proof', notes: [], unread: 0 });
        }
        return;
      }

      const ownNotes = body.recent.slice(0, MINE_LISTED);
      const ownUnread = body.recent.filter((row) => row.unread).length;
      setMine({ owner: activeOwner, status: 'ready', notes: ownNotes, unread: ownUnread });
    },
    [locale],
  );

  /* Clear prior wallet notes on switch/disconnect; poll silently while proven. */
  useEffect(() => {
    abortRef.current?.abort();
    seqRef.current += 1;
    if (!owner) {
      setMine({ owner: null, status: 'idle', notes: [], unread: 0 });
      return;
    }
    setMine({ owner, status: 'loading', notes: [], unread: 0 });
    void refreshMine(owner);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshMine(owner);
    }, MINE_POLL_MS);
    return () => {
      abortRef.current?.abort();
      window.clearInterval(timer);
    };
  }, [owner, provenHere, refreshMine]);

  /* Refresh personal inbox immediately when opening the bell. */
  useEffect(() => {
    if (open && owner) void refreshMine(owner);
  }, [open, owner, refreshMine]);

  const markRead = useCallback((noteId: string) => {
    setMine((prev) => {
      const target = prev.notes.find((row) => row.id === noteId);
      if (!target || !target.unread) return prev;
      return {
        ...prev,
        notes: prev.notes.map((row) => (row.id === noteId ? { ...row, unread: false } : row)),
        unread: Math.max(0, prev.unread - 1),
      };
    });
    void fetch('/api/monitoring', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ read: noteId }),
    }).catch(() => undefined);
  }, []);

  const proveAndLoad = useCallback(async () => {
    if (!connection) return;
    const out = await proveWallet(connection).catch(() => ({ ok: false as const }));
    if (!out.ok || ownerRef.current !== connection.address) return;
    await revalidateWalletFact({ fresh: true }).catch(() => null);
    await refreshMine(connection.address);
  }, [connection, refreshMine]);

  const news = hasNews(seen, newest) || mine.unread > 0;
  return (
    <div className={s.anchor} ref={wrap}>
      <button type="button" className={s.iconBtn} data-terminal="bell" aria-label={news ? w.eventsNew : w.events} aria-expanded={open} aria-haspopup="dialog" onClick={() => togglePanel('events')}>
        <Icon name="bell" />
        {news ? <span className={s.pip} aria-hidden="true" /> : null}
      </button>
      {open ? <EventsPanel mine={mine} onMarkRead={markRead} onProve={() => void proveAndLoad()} /> : null}
    </div>
  );
}

function EventsPanel({
  mine,
  onMarkRead,
  onProve,
}: {
  mine: MineState;
  onMarkRead: (id: string) => void;
  onProve: () => void;
}) {
  const w = useWords(SHELL);
  const ww = useWords(WALLET);
  const f = useWords(FEED);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const settings = useFeed((st) => st.settings);
  const events = useFeed((st) => st.memory.events);
  // No market read yet: the panel shows where the events will stand, never «quiet» before it has looked.
  const waiting = useFeed((st) => st.memory.readAt === null);
  const list = useMemo(() => visibleEvents(events, shownKinds(settings), LISTED), [events, settings]);
  const now = useNow();

  /* Default to «Mine» when connected and personal notes/unread exist, else «Market». */
  const [tab, setTab] = useState<BellTab>(() => (mine.unread > 0 ? 'mine' : 'market'));

  const mineLabel = mine.unread > 0 ? w.eventsMineCount(digits(String(mine.unread), lang)) : w.eventsMine;

  return (
    <div className={cx(s.pop, s.events)} role="dialog" aria-label={w.events}>
      <div className={s.popHead}>
        <span>{w.events}</span>
        <button type="button" className={s.closeBtn} aria-label={w.close} onClick={() => closePanel('events')}>
          <Icon name="close" size="s" />
        </button>
      </div>
      <div className={s.eventsTabs}>
        <Tabs
          bare
          label={w.events}
          value={tab}
          onChange={setTab}
          items={[
            { id: 'mine', label: mineLabel },
            { id: 'market', label: w.eventsMarket },
          ]}
        />
      </div>

      {tab === 'mine' ? (
        <>
          {!connection ? (
            <div className={s.eventsEmptyBox}>
              <p className={s.quietLine}>{w.eventsConnectLine}</p>
              <Quiet size="s" onClick={connectFromBell}>
                {ww.connect}
              </Quiet>
            </div>
          ) : mine.status === 'loading' ? (
            <div className={s.bones} aria-busy="true">
              <span />
              <span />
            </div>
          ) : mine.status === 'proof' ? (
            <div className={s.eventsEmptyBox}>
              <p className={s.quietLine}>{w.eventsProveLine}</p>
              <Quiet size="s" onClick={onProve}>
                {w.eventsProveBtn}
              </Quiet>
            </div>
          ) : mine.notes.length > 0 ? (
            mine.notes.map((note) => {
              const atMs = Date.parse(note.createdAt);
              const when = Number.isFinite(atMs) ? sayAgo(ago(atMs, now), f) : '';
              return (
                <Link
                  key={note.id}
                  href={terminalNoteHref(note)}
                  className={cx(s.event, s.eventLink, s.mineRow)}
                  data-unread={note.unread ? 'true' : undefined}
                  onClick={() => {
                    onMarkRead(note.id);
                    closePanel('events');
                  }}
                >
                  <span className={s.mineBar} data-unread={note.unread ? 'true' : undefined} aria-hidden="true" />
                  <span className={s.eventWords}>
                    <span className={s.eventTitle}>{note.title}</span>
                    <span className={s.mineReason}>{note.reason}</span>
                  </span>
                  {when ? (
                    <time className={s.eventTime} dateTime={note.createdAt}>
                      {when}
                    </time>
                  ) : null}
                </Link>
              );
            })
          ) : (
            <p className={s.quietLine}>{w.eventsMineQuiet}</p>
          )}
          <div className={s.eventsFoot}>
            <Link href="/agent?ai=watch" className={s.eventsFootLink} onClick={() => closePanel('events')}>
              <span>{w.eventsOpenWatch}</span>
              <Icon name="arrow" size="s" />
            </Link>
          </div>
        </>
      ) : list.length ? (
        list.map((event) => <EventRow key={event.id} event={event} now={now} />)
      ) : waiting ? (
        <div className={s.bones} aria-busy="true">
          <span />
          <span />
          <span />
        </div>
      ) : (
        <p className={s.quietLine}>{w.quiet}</p>
      )}
    </div>
  );
}

/** «4 min», «2 h», «now» in the language on screen. */
function sayAgo(short: string, f: (typeof FEED)['en']): string {
  const m = /^(\d+)([mhd])$/.exec(short);
  if (!m) return f.now;
  const n = Number(m[1]);
  return m[2] === 'm' ? f.minutes(n) : m[2] === 'h' ? f.hours(n) : f.days(n);
}

/**
 * A new pool of a coin nobody verified: the city's feed keeps such a coin nameless, so the row names it from the
 * market's own read — its ticker as the search shows tickers (cleaned, never one that passes for a known coin's) —
 * with its logo through the engine's proxy, and says «unverified» quietly.
 */
function useLoosePool(event: FeedEvent): Readonly<{ ticker: string | null; logo: string | null; icon: string | null; mint: string }> | null {
  const towers = useMarket().towers;
  const mint = 'tower' in event.target ? event.target.tower : null;
  return useMemo(() => {
    if (event.kind !== 'pools' || !mint) return null;
    const tower = towers.find((each) => each.id === mint);
    if (!tower || tower.verified) return null;
    const cleaned = shownText(tower.symbol?.replace(/^\$+/u, ''), 'symbol', 16);
    const ticker = cleaned && !lookalikeOf(cleaned, mint) ? cleaned : null;
    return { ticker, logo: ticker ? spotIcon(mint, tower.icon) : null, icon: tower.icon, mint };
  }, [event.kind, mint, towers]);
}

function EventRow({ event, now }: { event: FeedEvent; now: number }) {
  const f = useWords(FEED);
  const lang = useLang();
  const { view } = useWhere();
  const loose = useLoosePool(event);
  // Written in English when it arrived; told in the language on screen.
  const said = retell(event.title, lang);
  const title = loose?.ticker ?? said;
  const line = loose?.ticker ? `${said} · ${retell(event.line, lang)}` : retell(event.line, lang);
  const when = sayAgo(ago(event.at, now), f);
  const symbol = event.title.replace(/^\$/, '');
  // A coin's event opens its screen in the Market, a pool's the Earn shelf — each once its shelf is on.
  const href =
    'tower' in event.target
      ? view === 'preview' || shelfOn('market')
        ? coinHref(event.target.tower, view)
        : null
      : view === 'preview' || shelfOn('earn')
        ? shelfHref('earn', view)
        : null;
  const body = (
    <>
      {loose ? (
        loose.ticker ? (
          <CoinLogo {...logoChain(loose.mint, loose.icon, loose.logo)} symbol={loose.ticker} />
        ) : (
          <span className={s.eventGlyph} aria-hidden="true">
            <Icon name="depth" size="s" />
          </span>
        )
      ) : (
        <CoinLogo src={event.image} symbol={symbol} />
      )}
      <span className={s.eventWords}>
        <span className={s.eventTitle}>{title}</span>
        <span className={s.eventLine}>{line}</span>
      </span>
      <time className={s.eventTime} dateTime={new Date(event.at).toISOString()}>
        {when}
      </time>
    </>
  );
  return href ? (
    <Link className={cx(s.event, s.eventLink)} href={href} data-tone={loose ? 'quiet' : event.tone} onClick={() => closePanel('events')}>
      {body}
    </Link>
  ) : (
    <div className={s.event} data-tone={loose ? 'quiet' : event.tone}>
      {body}
    </div>
  );
}
