'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { SOL_RESERVE } from '@/lib/privacy/income/model';
import { walletNowOf } from '@/lib/privacy/income/hide';
import { PRIVATE_TEST, RING_SOL } from '@/lib/privacy/network';
import { loadPrivate } from '@/lib/privacy/sdk.client';
import { usePrivate, type PrivatePhase } from '@/lib/privacy/usePrivate';
import { Chip, Icon, Kick, Panel, PrivacyBand, Quiet, privateModeOpen, usePrivateMode } from '@/terminal/ui';
import { ARRIVAL_TOKENS, arrivalOf, hidden, openOfHoldings, openOfWallet, type Arrival, type OpenNow, type Seen } from './arrived';
import { lookAt, noteHidden } from './arrived-memory';
import { coinText } from './coins-view';
import { failureText, useStageLabel } from './stage';
import { PRIVATE } from './words';
import s from './private.module.css';

/** After a «Hide», the wallet is read again — and once more for a network that lags. */
const AFTER_MS = [1_500, 7_000] as const;
/** Coming back to the page reads the wallet again, at most this often. */
const AGAIN_MS = 30_000;
/** How long the read right before a signature may take; without it nothing is signed. */
const FRESH_MS = 10_000;
/** After an attempt the button waits for the wallet's next read — at most this long: a tap reads the wallet again anyway. */
const WAIT_MS = 15_000;

/** The main network's holdings, read anew: the store's next answer for `owner` after `since`, or null. */
function freshHoldings(owner: string, since: number): Promise<OpenNow | null> {
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => {
      off();
      resolve(null);
    }, FRESH_MS);
    off = useWallet.subscribe((st) => {
      const read = st.holdings;
      if (st.connection?.address !== owner) {
        clearTimeout(timer);
        off();
        resolve(null);
      } else if (read?.owner === owner && read.at >= since) {
        clearTimeout(timer);
        off();
        resolve(openOfHoldings(read));
      }
    });
    useWallet.getState().refreshHoldings();
  });
}

/**
 * What the open wallet can spend now, for `owner`; a way to read it again; and a read that answers with the wallet as it
 * stands this moment. The main network's wallet is the engine's holdings read (`useWallet`); the test network's is read
 * through the private balance's relay, as «Income» reads it (`walletNowOf`) — the holdings read the main network. Read
 * when the page opens, when the person comes back to it, right before a signature, and after a «Hide».
 */
function useOpenNow(owner: string | null) {
  const holdings = useWallet((st) => st.holdings);
  const [relayed, setRelayed] = useState<Readonly<{ owner: string; now: OpenNow }> | null>(null);
  const last = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const alive = useRef(true);

  const readFresh = useCallback(async (): Promise<OpenNow | null> => {
    if (!owner) return null;
    last.current = Date.now();
    if (!PRIVATE_TEST) return freshHoldings(owner, last.current);
    const wallet = await loadPrivate()
      .then((ctx) => walletNowOf(ctx, owner, ARRIVAL_TOKENS))
      .catch(() => null);
    if (!wallet || useWallet.getState().connection?.address !== owner) return null;
    const now = openOfWallet(wallet, SOL_RESERVE);
    if (alive.current) setRelayed({ owner, now });
    return now;
  }, [owner]);

  const reread = useCallback(
    (delays: readonly number[] = []) => {
      if (!alive.current) return;
      void readFresh();
      for (const ms of delays) timers.current.push(setTimeout(() => alive.current && void readFresh(), ms));
    },
    [readFresh],
  );

  useEffect(() => {
    alive.current = true;
    const pending = timers.current;
    return () => {
      alive.current = false;
      pending.forEach(clearTimeout);
      pending.length = 0;
    };
  }, []);

  useEffect(() => {
    if (!owner) return;
    // The main network's holdings were read as the wallet connected: read again only when they are not fresh.
    const held = useWallet.getState().holdings;
    if (PRIVATE_TEST || held?.owner !== owner || Date.now() - held.at >= AGAIN_MS) void readFresh();
    else last.current = Date.now();
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - last.current >= AGAIN_MS) void readFresh();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [owner, readFresh]);

  const now = useMemo(() => {
    if (!owner) return null;
    if (PRIVATE_TEST) return relayed?.owner === owner ? relayed.now : null;
    return holdings?.owner === owner ? openOfHoldings(holdings) : null;
  }, [owner, holdings, relayed]);
  return { now, reread, readFresh } as const;
}

/** Where arrivals count from for `owner`, looked at with each new read of the wallet (`arrived-memory.ts`). */
function useSeen(owner: string | null, now: OpenNow | null): readonly [Seen | null, (seen: Seen | null) => void] {
  const [seen, setSeen] = useState<Readonly<{ owner: string; seen: Seen | null }> | null>(null);
  useEffect(() => {
    if (!owner || !now) return;
    let live = true;
    void lookAt(owner, now).then((next) => live && setSeen({ owner, seen: next }), () => undefined);
    return () => {
      live = false;
    };
  }, [owner, now]);
  const set = useCallback(
    (next: Seen | null) => {
      if (owner) setSeen({ owner, seen: next });
    },
    [owner],
  );
  return [seen?.owner === owner ? seen.seen : null, set] as const;
}

/** Where the private balance stood after this panel asked the wallet, and the panel stays to say so. */
const SAID_AFTER: ReadonlySet<PrivatePhase> = new Set<PrivatePhase>(['cannot', 'elsewhere', 'failed']);

