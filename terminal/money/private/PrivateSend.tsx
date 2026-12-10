'use client';

import { useEffect, useState } from 'react';
import { MONEY } from '@/city/components/money/words';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { recipientAddress } from '@/city/lib/money/form';
import { checkProblemWords, guardOf, grouped, readRecipient, riskLine, short } from '@/city/lib/money/recipient';
import { useMoneyStore } from '@/city/lib/money/store';
import { GATE_WORDS } from '@/city/lib/money/words';
import { useWallet } from '@/city/lib/trade/wallet';
import { canReceive, solText } from '@/lib/privacy/flows';
import { rememberSendRecipient } from '@/lib/solana/send-recipients.client';
import { resolveSkrName } from '@/lib/solana/skr.client';
import { LINK_FEE_LAMPORTS, LINK_MIN_LAMPORTS, RING_SOL } from '@/lib/privacy/network';
import { chargesFee, feePercent, payableSendFee, payoutFee, type PayoutFeeSetting } from '@/lib/privacy/payouts/fee';
import { loadPrivate } from '@/lib/privacy/sdk.client';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { ContactSuggest } from '@/terminal/money/contacts/Contacts';
import { contactsOpen } from '@/terminal/money/contacts/open';
import { coinText, coinUnits } from '@/terminal/portfolio/private/coins-view';
import { SeenLine, TxLine, failureText, useStageLabel } from '@/terminal/portfolio/private/PrivateBalance';
import { useRemembered } from '@/terminal/portfolio/private/useRemembered';
import { PRIVATE } from '@/terminal/portfolio/private/words';
import ps from '@/terminal/portfolio/private/private.module.css';
import { LeadPress, MoneyGo } from '@/terminal/swap/go';
import { Action, AmountField, CoinLogo, Kick, PrivacyKeysLine, Quiet, QuietLink } from '@/terminal/ui';
import { saidCoin, saidFresh, useSaidSend } from './said';
import { sendCoins, sendStep, type SendCoin } from './send-view';
import { PRIVATE_SEND } from './send-words';
import t from '@/terminal/coin/ticket.module.css';
import s from '@/terminal/swap/swap.module.css';

/** How long the name is asked again before the money moves; past it the press says the name was not checked. */
const NAME_CHECK_MS = 8_000;

/**
 * The open form's recipient check is made for its own coin; a private transfer lands in the ring, not in a token account.
 * Only what is true of the address whatever the coin stops it here: a program's address, an address unsafe for SOL.
 */
const ADDRESS_REFUSALS: ReadonlySet<string> = new Set(['OFF_CURVE_OWNER_UNSUPPORTED', 'UNSAFE_SOL_RECIPIENT']);

/** The pictures kept with the site — no route is asked for them. */
const SOL_PICTURE = '/site/universe/SOL.png';
const USDC_PICTURE = '/site/universe/USDC.png';

