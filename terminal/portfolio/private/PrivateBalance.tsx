'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { exposureParts, type PrivateAction } from '@/lib/privacy/exposure';
import { readMintInfo, solText } from '@/lib/privacy/flows';
import { LINK_FEE_LAMPORTS, LINK_MIN_LAMPORTS, PRIVATE_TEST, RING_SOL, explorerUrl } from '@/lib/privacy/network';
import { keyCopyFile } from '@/lib/privacy/codes';
import type { Admission } from '@/lib/privacy/stocks/ring-admits';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { incomePrivate, mergeHidden, pendingIncome, type HiddenUntil, type PendingIncome, type WalletNow } from '@/lib/privacy/income/model';
import { incomeStep, walletNowOf as walletByRelay } from '@/lib/privacy/income/hide';
import { markIncome, proveIncome, readIncome, type IncomeAnswer } from '@/lib/privacy/income/read.client';
import { loadPrivate } from '@/lib/privacy/sdk.client';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import type { PortfolioResponse } from '@/lib/api/v1/contract';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { AmountField, Chip, CoinLogo, Figure, Kick, Panel, PrivacyKeysLine, Quiet, QuietLink, Segment, usdText, usePrivateMode } from '@/terminal/ui';
import type { MarketFact } from '../all-view';
import { Glyph } from '../glyphs';
import { logosFor } from '../logos';
import { rememberCoin, useRemembered } from './useRemembered';
import { noteReturned } from './arrived-memory';
import { NATIVE_SOL, NEW_COIN_SOL, RING_COINS, TOKEN_2022, coinText, coinUnits, hiddenWorth, privateCoins, ringRefusalKind, shortMint, walletCoins, walletNowOf, worthOf, type PrivateCoin } from './coins-view';
import { PRIVATE } from './words';
import s from './private.module.css';
import { failureText, useStageLabel } from './stage';

// The stage line and the failure's words live in `./stage.ts`, which brings no stylesheet — other screens take them from there.
export { failureText, useStageLabel };

type Tab = 'hide' | 'return' | 'send';
type Words = (typeof PRIVATE)['en'];

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * «Others see»: who, to whom, how much — seen, hidden, or seen once taken to a wallet — before every signature, on one
 * line. `who` names the sender as the reader of this screen knows them: «you», or on a link's page «the sender».
 */
export function SeenLine({ action, w, who }: { action: PrivateAction; w: Words; who?: string }) {
  const name = { who: who ?? w.seenWho, to: w.seenTo, amount: w.seenAmount };
  const said = { seen: w.seenYes, hidden: w.seenNo, ifWallet: w.seenIfWallet } as const;
  return (
    <p className={s.seen} aria-label={w.seen}>
      <span>{w.seen}:</span>
      {exposureParts(action).map(([part, seen]) => (
        <span key={part} className={s.seenPart}>
          {name[part]} — <b className={seen === 'hidden' ? s.seenNo : s.seenYes}>{said[seen]}</b>
        </span>
      ))}
    </p>
  );
}