/**
 * On the home page, while the terminal is private: money that came to the open wallet (`arrived.ts`) stands
 * as one quiet «Hide» with its amount. One tap puts it into the private balance by the path «Hide» takes in «Portfolio»: one transaction to sign; a private balance not yet opened in this tab first takes its keys from the wallet,
 * as «Open» does there (a signed request, never a transaction). Right before the signature the wallet is read once more:
 * only the coin and the amount the button says go in. The band «others see» stands before the signature, what the ring shows behind its
 * «i». Once the hide landed the panel goes quietly; after any attempt the button waits for the wallet's next read, so
 * the same money is never offered twice. The rest of the home page works in the open, as the header says.
 *
 * Nothing while the terminal is public, without a wallet, without a private balance turned on, or with nothing that came.
 */
export function HideArrived() {
  const w = useWords(PRIVATE);
  const lang = useLang();
  const [mode] = usePrivateMode();
  const connection = useWallet((st) => st.connection);
  const owner = privateModeOpen() && mode === 'private' && connection ? connection.address : null;
  const { now, reread, readFresh } = useOpenNow(owner);
  const [seen, setSeen] = useSeen(owner, now);
  const offer = owner && now ? arrivalOf(seen, now) : null;
  const ours = usePrivate((st) => owner !== null && st.owner === owner);
  const phase = usePrivate((st) => st.phase);
  const busy = usePrivate((st) => st.busy);
  const failure = usePrivate((st) => st.failure);
  const stageLabel = useStageLabel(w);
  // `tried` — this panel asked the wallet: what went wrong is said here, never a failure of another screen's.
  const [tried, setTried] = useState(false);
  const [mine, setMine] = useState(false);
  // The read of the wallet an attempt ended on: the button waits for the next one.
  const [waits, setWaits] = useState<OpenNow | null>(null);
  // The read right before the signature did not answer: nothing was signed, and the panel says so.
  const [unread, setUnread] = useState(false);
  const nowRef = useRef(now);
  nowRef.current = now;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setWaits(null), WAIT_MS);
    return () => clearTimeout(timer);
  }, [waits]);

  // The private balance is followed only once something came: the home page loads nothing of it before.
  const wallet = connection?.wallet ?? null;
  const asked = offer !== null;
  useEffect(() => {
    if (asked && wallet && owner) usePrivate.getState().follow(wallet, owner);
  }, [asked, wallet, owner]);
  useEffect(() => {
    setTried(false);
    setWaits(null);
    setUnread(false);
  }, [owner]);

  const can = phase === 'ready' || phase === 'locked';
  if (!offer || !owner || !ours || !(mine || can || (tried && SAID_AFTER.has(phase)))) return null;

  /**
   * One tap: the keys if the private balance is not open in this tab, the wallet read once more, then the hide — only of
   * the coin and the amount the button says. Anything else now (she spent some, more came, another coin) signs nothing:
   * the button shows what came as the wallet stands, for a tap of its own.
   */
  async function go(who: string, shown: Arrival) {
    setTried(true);
    setUnread(false);
    setMine(true);
    let reached = false;
    try {
      let st = usePrivate.getState();
      if (st.busy || st.owner !== who) return;
      if (st.phase === 'locked') {
        await st.unlock();
        st = usePrivate.getState();
      }
      if (st.phase !== 'ready' || st.owner !== who) return;
      const fresh = await readFresh();
      if (!fresh) return setUnread(true);
      const looked = await lookAt(who, fresh);
      setSeen(looked);
      const take = arrivalOf(looked, fresh);
      if (!take || !looked || take.coin.mint !== shown.coin.mint || take.raw !== shown.raw) return;
      reached = true;
      // A step that failed keeps the panel with its line: the wallet's next read and the read before the next signature
      // show whether anything moved, so the same money is never put in twice.
      if (!(await usePrivate.getState().hide(take.raw, take.coin.mint === RING_SOL ? undefined : take.coin.mint))) return;
      setTried(false);
      // Counted as hidden at once — the button goes before the vault has written it.
      setSeen(hidden(looked, take));
      void noteHidden(who, take).catch(() => undefined);
    } finally {
      if (reached && useWallet.getState().connection?.address === who) {
        setWaits(nowRef.current);
        reread(AFTER_MS);
      }
      setMine(false);
    }
  }

  const amount = `${digits(coinText(offer.raw, offer.coin.decimals) ?? '', lang)} ${offer.coin.symbol}`;
  const label = mine ? (stageLabel ?? w.working) : `${w.hideDo} ${amount}`;
  const waiting = waits !== null && now === waits;
  const said = tried && !mine && !busy ? (unread ? w.failed : phase === 'elsewhere' ? w.elsewhere : failure ? failureText(failure, w) : null) : null;

  return (
    <Panel gap={12} edge label={w.title} className={s.arrived}>
      <div className={s.arrivedBody} data-private-arrived={offer.coin.symbol}>
        <span className={s.badge}>
          <Icon name="shield" size="m" />
        </span>
        <span className={s.arrivedName}>
          <Kick>{w.title}</Kick>
          {PRIVATE_TEST ? <Chip>{w.net}</Chip> : null}
        </span>
        <div className={s.arrivedBand}>
          <PrivacyBand action="hide" />
        </div>
        {said ? (
          <p className={`${s.fail} ${s.arrivedFail}`} data-failure={unread ? 'UNREAD' : (failure?.code ?? phase)}>
            {said}
          </p>
        ) : null}
        <Quiet className={s.arrivedAct} disabled={mine || busy !== null || !can || waiting} aria-busy={mine || undefined} onClick={() => void go(owner, offer)} data-private-arrived-hide="">
          {label}
        </Quiet>
      </div>
    </Panel>
  );
}
