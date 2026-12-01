'use client';

import { useEffect, useRef, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { decodeLinkSecret } from '@/lib/privacy/codes';
import { PrivateError, canReceive, readLink, readMintInfo, takeLink, type LinkState } from '@/lib/privacy/flows';
import { PRIVATE_TEST, RING_SOL, explorerUrl } from '@/lib/privacy/network';
import { takeRelayRefusal } from '@/lib/privacy/relay-refusal';
import { closeLinkSession, loadPrivate, openLinkSession, proveForRelay } from '@/lib/privacy/sdk.client';
import type { PrivateFailure } from '@/lib/privacy/usePrivate';
import { isPhoneUserAgent, withoutFragment } from '@/lib/solana/open-in-wallet';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, Chip, Figure, Kick, Page, PageHead, Panel, Quiet } from '@/terminal/ui';
import { Glyph } from '../glyphs';
import { SeenLine } from './PrivateBalance';
import { claimView, readsAgainWith, type ClaimRead } from './claim-view';
import { RING_COINS, coinText, shortMint } from './coins-view';
import { failureText } from './stage';
import { PRIVATE } from './words';
import s from './private.module.css';

type VaEvent = { url: string } & Record<string, unknown>;
type Va = ((...args: unknown[]) => void) & { q?: unknown[] };

/*
 * The link's key rides in the `#fragment`. Before any analytics event of this page can be sent, every event's address
 * loses its fragment: the queue `window.va` is Vercel Analytics' own documented way to set `beforeSend` ahead of its
 * script. This runs when the module loads — before the page's components mount and the script is injected.
 */
if (typeof window !== 'undefined') {
  const holder = window as unknown as { va?: Va; vaq?: unknown[] };
  holder.va ??= ((...args: unknown[]) => void (holder.vaq ??= []).push(args)) as Va;
  holder.va('beforeSend', (event: VaEvent) => ({ ...event, url: withoutFragment(event.url) }));
}

/**
 * The page a private link opens (`/private/claim#k=…`). The seed lives in the `#fragment`, which the browser never sends
 * to a server; it opens a one-time ring wallet that holds the money and its own network fees. Taking it is one tap: the
 * link's own key signs and pays, the person needs no SOL and signs no transaction. Into their wallet in the open, or —
 * when they have a private balance — into it privately.
 *
 * Reading needs no sign-in: where the relay serves no one without a session, the link's own key proves itself
 * for the read of this link (`openLinkSession`). A read that failed always leaves a way on — connect a wallet (the read
 * runs again once it is here), copy the link, or try again (`claim-view.ts`). Taking goes through the rules before money
 * like a private send, on the page and on the relay; where the relay asks for a proven wallet, the wallet signs one
 * message first — never a transaction.
 */
async function copyHere(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(window.location.href);
    return true;
  } catch {
    return false;
  }
}