export function TxLine({ signature, w }: { signature: string; w: Words }) {
  return (
    <p className={s.tx}>
      {w.done} ·{' '}
      <a href={explorerUrl('tx', signature)} target="_blank" rel="noreferrer">
        {w.tx}
      </a>
    </p>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function saveFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * «Private balance» in Portfolio's side column, with the private balance open (`NEXT_PUBLIC_RYNTRA_PRIVATE`): the sum,
 * the coins, and Hide · Return · Send on one segment; before each signature the line «Others see». Everything else —
 * how it works, the key copy — waits behind «i» and quiet buttons. Only on the person's own wallet. `lead` — the page's
 * first block while the terminal is private: its sum as big as the open wallet's total, the same field.
 */
export function PrivateBalance({ answer = null, fact = noFact, lead = false }: { answer?: Pick<PortfolioResponse, 'positions'> | null; fact?: (mint: string) => MarketFact | null; lead?: boolean } = {}) {
  const w = useWords(PRIVATE);
  const connection = useWallet((st) => st.connection);
  const lang = useLang();
  const st = usePrivate();
  const [how, setHow] = useState(false);
  const [admissions, setAdmissions] = useState<Readonly<Record<string, Admission>>>({});
  const howId = useId();

  useEffect(() => {
    usePrivate.getState().follow(connection?.wallet ?? null, connection?.address ?? null);
  }, [connection?.wallet, connection?.address]);

  const stageLabel = useStageLabel(w);
  const signsV1 = connection ? walletSignsV1(connection.wallet) : false;
  // Every coin: what the private balance holds and what the wallet could hide. The test network's balance is
  // offered only its own coins — the portfolio reads mainnet.
  const remembered = useRemembered(st.owner);
  const coins = privateCoins(st.held ?? [], walletCoins(answer), fact, !PRIVATE_TEST, remembered, (mint) => admissions[mint] ?? null);
  const sol = coins[0]!.hidden;
  const worth = hiddenWorth(coins);
  const shown = coins.filter((c) => c.hidden > 0n);
  const many = shown.some((c) => c.mint !== RING_SOL);

  return (
    <Panel gap={14} pad={lead ? 'l' : 'm'} edge label={w.title} className={s.block}>
      <div className={s.head}>
        <span className={s.badge}>
          <Glyph name="lock" />
        </span>
        <span className={s.words}>
          <Kick>{w.title}</Kick>
          {st.phase === 'ready' ? (many ? worth !== null ? <Figure value={usdText(worth, lang)} size={lead ? 'xl' : 'm'} /> : null : <Figure value={digits(solText(sol), lang)} unit="SOL" size={lead ? 'xl' : 'm'} />) : null}
          {st.phase === 'off' ? <p className={s.line}>{w.offLine}</p> : null}
          {st.phase === 'locked' ? <p className={s.line}>{w.lockedLine}</p> : null}
          {st.phase === 'cannot' ? <p className={s.line}>{w.cannotLine}</p> : null}
          {st.phase === 'loading' ? <p className={s.line}>{w.reading}</p> : null}
        </span>
        {PRIVATE_TEST ? <Chip>{w.net}</Chip> : null}
        <ExplainButton label={w.howTitle} open={how} controls={howId} onToggle={() => setHow((was) => !was)} />
      </div>
      {how ? (
        <ExplainBox id={howId}>
          <ul className={s.howList}>
            <li>{w.how1}</li>
            <li>{w.how2}</li>
            <li>{st.keys === 'copy' ? w.how3Copy : w.how3}</li>
            {PRIVATE_TEST ? <li>{w.how4}</li> : null}
          </ul>
        </ExplainBox>
      ) : null}

      {connection && !signsV1 && (st.phase === 'off' || st.phase === 'locked' || st.phase === 'ready') ? (
        <div className={s.row}>
          <p className={s.line}>{w.noV1}</p>
          <QuietLink href="/private/check" size="s">
            {w.checkWallet}
          </QuietLink>
        </div>
      ) : null}

      {st.phase === 'off' ? (
        <>
          <SeenLine action="enable" w={w} />
          <p className={s.line}>{w.turnOnSigs}</p>
          <Quiet full disabled={st.busy !== null} aria-busy={st.busy === 'on' || undefined} onClick={() => void st.turnOn()}>
            {st.busy === 'on' ? (stageLabel ?? w.turningOn) : w.turnOn}
          </Quiet>
        </>
      ) : null}

      {/* The page's first block (`lead`): while it reads, the room of its one button is kept, so the open wallet under it
          does not move when it answers «Open». */}
      {lead && (st.phase === 'loading' || st.phase === 'none') ? (
        <Quiet full disabled aria-hidden="true" tabIndex={-1} className={s.kept}>
          {w.openDo}
        </Quiet>
      ) : null}

      {st.phase === 'locked' ? (
        <Quiet full disabled={st.busy !== null} aria-busy={st.busy === 'open' || undefined} onClick={() => void st.unlock()}>
          {st.busy === 'open' ? (stageLabel ?? w.working) : w.openDo}
        </Quiet>
      ) : null}

      {st.phase === 'cannot' ? <PrivacyKeysLine /> : null}
      {st.phase === 'cannot' ? (
        <div className={s.row} data-cannot={st.cannot ?? undefined}>
          <QuietLink href="/private/check" size="s">
            {w.checkWallet}
          </QuietLink>
        </div>
      ) : null}

      {st.phase === 'elsewhere' ? <Restore w={w} /> : null}

      {st.phase === 'failed' ? (
        <div className={s.row}>
          <p className={s.fail}>{w.notRead}</p>
          <Quiet size="s" onClick={() => void st.refresh()}>
            {w.again}
          </Quiet>
        </div>
      ) : null}

      {st.phase === 'ready' ? (
        <>
          {many ? (
            <ul className={s.coins} aria-label={w.coins}>
              {shown.map((c) => (
                <CoinRow key={c.mint} coin={c} fact={fact} w={w} />
              ))}
            </ul>
          ) : null}
          {st.copyDue ? <CopyDue w={w} /> : null}
          <Income w={w} answer={answer} coins={coins} fact={fact} />
          <Act
            w={w}
            coins={coins}
            fact={fact}
            stageLabel={stageLabel}
            walletRead={answer !== null}
            remembered={remembered}
            admissions={admissions}
            onAdmission={(mint, admission) => setAdmissions((prev) => ({ ...prev, [mint]: admission }))}
          />
          <Links w={w} />
          {st.keys === 'copy' ? (
            <div className={s.row}>
              <span className={s.grow} />
              <SaveCopy w={w} label={w.keyCopy} size="s" />
            </div>
          ) : null}
        </>
      ) : null}

      {st.failure && st.phase !== 'failed' ? (
        <div className={s.row}>
          <p className={s.fail} data-failure={st.failure.code}>
            {failureText(st.failure, w)}
          </p>
          {st.failure.code === 'NOT_READ' ? (
            <Quiet size="s" onClick={() => void st.refresh()}>
              {w.again}
            </Quiet>
          ) : null}
        </div>
      ) : null}
      {st.last && !st.busy && (!st.failure || st.failure.code === 'NOT_READ') ? <TxLine signature={st.last.signature} w={w} /> : null}
    </Panel>
  );
}

/**
 * «Income»: what her bots, agents and launches brought her open wallet since the last time she put it away,
 * one row a coin, each with where it came from and one «Hide» — one signature, SOL from a sale unwrapped in it. Shown
 * while income goes private: her word in her bots' settings, else the terminal's switch «Private». Never more than the
 * wallet holds of the coin now.
 */
function Income({ w, answer, coins, fact }: { w: Words; answer: Pick<PortfolioResponse, 'positions'> | null; coins: readonly PrivateCoin[]; fact: (mint: string) => MarketFact | null }) {
  const lang = useLang();
  const owner = usePrivate((st) => st.owner);
  const held = usePrivate((st) => st.held);
  const busy = usePrivate((st) => st.busy);
  const connection = useWallet((st) => st.connection);
  const [mode] = usePrivateMode();
  // What was read, for whom; `proof` — her wallet has not proved itself to Ryntra yet: one tap shows it.
  const [income, setIncome] = useState<Readonly<{ owner: string; read: IncomeAnswer | 'proof' }> | null>(null);
  const [relayWallet, setRelayWallet] = useState<WalletNow | null>(null);
  const [hiding, setHiding] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  // The marks this screen made: a read that started before one landed never brings that income back.
  const made = useRef<Readonly<{ owner: string | null; marks: HiddenUntil }>>({ owner: null, marks: {} });
  if (made.current.owner !== owner) made.current = { owner, marks: {} };

  useEffect(() => {
    if (!owner) return;
    let live = true;
    void readIncome(owner).then((read) => {
      if (!live || !read) return;
      setIncome({ owner, read });
      // The test network's wallet is read through the relay — its own account of each coin that came in: the portfolio
      // reads the main network.
      if (PRIVATE_TEST && read !== 'proof') void loadPrivate().then((ctx) => walletByRelay(ctx, owner, read.items.map((i) => i.mint))).then((wallet) => live && setRelayWallet(wallet), () => undefined);
    });
    return () => {
      live = false;
    };
  }, [owner, held, asked]);

  if (!owner || !connection || !income || income.owner !== owner) return null;
  if (income.read === 'proof') {
    return (
      <div className={s.row} data-private-income="proof">
        <Kick>{w.incomeTitle}</Kick>
        <span className={s.grow} />
        <Quiet size="s" disabled={busy !== null} onClick={async () => (await proveIncome(connection)) && setAsked((n) => n + 1)}>
          {w.incomeShow}
        </Quiet>
      </div>
    );
  }
  const read = income.read;
  const wallet = PRIVATE_TEST ? relayWallet : walletNowOf(answer, owner);
  if (!wallet || !incomePrivate(read.incomePrivate, mode === 'private')) return null;
  const hiddenUntil = mergeHidden(read.hiddenUntil, made.current.marks);
  const pending = pendingIncome(read.items, wallet, { hiddenUntil, now: Date.now() });
  const shown = pending.filter((item) => item.kind === 'sol' || coinText(item.raw, coins.find((c) => c.mint === item.mint)?.decimals ?? wallet.coins.get(item.mint)?.decimals ?? null) !== null);
  if (!shown.length) return null;

  async function put(item: PendingIncome) {
    if (!owner || !connection) return;
    setHiding(item.mint);
    try {
      const step = incomeStep(item, owner);
      if (!(await usePrivate.getState().hide(step.amount, step.mint, step.setup))) return;
      // Put away: never offered again from this screen, whatever a read in flight says, and kept on the server.
      made.current = { owner, marks: mergeHidden(made.current.marks, { [item.mint]: item.until }) };
      await markIncome(connection, item.mint, item.until);
      setAsked((n) => n + 1);
    } finally {
      setHiding(null);
    }
  }

  return (
    <div className={s.form} data-private-income="">
      <Kick>{w.incomeTitle}</Kick>
      <ul className={s.coins} aria-label={w.incomeTitle}>
        {shown.map((item) => {
          const sol = item.kind === 'sol';
          // The same coin as the block draws it — its logo asked for only when the public wallet shows it too.
          const drawn = coins.find((c) => c.mint === (sol ? RING_SOL : item.mint)) ?? null;
          const decimals = sol ? 9 : (drawn?.decimals ?? wallet.coins.get(item.mint)?.decimals ?? null);
          const symbol = sol ? 'SOL' : (drawn?.symbol ?? fact(item.mint)?.symbol ?? null);
          const text = coinText(item.raw, decimals) ?? '';
          return (
            <li key={item.mint} className={s.coin} data-income-coin={sol ? NATIVE_SOL : item.mint}>
              {drawn ? <Logo coin={drawn} fact={fact} /> : <CoinLogo src={null} symbol={symbol ?? '?'} size="s" />}
              <span className={s.words}>
                <span translate="no">{`+${digits(text, lang)} ${symbol ?? ''}`.trim()}</span>
                <span className={s.line}>{item.sources.map(w.incomeFrom).join(' · ')}</span>
              </span>
              <span className={s.grow} />
              <Quiet size="s" disabled={busy !== null} aria-busy={hiding === item.mint || undefined} onClick={() => void put(item)} data-income-hide="">
                {hiding === item.mint ? w.working : w.incomeHide}
              </Quiet>
            </li>
          );
        })}
      </ul>
      {/* «Others see» for a «Hide» stands right under, before the same signature. */}
    </div>
  );
}

function SaveCopy({ w, label, size = 'm' }: { w: Words; label: string; size?: 'm' | 's' }) {
  const owner = usePrivate((st) => st.owner);
  return (
    <Quiet
      size={size}
      onClick={async () => {
        const copy = await usePrivate.getState().keyCopy();
        if (!copy || !owner) return;
        saveFile(`ryntra-private-${owner.slice(0, 6)}.txt`, keyCopyFile(copy.code, w.copyTitle, copy.links));
        await usePrivate.getState().copySaved();
      }}
    >
      {label}
    </Quiet>
  );
}

function CopyDue({ w }: { w: Words }) {
  return (
    <div className={s.note} role="status">
      <p className={s.line}>{w.copyDue}</p>
      <SaveCopy w={w} label={w.saveCopy} />
    </div>
  );
}

function Restore({ w }: { w: Words }) {
  const file = useRef<HTMLInputElement>(null);
  const busy = usePrivate((st) => st.busy === 'restore');
  return (
    <div className={s.form}>
      <p className={s.line}>{w.elsewhere}</p>
      <input
        ref={file}
        className={s.file}
        type="file"
        accept=".txt,text/plain"
        aria-label={w.restorePick}
        onChange={async (event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          if (picked) await usePrivate.getState().restore(await picked.text());
        }}
      />
      {/* Older test keys only: their key copy still opens the balance they registered. */}
      <div className={s.row}>
        <Quiet size="s" disabled={busy} aria-busy={busy || undefined} onClick={() => file.current?.click()}>
          {w.restore}
        </Quiet>
      </div>
    </div>
  );
}

const noFact = (): MarketFact | null => null;

/** The pictures kept with the site — no route is asked for them. */
const SOL_PICTURE = '/site/universe/SOL.png';
const USDC_PICTURE = '/site/universe/USDC.png';

/** A coin's logo with its whole queue of addresses, by the mint the market knows it by. */
/**
 * A coin's logo. Only a coin that stands in the public wallet too asks for its picture (`logosFor`, the routes the wallet's
 * own rows ask); SOL and USDC draw the pictures kept with the site; a coin only the private balance holds is drawn by its
 * letter — no request names it anywhere (`coin.logo`).
 */
function Logo({ coin, fact }: { coin: PrivateCoin; fact: (mint: string) => MarketFact | null }) {
  const list = coin.logo === 'wallet' ? logosFor(coin.marketMint, fact(coin.marketMint)) : coin.logo === 'static' ? [coin.mint === RING_SOL ? SOL_PICTURE : USDC_PICTURE] : [];
  return <CoinLogo src={list[0] ?? null} also={list.slice(1)} symbol={coin.symbol} size="s" />;
}

/** One coin of the private balance: its logo and name, the amount, and its worth when the market prices it. */
function CoinRow({ coin, fact, w }: { coin: PrivateCoin; fact: (mint: string) => MarketFact | null; w: Words }) {
  const lang = useLang();
  const text = coinText(coin.hidden, coin.decimals);
  const worth = worthOf(coin.hidden, coin.decimals, coin.price);
  return (
    <li className={s.coin}>
      <Logo coin={coin} fact={fact} />
      <span className={s.coinName} translate="no">
        {coin.symbol}
      </span>
      <span className={s.grow} />
      {text === null ? (
        <span className={s.coinWorth} aria-label={w.noAmount}>
          —
        </span>
      ) : (
        <span>{digits(text, lang)}</span>
      )}
      {worth !== null ? <span className={s.coinWorth}>{usdText(worth, lang)}</span> : null}
    </li>
  );
}

/** The coin a step moves: one tap on its logo and name; the one picked stands marked. */
function CoinPick({ coins, value, onChange, fact, w }: { coins: readonly PrivateCoin[]; value: string; onChange: (mint: string) => void; fact: (mint: string) => MarketFact | null; w: Words }) {
  if (coins.length < 2) return null;
  return (
    <div className={s.pick} role="radiogroup" aria-label={w.coin}>
      {coins.map((coin) => (
        <button key={coin.mint} type="button" role="radio" aria-checked={coin.mint === value} className={s.pickItem} onClick={() => onChange(coin.mint)}>
          <Logo coin={coin} fact={fact} />
          <span translate="no">{coin.symbol}</span>
        </button>
      ))}
    </div>
  );
}

function Act({
  w,
  coins,
  fact,
  stageLabel,
  walletRead,
  remembered,
  admissions,
  onAdmission,
}: {
  w: Words;
  coins: readonly PrivateCoin[];
  fact: (mint: string) => MarketFact | null;
  stageLabel: string | null;
  walletRead: boolean;
  remembered: (mint: string) => unknown;
  admissions: Readonly<Record<string, Admission>>;
  onAdmission: (mint: string, admission: Admission) => void;
}) {
  const lang = useLang();
  const [tab, setTab] = useState<Tab>('hide');
  const [picked, setPicked] = useState<string>(RING_SOL);
  const [draft, setDraft] = useState<Readonly<{ key: string; text: string }>>({ key: '', text: '' });
  const [to, setTo] = useState('');
  const [needsLink, setNeedsLink] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checkingMint, setCheckingMint] = useState<string | null>(null);
  const busy = usePrivate((st) => st.busy);
  // «Hide» offers what the wallet holds (classic SPL and Token-2022; refused Token-2022 coins stay visible so their
  // one-line reason shows when picked); «Return» and «Send» — what the private balance holds. SOL is always there.
  const offered = coins.filter((c) => c.mint === RING_SOL || (tab === 'hide' ? (c.canHide || c.ringRefusal.length > 0) && c.open !== null : c.hidden > 0n && (tab === 'return' || c.decimals !== null)));
  const coin = offered.find((c) => c.mint === picked) ?? offered[0] ?? coins[0]!;
  // For Token-2022 coins on «Hide», check the mint's extensions against the live ring list before signing.
  const needsCheck = tab === 'hide' && coin.program === 'token2022' && admissions[coin.mint] === undefined;
  useEffect(() => {
    if (!needsCheck) return;
    let live = true;
    const mint = coin.mint;
    setCheckingMint(mint);
    void loadPrivate()
      .then((ctx) => readMintInfo(ctx, mint))
      .then((info) => {
        if (live && info) onAdmission(mint, info.admission);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setCheckingMint((now) => (now === mint ? null : now));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsCheck, coin.mint]);
  // What was typed counts only for the coin and the step it was typed on: another coin or another tab starts empty.
  const key = `${tab}:${coin.mint}`;
  const amount = draft.key === key ? draft.text : '';
  const setAmount = (text: string) => setDraft({ key, text });
  const sol = coin.mint === RING_SOL;
  // A coin nobody named (received privately, never in this wallet): «Return» takes all of it back, where the wallet names it.
  // A coin nobody named, once the wallet has been read: «Return all» is its own button, never the meaning of another.
  const whole = tab === 'return' && coin.decimals === null && walletRead;
  const units = whole ? coin.hidden : coinUnits(amount, coin.decimals);
  // «Hide» cannot put in more than the wallet holds; «Return» and «Send» — more than the private balance holds.
  const tooMuch = units !== null && (tab === 'hide' ? coin.open !== null && units > coin.open : units > coin.hidden);
  const toOk = tab !== 'send' || ADDRESS.test(to.trim());
  const tooSmallLink = needsLink && sol && units !== null && units < LINK_MIN_LAMPORTS;
  const refusalKind = tab === 'hide' ? ringRefusalKind(coin.ringRefusal) : null;
  const checking = checkingMint === coin.mint;
  const ready = units !== null && !tooMuch && !tooSmallLink && refusalKind === null && !checking && toOk && busy === null;
  // The once-only charge for a coin's place in the ring: not for a coin the ring already keeps, nor one this balance hid before.
  const firstTime = tab === 'hide' && !sol && refusalKind === null && coin.hidden === 0n && RING_COINS[coin.mint] === undefined && remembered(coin.mint) === null;
  const asideUnits = tab === 'hide' ? coin.open : coin.hidden;
  const asideText = asideUnits === null ? null : coinText(asideUnits, coin.decimals);
  const aside = asideText === null ? undefined : tab === 'hide' ? w.inWallet(`${digits(asideText, lang)} ${coin.symbol}`) : `${digits(asideText, lang)} ${coin.symbol}`;

  const reset = () => {
    setDraft({ key: '', text: '' });
    setNeedsLink(false);
  };

  async function go() {
    if (units === null) return;
    const st = usePrivate.getState();
    const mint = sol ? undefined : coin.mint;
    const tokenProgram = coin.program === 'token2022' ? TOKEN_2022 : undefined;
    if (tab === 'hide' && (await st.hide(units, mint, undefined, tokenProgram))) {
      const owner = st.owner;
      if (owner && !sol && coin.decimals !== null) void rememberCoin(owner, coin.mint, { symbol: coin.symbol, decimals: coin.decimals }).catch(() => undefined);
      reset();
    }
    // What she returns to her wallet here is hers to keep in the open — the home page does not offer it back
    // as money that arrived. (Other screens return to the wallet only on the way into a swap, a pool or a stock; what of
    // it stays in the wallet when the next step fails is offered back, on purpose.)
    const returner = st.owner;
    if (tab === 'return' && (await st.giveBack(units, mint, tokenProgram))) {
      if (returner) void noteReturned(returner, mint, units).catch(() => undefined);
      reset();
    }
    if (tab === 'send') {
      const sent = await st.send(to.trim(), units, mint);
      if (sent === 'sent') reset();
      // Any ring coin can go as a link when the recipient has no private balance yet.
      if (sent === 'link') setNeedsLink(true);
    }
  }

  async function asLink() {
    if (units === null) return;
    const url = await usePrivate.getState().makeLink(units, sol ? undefined : coin.mint, { symbol: coin.symbol, decimals: coin.decimals ?? undefined });
    if (url) {
      setLink(url);
      reset();
    }
  }

  const action: PrivateAction = tab === 'send' ? (needsLink ? 'link' : 'send') : tab;
  const label = busy && busy !== 'take' ? (stageLabel ?? w.working) : checking ? w.checkingCoin : tab === 'hide' ? w.hideDo : tab === 'return' ? (whole ? w.returnAll : w.returnDo) : needsLink ? w.makeLink : w.sendDo;
  const refusalLine = refusalKind === 'freezeOrPause' ? w.ringFreezeOrPause : refusalKind === 'hook' ? w.ringHook : refusalKind === 'other' ? w.ringNotAdmitted : null;

  return (
    <div className={s.form}>
      <Segment
        label={w.actions}
        value={tab}
        onChange={(next) => {
          setTab(next);
          setNeedsLink(false);
          setLink(null);
        }}
        items={[
          { id: 'hide', label: w.hideTab },
          { id: 'return', label: w.returnTab },
          { id: 'send', label: w.sendTab },
        ]}
      />
      <CoinPick
        coins={offered}
        value={coin.mint}
        fact={fact}
        w={w}
        onChange={(mint) => {
          setPicked(mint);
          reset();
        }}
      />
      {whole ? <p className={s.line}>{w.returnWhole}</p> : <AmountField label={w.amount} value={amount} onChange={setAmount} unit={coin.symbol} size="s" aside={aside} />}
      {tooMuch ? <p className={s.fail}>{w.tooMuchCoin}</p> : null}
      {refusalLine ? <p className={s.fail}>{refusalLine}</p> : null}
      {tab === 'send' ? (
        <label className={s.field}>
          <span className={s.fieldLabel}>{w.to}</span>
          <input
            className={s.input}
            value={to}
            placeholder={w.toHint}
            spellCheck={false}
            autoComplete="off"
            translate="no"
            onChange={(event) => {
              setTo(event.target.value);
              setNeedsLink(false);
            }}
          />
        </label>
      ) : null}
      {needsLink ? <p className={s.line}>{w.noPrivate(digits(solText(LINK_FEE_LAMPORTS), lang))}</p> : null}
      {firstTime ? <p className={s.line}>{w.newCoin(digits(NEW_COIN_SOL, lang))}</p> : null}
      {tooSmallLink ? <p className={s.fail}>{w.tooSmall}</p> : null}
      <SeenLine action={action} w={w} />
      <Quiet full disabled={!ready} aria-busy={(busy !== null && busy !== 'take') || undefined} onClick={() => void (needsLink ? asLink() : go())}>
        {label}
      </Quiet>
      {link ? (
        <div className={s.linkBox} role="status">
          <Kick>{w.linkReady}</Kick>
          <span className={s.linkText} translate="no">
            {link}
          </span>
          <div className={s.row}>
            <Quiet size="s" onClick={async () => setCopied(await copyText(link))}>
              {copied ? w.copied : w.copy}
            </Quiet>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Links({ w }: { w: Words }) {
  const lang = useLang();
  const links = usePrivate((st) => st.links);
  const busy = usePrivate((st) => st.busy);
  if (!links.length) return null;
  return (
    <div className={s.form}>
      <Kick>{w.myLinks}</Kick>
      <ul className={s.links}>
        {links.map((link) => {
          const known = RING_COINS[link.mint];
          const symbol = link.symbol ?? known?.symbol ?? shortMint(link.mint);
          const decimals = link.decimals ?? known?.decimals ?? null;
          const amountText = coinText(link.amount, decimals);
          return (
            <li key={link.address} className={s.linkRow}>
              <span className={s.grow}>{`${amountText !== null ? digits(amountText, lang) : '—'} ${symbol}`}</span>
              <Quiet size="s" onClick={() => void copyText(link.url)}>
                {w.copy}
              </Quiet>
              <Quiet size="s" disabled={busy !== null} aria-busy={busy === 'take' || undefined} onClick={() => void usePrivate.getState().takeBack(link.address)}>
                {w.takeBack}
              </Quiet>
            </li>
          );
        })}
      </ul>
      <p className={s.line}>{w.linkHonest}</p>
    </div>
  );
}
