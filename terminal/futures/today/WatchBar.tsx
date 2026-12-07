'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { liveLink, useChannels } from '@/city/lib/notify/channels-store';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { pushSupported, readPushHere, turnPush, type PushHere } from '@/terminal/agents/drive/push';
import { openPanel } from '@/terminal/shell/frame';
import { NARROW } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Chip, CoinLogo, Icon, Info, Kick, Panel, Quiet, QuietLink, Select, Switch, cx } from '@/terminal/ui';
import { futuresHref, marketLogo } from '../market';
import { useDayList } from './day-list';
import { browserTimeZone, timeOptionsWith, useDayWatch } from './watch-sync';
import { TODAY } from './words';
import t from './today.module.css';

function openWallet(): void {
  if (typeof window !== 'undefined' && window.matchMedia(NARROW).matches) openPanel('sheet');
  connectWallet();
}

async function proveForChannel(): Promise<'ok' | 'declined' | 'failed'> {
  const connection = useWallet.getState().connection;
  if (!connection) return 'failed';
  const res = await proveWallet(connection);
  return res.ok ? 'ok' : res.state === 'declined' ? 'declined' : 'failed';
}

/**
 * Quiet terminal control bar for day-list alerts (level, volume spike, funding flip, near liquidation)
 * and the scheduled daily brief in Telegram. Collapsed to one crisp status strip by default; expands inline
 * with zero nested cards, kit-only controls (`QuietLink`, `Select`, `Switch`, `Chip`), and no second amber CTA.
 */