export function ClaimScreen() {
  const w = useWords(PRIVATE);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const [read, setRead] = useState<ClaimRead>('reading');
  const [state, setState] = useState<LinkState | null>(null);
  const [coinMeta, setCoinMeta] = useState<Readonly<{ mint: string; symbol: string; decimals: number | null }> | null>(null);
  const [privateTo, setPrivateTo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taken, setTaken] = useState<string | null>(null);
  const [failure, setFailure] = useState<PrivateFailure | null>(null);
  const [copied, setCopied] = useState(false);
  /* Each read of the link is one attempt; a wallet that comes after a failed read, or «Try again», starts the next. */
  const [attempt, setAttempt] = useState(0);
  const wallets = useWallet((st) => st.wallets.length);
  const [phone, setPhone] = useState(false);
  useEffect(() => setPhone(isPhoneUserAgent(navigator.userAgent)), []);
  const walletless = phone && wallets === 0;

  useEffect(() => {
    let live = true;
    void (async () => {
      const seed = await decodeLinkSecret(window.location.hash);
      if (!seed) return live && setRead('broken');
      // The page is gone already: the seed is wiped and named to nobody.
      if (!live) return void seed.fill(0);
      try {
        // The link proves itself to the relay for the read of it: no wallet, no sign-in.
        openLinkSession(seed);
        const ctx = await loadPrivate();
        const link = await readLink(ctx, seed);
        if (!live) return;
        setState(link);
        setRead('ready');
      } catch {
        if (live) setRead('failed');
      } finally {
        seed.fill(0);
      }
    })();
    return () => {
      live = false;
    };
  }, [attempt]);

  // The page lets the link go: its key is wiped.
  useEffect(() => () => closeLinkSession(), []);

  // A wallet came after a read that failed: the link is read again, with nothing asked of the wallet.
  const readNow = useRef(read);
  readNow.current = read;
  useEffect(() => {
    if (!readsAgainWith(readNow.current, owner !== null)) return;
    setRead('reading');
    setAttempt((n) => n + 1);
  }, [owner]);

  useEffect(() => {
    if (!owner) return setPrivateTo(false);
    let live = true;
    void loadPrivate()
      .then((ctx) => canReceive(ctx, owner))
      .then((yes) => live && setPrivateTo(yes))
      .catch(() => live && setPrivateTo(false));
    return () => {
      live = false;
    };
  }, [owner, read]);

  // For a coin outside the ring's built-in table, read its decimals (and optional Token-2022 symbol) through the relay
  // once a wallet session is present (or on the test network) — never asking another Ryntra route.
  useEffect(() => {
    const mint = state?.mint ?? null;
    if (!mint || mint === RING_SOL || RING_COINS[mint] !== undefined || (!owner && !PRIVATE_TEST)) return;
    let live = true;
    void loadPrivate()
      .then((ctx) => readMintInfo(ctx, mint))
      .then((info) => {
        if (live && info) setCoinMeta({ mint, symbol: info.symbol ?? shortMint(mint), decimals: info.decimals });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [state?.mint, owner]);

  /** «Try again» after a read that failed with a wallet here: the wallet may prove itself first — one signed message. */
  async function again() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      if (connection && (await proveForRelay(connection)) === 'declined') return setFailure({ code: 'WALLET_REFUSED', detail: 'wallet proof' });
      setRead('reading');
      setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  async function take(into: 'wallet' | 'private') {
    if (!state || !connection || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      // Where the relay sends only for a proven wallet, the wallet proves itself once: a signed message, never a transaction.
      const proved = await proveForRelay(connection);
      if (proved !== 'ok') return setFailure({ code: proved === 'declined' ? 'WALLET_REFUSED' : 'RELAY_SESSION', detail: 'wallet proof' });
      const ctx = await loadPrivate();
      const landed = await takeLink(ctx, state, connection.address, into);
      setTaken(landed.signature);
    } catch (error) {
      // A rule before money or the relay's own refusal is said in its own line; anything else — «did not go through».
      const held = error instanceof PrivateError ? null : takeRelayRefusal();
      setFailure(error instanceof PrivateError ? { code: error.code, detail: error.message } : { code: held ?? 'UNKNOWN', detail: '' });
    } finally {
      setBusy(false);
    }
  }

  const view = claimView({ read, held: state ? state.held : null, taken: taken !== null, owner: owner !== null, privateTo, walletless });
  const unread = view === 'unreadConnect' || view === 'unreadCopy' || view === 'unreadAgain';
  const knownCoin = state ? RING_COINS[state.mint] : undefined;
  const metaCoin = state && coinMeta?.mint === state.mint ? coinMeta : null;
  const coinSymbol = knownCoin?.symbol ?? metaCoin?.symbol ?? (state ? shortMint(state.mint) : 'SOL');
  const coinDecimals = knownCoin?.decimals ?? metaCoin?.decimals ?? (state?.mint === RING_SOL ? 9 : null);
  const shownAmount = state && coinDecimals !== null ? coinText(taken ? 0n : state.held, coinDecimals) : null;
  const copyLink = (
    <>
      <p className={s.line}>{w.claimNoWallet}</p>
      <Action onClick={async () => setCopied(await copyHere())}>{copied ? w.copied : w.copyLink}</Action>
    </>
  );

  return (
    <Page data-screen="private-claim" data-view={view}>
      <PageHead title={w.claimTitle} mark={PRIVATE_TEST ? <Chip>{w.net}</Chip> : undefined} />
      <ActionBody
        sideLabel={w.claimHolds}
        side={
          <Panel gap={10} edge label={w.claimHolds}>
            <p className={s.line}>{w.claimNoFee}</p>
          </Panel>
        }
      >
        <Panel tone="hi" gap={16} edge label={w.claimTitle}>
          <div className={s.head}>
            <span className={s.badge}>
              <Glyph name="lock" />
            </span>
            <span className={s.words}>
              <Kick>{w.claimHolds}</Kick>
              {read === 'ready' && state ? (
                shownAmount !== null ? (
                  <Figure value={digits(shownAmount, lang)} unit={coinSymbol} size="l" />
                ) : (
                  <p className={s.line}>{w.claimOtherCoin(coinSymbol)}</p>
                )
              ) : null}
              {view === 'reading' ? <p className={s.line}>{w.reading}</p> : null}
              {view === 'broken' ? <p className={s.fail}>{w.claimBroken}</p> : null}
              {unread ? <p className={s.fail}>{w.claimNotRead}</p> : null}
              {view === 'empty' ? <p className={s.line}>{w.claimTaken}</p> : null}
            </span>
          </div>
          {view === 'takeBoth' ? (
            <>
              <Action busy={busy} disabled={busy} onClick={() => void take('private')}>
                {busy ? w.working : w.claimTakePrivate}
              </Action>
              <SeenLine action="claimPrivate" who={w.seenSender} w={w} />
              <Quiet full disabled={busy} onClick={() => void take('wallet')}>
                {w.claimTake}
              </Quiet>
              <SeenLine action="claimWallet" who={w.seenSender} w={w} />
            </>
          ) : null}
          {view === 'takeWallet' ? (
            <>
              <Action busy={busy} disabled={busy} onClick={() => void take('wallet')}>
                {busy ? w.working : w.claimTake}
              </Action>
              <SeenLine action="claimWallet" who={w.seenSender} w={w} />
            </>
          ) : null}
          {/* A phone's browser with no wallet: opening the page in a wallet's browser by a link would carry the key to
              another site, so the person copies the link and opens it there. */}
          {view === 'copy' || view === 'unreadCopy' ? copyLink : null}
          {view === 'connect' ? <Action onClick={connectWallet}>{w.claimConnect}</Action> : null}
          {/* Not read: a wallet reads it again once it is here — nothing is asked of the wallet for the read. */}
          {view === 'unreadConnect' ? <Action onClick={connectWallet}>{w.connect}</Action> : null}
          {view === 'unreadAgain' ? (
            <Quiet full disabled={busy} onClick={() => void again()}>
              {w.again}
            </Quiet>
          ) : null}
          {failure ? <p className={s.fail}>{failureText(failure, w)}</p> : null}
          {taken ? (
            <p className={s.tx}>
              {w.claimDone} ·{' '}
              <a href={explorerUrl('tx', taken)} target="_blank" rel="noreferrer">
                {w.tx}
              </a>
            </p>
          ) : null}
        </Panel>
      </ActionBody>
    </Page>
  );
}