function Logo({ coin }: { coin: SendCoin }) {
  const src = coin.logo === 'static' ? (coin.mint === RING_SOL ? SOL_PICTURE : USDC_PICTURE) : coin.logo === 'wallet' ? coin.icon : null;
  return <CoinLogo src={src} symbol={coin.symbol} size="s" />;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * «Money → Send» in the private mode: the same «To» as the open form — an address, a `.sol` / `.skr` name, a
 * contact, with the same checks of a look-alike and a new address — and the coin and amount from the private balance.
 * To a wallet with a private balance the transfer hides the coin and amount; to one without, SOL goes as a link the
 * private balance already makes, and any other coin says so in one line. One press, the wallet's one signature.
 */
export function PrivateSend({ feeSetting }: { feeSetting?: PayoutFeeSetting } = {}) {
  const w = useWords(PRIVATE_SEND);
  const wp = useWords(PRIVATE);
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const phase = usePrivate((st) => st.phase);
  const busy = usePrivate((st) => st.busy);
  const stageLabel = useStageLabel(wp);

  useEffect(() => {
    usePrivate.getState().follow(connection?.wallet ?? null, owner);
  }, [connection?.wallet, owner]);

  if (!owner) return null;
  if (phase === 'loading' || phase === 'none') return <p className={ps.line}>{wp.reading}</p>;
  if (phase === 'failed') {
    return (
      <div className={ps.row}>
        <p className={ps.fail}>{wp.notRead}</p>
        <Quiet size="s" onClick={() => void usePrivate.getState().refresh()}>
          {wp.again}
        </Quiet>
      </div>
    );
  }
  if (phase === 'elsewhere' || phase === 'cannot') {
    return (
      <>
        <p className={ps.line}>{phase === 'elsewhere' ? wp.elsewhere : wp.cannotLine}</p>
        {phase === 'cannot' ? <PrivacyKeysLine /> : null}
        <QuietLink href={phase === 'elsewhere' ? '/portfolio' : '/private/check'}>{phase === 'elsewhere' ? w.toPortfolio : wp.checkWallet}</QuietLink>
      </>
    );
  }
  if (phase === 'off') {
    return (
      <>
        <Kick>{w.title}</Kick>
        <p className={ps.line}>{w.offLine}</p>
        <SeenLine action="enable" w={wp} />
        <Action busy={busy === 'on'} disabled={busy !== null} onClick={() => void usePrivate.getState().turnOn()}>
          {busy === 'on' ? (stageLabel ?? wp.turningOn) : wp.turnOn}
        </Action>
      </>
    );
  }
  if (phase === 'locked') {
    return (
      <>
        <Kick>{w.title}</Kick>
        <p className={ps.line}>{w.lockedLine}</p>
        <Action busy={busy === 'open'} disabled={busy !== null} onClick={() => void usePrivate.getState().unlock()}>
          {busy === 'open' ? (stageLabel ?? wp.working) : wp.openDo}
        </Action>
      </>
    );
  }
  if (phase !== 'ready') return null;
  return (
    <LeadPress.Provider value>
      <Form owner={owner} feeSetting={feeSetting} />
    </LeadPress.Provider>
  );
}

function Form({ owner, feeSetting }: { owner: string; feeSetting?: PayoutFeeSetting }) {
  const w = useWords(PRIVATE_SEND);
  const wp = useWords(PRIVATE);
  const m = useWords(MONEY);
  const g = useWords(GATE_WORDS);
  const lang = useLang();
  const send = useMoneyStore((st) => st.send);
  const assets = useMoneyStore((st) => st.wallet?.assets ?? null);
  const held = usePrivate((st) => st.held);
  const busy = usePrivate((st) => st.busy);
  const failure = usePrivate((st) => st.failure);
  const last = usePrivate((st) => st.last);
  const stageLabel = useStageLabel(wp);
  const remembered = useRemembered(owner);
  const coins = sendCoins(held ?? [], assets ?? [], remembered);
  const [picked, setPicked] = useState<string>(RING_SOL);
  const [draft, setDraft] = useState<Readonly<{ key: string; text: string }>>({ key: '', text: '' });
  const [linkFor, setLinkFor] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [movedFor, setMovedFor] = useState('');
  const [uncheckedFor, setUncheckedFor] = useState('');
  // The name asked again right before the money moves: the whole form waits, as for the wallet.
  const [checking, setChecking] = useState(false);
  // A failure or a signature of another step (a «Hide» in «Portfolio») is not this form's.
  useEffect(() => usePrivate.getState().clearFailure(), []);
  // Whether Ryntra's fee address takes private transfers, as the ring says: the transfer adds the fee only then
  // (`send`, `lib/privacy/flows.ts`), so the line before the signature shows it only then.
  const feeTo = feeSetting && chargesFee(payoutFee(feeSetting)) ? feeSetting.to : null;
  const [feeTakes, setFeeTakes] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    if (!feeTo) return;
    let live = true;
    void loadPrivate()
      .then((ctx) => canReceive(ctx, feeTo))
      .then((takes) => live && setFeeTakes(new Map([[feeTo, takes]])))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [feeTo]);
  // «send 5 USDC privately» — the coin and the amount said, once the private balance's coins are read.
  const saidSend = useSaidSend((st) => st.said);
  const saidReady = saidSend !== null && coins.length > 0;
  useEffect(() => {
    const now = useSaidSend.getState().said;
    if (!saidReady || !now) return;
    useSaidSend.setState({ said: null });
    // Taken once, fresh, and never over a transfer under way.
    if (!saidFresh(now) || usePrivate.getState().busy) return;
    const coin = saidCoin(now, coins) ?? (now.symbol ? null : coins.find((each) => each.mint === picked) ?? coins[0] ?? null);
    if (!coin) return;
    setPicked(coin.mint);
    if (now.amount) setDraft({ key: coin.mint, text: lang === 'uk' ? now.amount.replace('.', ',') : now.amount });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saidReady]);

  if (!coins.length) {
    return (
      <>
        <Kick>{w.title}</Kick>
        <p className={ps.line}>{w.emptyLine}</p>
        <QuietLink href="/portfolio">{w.toPortfolio}</QuietLink>
      </>
    );
  }

  const coin = coins.find((c) => c.mint === picked) ?? coins[0]!;
  const sol = coin.mint === RING_SOL;
  // What was typed belongs to the coin it was typed for: another coin starts empty.
  const typed = draft.key === coin.mint ? draft.text : '';
  const read = readRecipient(send.to, owner);
  const recipient = recipientAddress(send, read);
  const guard = recipient ? guardOf(recipient, owner, send.recents, send.recentsRead) : { lookalike: null, isNew: false };
  const refused = Boolean(recipient && send.check?.status === 'done' && send.check.result?.next === 'none' && ADDRESS_REFUSALS.has(String(send.check.result.problem)));
  const step = sendStep({
    who: { kind: read.kind, name: read.kind === 'name' ? (send.name?.state ?? null) : undefined },
    owner,
    recipient,
    refused,
    lookalike: guard.lookalike !== null,
    isNew: guard.isNew,
    accepted: send.accepted,
    coin,
    typed,
  });
  const units = coinUnits(typed, coin.decimals);
  // «No private balance there» belongs to that recipient, coin and amount: anything changed asks again.
  const said = `${recipient ?? ''}:${coin.mint}:${typed}`;
  const needsLink = linkFor === said;
  const moved = read.kind === 'name' && movedFor === read.name;
  const unchecked = uncheckedFor === said;
  // What the open form says under «To», said here the same way.
  const toLine: Readonly<{ tone: 'info' | 'warn' | 'error'; text: string }> | null =
    read.kind === 'problem'
      ? { tone: 'error', text: read.text }
      : read.kind === 'request'
        ? { tone: 'info', text: w.request }
        : read.kind === 'name' && (!send.name || send.name.state === 'RESOLVING')
          ? { tone: 'info', text: g.finding(read.name) }
          : read.kind === 'name' && send.name?.state === 'NOT_FOUND'
            ? { tone: 'error', text: g.noSuchName(read.name) }
            : read.kind === 'name' && send.name?.state === 'UNAVAILABLE'
              ? { tone: 'warn', text: g.nameUnchecked }
              : step === 'self'
                ? { tone: 'error', text: w.self }
                : refused
                  ? { tone: 'error', text: checkProblemWords(send.check?.result?.problem) }
                  : moved
                    ? { tone: 'warn', text: w.nameMoved }
                    : unchecked
                      ? { tone: 'warn', text: g.nameUnchecked }
                      : null;
  const risk = recipient && send.risk?.address === recipient ? riskLine(send.risk.summary) : null;
  const tooSmallLink = needsLink && sol && units !== null && units < LINK_MIN_LAMPORTS;
  const idle = busy === null && !checking;
  // Ryntra's fee: the transfer's own second output, paid on top — none while the setting is empty, none on a
  // link, none until the ring says the fee's address takes it: the line shows exactly what the transfer charges.
  const fee = needsLink ? null : payableSendFee(units, feeSetting, feeTakes, { from: owner, to: recipient });
  const feeOver = fee !== null && units !== null && coin.hidden !== null && units + fee.amount > coin.hidden;
  const ready = step === 'send' && idle && !tooSmallLink && !feeOver;
  const held$ = coinText(coin.hidden, coin.decimals);

  async function go() {
    if (checking || step !== 'send' || units === null || !recipient) return;
    setLink(null);
    // A name is asked again right before the money moves, as the open form does. The form is shut while it is asked, so
    // what goes is what stood at the press; a name that moved stops here and is read anew, one not answered asks again.
    if (read.kind === 'name') {
      setChecking(true);
      let again: Awaited<ReturnType<typeof resolveSkrName>> | null = null;
      try {
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), NAME_CHECK_MS);
        again = await resolveSkrName(read.name, { signal: stop.signal })
          .catch(() => null)
          .finally(() => clearTimeout(timer));
      } finally {
        setChecking(false);
      }
      if (useMoneyStore.getState().send.to !== send.to) return;
      if (!again || again.state === 'UNAVAILABLE') {
        setUncheckedFor(said);
        return;
      }
      if (again.state !== 'FOUND' || again.address !== recipient) {
        setMovedFor(read.name);
        useMoneyStore.getState().setTo(send.to);
        return;
      }
      setUncheckedFor('');
      setMovedFor('');
    }
    const st = usePrivate.getState();
    if (needsLink) {
      const url = await st.makeLink(units, sol ? undefined : coin.mint, { symbol: coin.symbol, decimals: coin.decimals });
      if (url) {
        setLink(url);
        setDraft({ key: '', text: '' });
        setLinkFor('');
      }
      return;
    }
    const sent = await st.send(recipient, units, sol ? undefined : coin.mint, fee);
    if (sent === 'sent') {
      // Paid once, the address is a known one: the next transfer to it asks nothing, and a look-alike of it is caught.
      try {
        const recents = rememberSendRecipient(window.localStorage, owner, recipient);
        useMoneyStore.setState((state) => ({ send: { ...state.send, recents } }));
      } catch {
        // Storage closed: the next transfer asks again, nothing more.
      }
      setDraft({ key: '', text: '' });
      useMoneyStore.getState().setTo('');
    }
    if (sent === 'link') setLinkFor(said);
  }

  const label = checking ? g.findingName : busy !== null && busy !== 'take' ? (stageLabel ?? wp.working) : needsLink ? wp.makeLink : step === 'send' ? wp.sendDo : step === 'request' || step === 'self' ? g.checkRecipient : step === 'who' ? g.enterWho : step === 'finding' ? g.findingName : step === 'no-name' ? w.noName : step === 'check-whole' ? g.checkWhole : step === 'check-new' ? g.checkNew : step === 'over' ? w.over : g.enterAmount;

  return (
    <>
      <Kick>{w.title}</Kick>
      <label className={s.big}>
        <span className={s.bigHead}>
          <Kick>{m.to}</Kick>
        </span>
        <input
          className={s.text}
          value={send.to}
          onChange={(event) => useMoneyStore.getState().setTo(event.target.value)}
          placeholder={m.toPlaceholder}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          translate="no"
          disabled={!idle}
        />
      </label>
      {contactsOpen() ? <ContactSuggest owner={owner} typed={send.to} disabled={!idle} onPick={(to) => useMoneyStore.getState().setTo(to)} /> : null}
      {send.name?.state === 'FOUND' && recipient ? (
        <p className={s.termsLine} translate="no">
          {send.name.name} → {short(recipient)}
        </p>
      ) : null}
      {toLine ? (
        <p className={t.note} data-tone={toLine.tone} role={toLine.tone === 'error' ? 'alert' : 'status'}>
          {toLine.text}
        </p>
      ) : null}
      {risk ? (
        <p className={t.note} data-tone={risk.tone} role="alert">
          {risk.text}
        </p>
      ) : null}
      {recipient && (guard.lookalike || guard.isNew) ? (
        <div className={s.hold} role="alert">
          <span>{guard.lookalike ? (guard.lookalike === owner ? m.looksYours : m.looksRecent) : m.newAddress}</span>
          <span className={s.addressValue} translate="no">
            {grouped(recipient)}
          </span>
          {step === 'check-whole' || step === 'check-new' ? (
            <Quiet size="s" onClick={() => (step === 'check-whole' ? useMoneyStore.getState().acceptLookalike() : useMoneyStore.getState().acceptFresh())}>
              {step === 'check-whole' ? m.rightAddress : m.addressChecked}
            </Quiet>
          ) : null}
        </div>
      ) : null}
      {coins.length > 1 ? (
        <div className={ps.pick} role="radiogroup" aria-label={w.coin}>
          {coins.map((c) => (
            <button key={c.mint} type="button" role="radio" aria-checked={c.mint === coin.mint} className={ps.pickItem} disabled={!idle} onClick={() => setPicked(c.mint)}>
              <Logo coin={c} />
              <span translate="no">{c.symbol}</span>
            </button>
          ))}
        </div>
      ) : null}
      <fieldset className={t.group} disabled={!idle}>
        <AmountField label={m.amount} value={typed} onChange={(text) => setDraft({ key: coin.mint, text })} unit={coin.symbol} size="s" aside={held$ === null ? undefined : w.inPrivate(`${digits(held$, lang)} ${coin.symbol}`)} />
      </fieldset>
      {needsLink ? <p className={t.note}>{wp.noPrivate(digits(solText(LINK_FEE_LAMPORTS), lang))}</p> : null}
      {tooSmallLink ? (
        <p className={t.note} data-tone="error" role="alert">
          {wp.tooSmall}
        </p>
      ) : null}
      {fee ? (
        <p className={t.note} data-tone={feeOver ? 'error' : undefined} data-send-fee="">
          {feeOver ? w.over : w.fee(`${digits(coinText(fee.amount, coin.decimals) ?? '0', lang)} ${coin.symbol}`, digits(feePercent(fee.bps), lang))}
        </p>
      ) : null}
      {failure ? (
        <p className={t.note} data-tone="error" role="alert" data-failure={failure.code}>
          {failureText(failure, wp)}
        </p>
      ) : null}
      <div className={s.grow} />
      <SeenLine action={needsLink ? 'link' : 'send'} w={wp} />
      <MoneyGo onClick={() => void go()} disabled={!ready} busy={checking || (busy !== null && busy !== 'take')}>
        {label}
      </MoneyGo>
      {link ? (
        <div className={ps.linkBox} role="status">
          <Kick>{wp.linkReady}</Kick>
          <span className={ps.linkText} translate="no">
            {link}
          </span>
          <div className={ps.row}>
            <Quiet size="s" onClick={async () => setCopied(await copyText(link))}>
              {copied ? wp.copied : wp.copy}
            </Quiet>
          </div>
        </div>
      ) : null}
      {last && (last.action === 'send' || last.action === 'link') && idle && !failure ? <TxLine signature={last.signature} w={wp} /> : null}
    </>
  );
}