export function WatchBar() {
  const w = useWords(TODAY);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const day = useDayList();
  const status = useDayWatch((st) => st.status);
  const busy = useDayWatch((st) => st.busy);
  const error = useDayWatch((st) => st.error);
  const watch = useDayWatch((st) => st.watch);
  const brief = useDayWatch((st) => st.brief);

  const telegram = useChannels((st) => st.telegram);
  const telegramBusy = useChannels((st) => st.busy === 'connect');
  const telegramLink = liveLink(useChannels((st) => st.link));
  const telegramFailure = useChannels((st) => st.failure);
  const telegramOn = telegram.status === 'ready' && telegram.value.connected;
  const telegramName = telegram.status === 'ready' ? telegram.value.username : null;

  const [open, setOpen] = useState(false);
  const [push, setPush] = useState<PushHere | null>(null);
  const [pushBusy, setPushBusy] = useState(false);

  // Silent read on wallet presence — never pops up the wallet unprompted.
  useEffect(() => {
    if (!owner) {
      useDayWatch.getState().reset();
      void useChannels.getState().read(null);
      return;
    }
    void useDayWatch.getState().read(owner, lang);
    void useChannels.getState().read(owner);
    let live = true;
    void readPushHere().then((here) => live && setPush(here));
    return () => {
      live = false;
    };
  }, [owner, lang]);

  const watchOn = Boolean(watch?.enabled);
  const briefOn = Boolean(brief?.enabled);
  const briefTime = brief?.time ?? '09:00';
  const briefZone = brief?.zone ?? browserTimeZone();
  const latestAlert = watch?.recent[0] ?? null;
  const timeOptions = timeOptionsWith(briefTime).map((slot) => ({ value: slot, label: slot }));

  const toggleWatch = (nextOn: boolean) => {
    if (!connection) {
      openWallet();
      return;
    }
    void useDayWatch.getState().saveWatch(connection, lang, {
      symbols: day.symbols,
      enabled: nextOn,
      channels: watch?.channels ?? { telegram: true, push: true },
    });
  };

  const toggleChannel = (channel: 'telegram' | 'push', nextOn: boolean) => {
    if (!connection) {
      openWallet();
      return;
    }
    const base = watch?.channels ?? { telegram: true, push: true };
    void useDayWatch.getState().saveWatch(connection, lang, {
      symbols: day.symbols,
      enabled: watchOn || nextOn,
      channels: { ...base, [channel]: nextOn },
    });
  };

  const togglePush = async (nextOn: boolean) => {
    if (!connection || pushBusy) return;
    /* Turning day-list push off only mutes this channel — never globally unsubscribes the browser from stops, drive, or watches. */
    if (!nextOn) {
      toggleChannel('push', false);
      return;
    }
    if (push === 'on') {
      toggleChannel('push', true);
      return;
    }
    setPushBusy(true);
    let after: PushHere | null = null;
    try {
      after = await turnPush(true);
      setPush(after);
    } finally {
      setPushBusy(false);
    }
    if (after === 'on') {
      toggleChannel('push', true);
    }
  };

  const toggleBrief = (nextOn: boolean) => {
    if (!connection) {
      openWallet();
      return;
    }
    void useDayWatch.getState().saveBrief(connection, lang, {
      enabled: nextOn,
      time: briefTime,
      zone: briefZone,
    });
  };

  const pickTime = (nextTime: string) => {
    if (!connection) {
      openWallet();
      return;
    }
    void useDayWatch.getState().saveBrief(connection, lang, {
      enabled: true,
      time: nextTime,
      zone: briefZone,
    });
  };

  return (
    <div data-day-watch="" data-watch-open={open ? '' : undefined}>
      <Panel pad="none" className={t.watchBar}>
        <div className={t.watchHead}>
          <span className={t.watchTitle}>{w.watchTitle}</span>
          <div className={t.watchChips}>
            <Chip tone={watchOn && day.symbols.length > 0 ? 'ok' : 'plain'} dot={watchOn && day.symbols.length > 0}>
              {day.symbols.length > 0 ? w.watchCount(digits(String(day.symbols.length), lang)) : w.watchEmptyShort}
            </Chip>
            <Chip tone={briefOn ? 'ok' : 'plain'} dot={briefOn}>
              {briefOn ? w.watchBriefAt(digits(briefTime, lang)) : w.watchBriefOff}
            </Chip>
            {telegramOn ? (
              <Chip tone="ok" dot>
                {w.watchTelegram}
              </Chip>
            ) : null}
          </div>
          <Quiet
            size="s"
            className={t.watchToggle}
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            data-watch-toggle=""
          >
            <span>{open ? w.watchHide : w.watchSetup}</span>
            <Icon name="chevron" size="s" className={cx(t.watchChev, open && t.watchChevOpen)} />
          </Quiet>
        </div>

        {open ? (
          <div className={t.watchBody} data-watch-body="">
            {!connection ? (
              <div className={t.watchConnect}>
                <span className={t.watchHint}>{w.watchNeedWallet}</span>
                <Quiet size="s" onClick={openWallet}>
                  {w.watchConnect}
                </Quiet>
              </div>
            ) : (
              <div className={t.watchGrid}>
                {/* 1. Day-list monitoring */}
                <div className={t.watchCol}>
                  <div className={t.watchColHead}>
                    <Kick>{w.watchDayHead}</Kick>
                    <Info label={w.watchSignalsAbout}>{w.watchSignalsInfo}</Info>
                  </div>
                  <div className={t.watchRow}>
                    <span id="day-watch-on">{w.watchListOn}</span>
                    <Switch
                      on={watchOn}
                      labelledBy="day-watch-on"
                      disabled={busy}
                      onChange={toggleWatch}
                    />
                  </div>
                  {day.symbols.length > 0 ? (
                    <div className={t.watchCoins}>
                      {day.symbols.map((sym) => (
                        <QuietLink key={sym} href={futuresHref(sym)} size="s" className={t.watchCoin}>
                          <CoinLogo src={marketLogo(sym)} symbol={sym} size="s" />
                          <span>{sym}</span>
                        </QuietLink>
                      ))}
                    </div>
                  ) : (
                    <p className={t.watchHint}>{w.watchPinHint}</p>
                  )}
                  {latestAlert ? (
                    <Link href={latestAlert.href} className={t.watchAlert}>
                      <span className={t.watchAlertSym}>{latestAlert.symbol}</span>
                      <span className={t.watchAlertTitle}>{latestAlert.title}</span>
                    </Link>
                  ) : null}
                </div>

                {/* 2. Scheduled daily brief */}
                <div className={t.watchCol}>
                  <div className={t.watchColHead}>
                    <Kick>{w.watchBriefHead}</Kick>
                  </div>
                  <div className={t.watchRow}>
                    <span id="day-brief-on">{w.watchDailyOn}</span>
                    <Switch
                      on={briefOn}
                      labelledBy="day-brief-on"
                      disabled={busy}
                      onChange={toggleBrief}
                    />
                  </div>
                  <div className={t.watchRow}>
                    <label htmlFor="day-brief-time" className={t.watchLabel}>
                      {w.watchTime}
                    </label>
                    <Select
                      id="day-brief-time"
                      value={briefTime}
                      options={timeOptions}
                      disabled={busy}
                      onChange={pickTime}
                      data-watch-time=""
                    />
                  </div>
                  <span className={t.watchZone}>{briefZone}</span>
                </div>

                {/* 3. Delivery channels */}
                <div className={t.watchCol}>
                  <div className={t.watchColHead}>
                    <Kick>{w.watchWhereHead}</Kick>
                  </div>
                  <div className={t.watchRow}>
                    <span id="day-watch-tg">{w.watchTelegram}</span>
                    {telegramOn ? (
                      <span className={t.watchEnd}>
                        <Chip tone="ok" dot>
                          {telegramName ? `@${telegramName}` : w.watchLinked}
                        </Chip>
                        <Switch
                          on={watch?.channels.telegram ?? true}
                          labelledBy="day-watch-tg"
                          disabled={busy}
                          onChange={(on) => toggleChannel('telegram', on)}
                        />
                      </span>
                    ) : telegramLink ? (
                      <QuietLink size="s" href={telegramLink.url} external>
                        {w.watchOpenTg}
                      </QuietLink>
                    ) : (
                      <Quiet
                        size="s"
                        disabled={telegramBusy}
                        aria-busy={telegramBusy || undefined}
                        onClick={() => void useChannels.getState().connect(owner!, lang, proveForChannel)}
                      >
                        {w.watchLinkTg}
                      </Quiet>
                    )}
                  </div>
                  <div className={t.watchRow}>
                    <span id="day-watch-push">{w.watchPush}</span>
                    {!pushSupported() || push === 'none' ? (
                      <span className={t.watchZone}>{w.watchPushOff}</span>
                    ) : push === 'blocked' ? (
                      <span className={t.watchZone}>{w.watchPushBlocked}</span>
                    ) : (
                      <Switch
                        on={push === 'on' && (watch?.channels.push ?? true)}
                        labelledBy="day-watch-push"
                        disabled={busy || pushBusy}
                        onChange={(on) => void togglePush(on)}
                      />
                    )}
                  </div>
                </div>
              </div>
            )}
            {status === 'proof' && connection ? (
              <p className={t.watchFoot}>{w.watchProofNote}</p>
            ) : null}
            {error ? (
              <p className={t.watchFoot} data-tone="warn" role="status">
                {error === 'declined' ? w.watchDeclined : w.watchFailed}
              </p>
            ) : null}
            {telegramFailure && !telegramOn ? (
              <p className={t.watchFoot} data-tone="warn" role="status">
                {telegramFailure === 'declined' ? w.watchDeclined : w.watchTgFailed}
              </p>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
