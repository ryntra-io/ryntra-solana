'use client';

import { useEffect, useState } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Facts as KitFacts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, AmountField, Kick, NoteField, Page, PageHead, Panel, Quiet, QuietLink, Segment, Title } from '@/terminal/ui';
import type { PariTicket } from './flow';
import {
  COLLECT_CHOICES,
  LAUNCH_RENT_LAMPORTS,
  MIN_STAKE_RAW,
  PARI_PATH,
  QUICK_COINS,
  STAKE_COIN,
  coinText,
  emptyForm,
  localOfSeconds,
  readyOf,
  stakeChoices,
  stakeCoinOf,
  judgeChoices,
  judgeShown,
  lacksOf,
  openBody,
  pariHref,
  rawOfTyped,
  solText,
  type Judge,
  type PariView,
  type Lack,
  type PariForm,
} from './model';
import { Field, Outcome, Refused, RiskLine, costLine, useCoin, useMinuteText, useQuestion } from './parts';
import { LOCKED, useOpenTicket } from './store';
import { useJudge, useNow } from './usePari';
import { PARI } from './words';
import p from './pari.module.css';

type W = (typeof PARI)['en'];

/** With a wallet, the exact bytes follow the form after this pause, once per choice. */
const AUTO_MS = 600;
/** The question's own limit, as the program writes a name: 64 bytes — the field stops at 64 letters, the check counts bytes. */
const QUESTION_MAX = 64;

const LACK_WORD: Readonly<Record<Exclude<Lack, 'minimum'>, keyof W>> = {
  asset: 'lAsset',
  threshold: 'lThreshold',
  minute: 'lMinute',
  minuteSoon: 'lMinuteSoon',
  minuteFar: 'lMinuteFar',
  question: 'lQuestion',
  questionLong: 'lQuestionLong',
  known: 'lKnown',
  knownSoon: 'lKnownSoon',
  knownFar: 'lKnownFar',
  collect: 'lCollect',
  coin: 'lCoin',
  coinMissing: 'lCoinMissing',
  coinSol: 'lCoinSol',
  amount: 'lAmount',
  judgeWallet: 'lJudgeWallet',
  invited: 'lInvited',
  invitedMany: 'lInvitedMany',
};

const COLLECT_WORD: Readonly<Record<(typeof COLLECT_CHOICES)[number], keyof W>> = { 600: 'c600', 3600: 'c3600', 21600: 'c21600', 86400: 'c86400', 259200: 'c259200' };
/** The collection's own moment beside the quick lengths. */
const OWN = 'own';

const JUDGE_WORD: Readonly<Record<Judge, keyof W>> = { ryntra: 'launchRyntra', me: 'jChoiceMe', wallet: 'jChoiceWallet' };

/**
 * What the new bet's ticket opens, as its own run says, before the signature: the question, the stake, the deciding
 * minute and when stakes close.
 */
function ticketFacts(w: W, ticket: PariTicket, c: PariView['collateral'], coin: (raw: bigint | string, c: PariView['collateral']) => string, minute: (seconds: number) => string, question: (view: Pick<PariView, 'rule' | 'name'>) => string): (readonly [string, string | null])[] {
  const f = ticket.facts;
  const name = typeof f.name === 'string' ? f.name : null;
  let asked = name;
  try {
    // A price bet's question in words, from the rule the run wrote; its stored name is only a short code.
    if (name !== null && typeof f.rule === 'string') asked = question({ rule: JSON.parse(f.rule) as PariView['rule'], name });
  } catch {
    asked = name;
  }
  const staked = BigInt(ticket.changes.collateral || '0');
  const num = (v: unknown) => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
  };
  const decides = num(f.decidesAt);
  const closes = num(f.commitEnd);
  return [
    [w.question, asked],
    [w.youStake, staked < 0n ? coin(-staked, c) : null],
    [w.fDecides, decides === null ? null : minute(decides)],
    [w.fStakesClose, closes === null ? null : minute(closes)],
  ];
}

/**
 * «New bet» at `/predictions/pari/new`: what it is about — a coin's price at a minute, or the creator's own
 * event —, the creator's side and stake, how long stakes are taken, who judges, who is invited and who starts the
 * market. Ryntra as the judge is offered only while its judge is set up, and only for a price; with it, the launch's rent
 * is said in one line before the signature. Built while the person reads it; one signature opens the bet with the stake.
 */
export function NewPariScreen() {
  const w = useWords(PARI);
  const lang = useLang();
  const coin = useCoin();
  const now = useNow();
  const ryntra = useJudge();
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const holdingsFor = useWallet((st) => st.holdings);
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  // The minutes are the person's local time: drawn empty on the server, filled in the browser.
  const [form, setForm] = useState<PariForm>(() => ({ ...emptyForm(0), minute: '', known: '', collectUntil: '' }));
  useEffect(() => {
    const at = Math.floor(Date.now() / 1000);
    const fresh = emptyForm(at);
    // A ready bet from the list comes filled in: its coin, side of the level, the level and the minute.
    const ready = readyOf(window.location.search, at);
    setForm((was) => ({
      ...was,
      minute: was.minute || fresh.minute,
      known: was.known || fresh.known,
      collectUntil: was.collectUntil || fresh.collectUntil,
      ...(ready ? { template: 'price' as const, asset: ready.asset, kind: ready.kind, threshold: ready.threshold, minute: localOfSeconds(ready.at) } : {}),
    }));
  }, []);
  const [tried, setTried] = useState(false);
  const set = <K extends keyof PariForm>(field: K, value: PariForm[K]) => setForm((was) => ({ ...was, [field]: value }));

  const minuteText = useMinuteText();
  const question = useQuestion();
  const pick = stakeCoinOf(form.stake, holdings);
  const c = pick.ok ? pick.coin : STAKE_COIN;
  const facts = { now, coin: pick, ryntra, owner, lang } as const;
  const judge = judgeShown(form, ryntra);
  const lacks = lacksOf(form, facts);
  const ready = owner !== null && lacks.length === 0;
  const key = ready ? JSON.stringify([form, owner, ryntra, c.mint, lang]) : null;

  const phase = useOpenTicket((st) => st.phase);
  const built = useOpenTicket((st) => st.built);
  const refusal = useOpenTicket((st) => st.refusal);
  const reason = useOpenTicket((st) => st.reason);
  const outcome = useOpenTicket((st) => st.outcome);
  const stateKey = useOpenTicket((st) => st.key);
  const shown = built && stateKey === key ? built.ticket : null;
  const busy = phase === 'building' || LOCKED.has(phase);

  useEffect(() => {
    if (outcome) return;
    const timer = setTimeout(() => {
      // The body is made when the ticket is built — and made again, minutes counted afresh, if its bytes age.
      void useOpenTicket.getState().prepare(key && owner ? (at: number) => openBody(form, { ...facts, now: at, owner }) : null, key);
    }, AUTO_MS);
    return () => clearTimeout(timer);
    // The body follows the key: one build per choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => useOpenTicket.getState().again(), []);

  const held = pick.ok ? spendable(holdings, c.mint) : null;
  const quick = stakeChoices(holdings);
  const typedRaw = pick.ok ? rawOfTyped(form.amount, c.decimals, lang) : null;
  const short = held !== null && typedRaw !== null && typedRaw > held;
  const ryntraLaunch = judge === 'ryntra' && form.launch === 'ryntra';
  const rent = shown ? BigInt(shown.changes.prepaidLamports || '0') : LAUNCH_RENT_LAMPORTS;
  const lack = lacks[0] ?? null;
  const lackLine = !lack || (!tried && form.amount === '') ? null : lack === 'minimum' ? w.lMinimum(coin(MIN_STAKE_RAW, c)) : (w[LACK_WORD[lack]] as string);
  const sideWord = form.side === 'yes' ? w.yes : w.no;

  const press = () => {
    if (!connection) return connectWallet();
    if (lacks.length) return setTried(true);
    if (shown) return void useOpenTicket.getState().confirm(connection);
    void useOpenTicket.getState().prepare((at: number) => openBody(form, { ...facts, now: at, owner: connection.address }), key);
  };

  const back = (
    <QuietLink href={PARI_PATH} size="s">
      {w.back}
    </QuietLink>
  );

  const sideFields = (
    <fieldset className={p.form} disabled={LOCKED.has(phase)}>
      <div className={p.choice}>
        <Kick>{w.yourSide}</Kick>
        <Segment<'yes' | 'no'>
          label={w.yourSide}
          value={form.side}
          onChange={(id) => set('side', id)}
          items={[
            { id: 'yes', label: w.yes, tone: 'buy' },
            { id: 'no', label: w.no, tone: 'sell' },
          ]}
        />
      </div>
      <Field
        label={w.stakeCoin}
        value={form.stake}
        placeholder={w.coinHint}
        onChange={(text) => set('stake', text.trim())}
        bad={tried && !pick.ok}
        aside={
          <span className={p.tools}>
            {quick.map((choice) => (
              <Quiet key={choice.mint} size="s" onClick={() => set('stake', choice.text)} aria-pressed={pick.ok && pick.coin.mint === choice.mint}>
                {choice.symbol}
              </Quiet>
            ))}
          </span>
        }
      />
      <AmountField
        label={w.amount}
        aside={held !== null ? w.balance(digits(coinText(held, c.decimals) || '0', lang)) : undefined}
        value={form.amount}
        onChange={(text) => set('amount', text)}
        asset={{ symbol: c.symbol, icon: iconOf(c.mint) }}
      />
    </fieldset>
  );

  const ticket = (
    <Panel tone="hi" gap={14} label={w.stakeTitle}>
      <Title as="h2">{w.stakeTitle}</Title>
      {outcome ? (
        <Outcome
          outcome={outcome}
          following={phase === 'following'}
          onCheck={() => void useOpenTicket.getState().recheck()}
          onDone={() => {
            useOpenTicket.getState().again();
            setForm(emptyForm(Math.floor(Date.now() / 1000)));
            setTried(false);
          }}
          extra={outcome.kind === 'done' && built ? <QuietLink href={pariHref(built.ticket.vault)}>{w.toBet}</QuietLink> : null}
        />
      ) : (
        <>
          <div className={p.ticketFields}>
            {sideFields}
            <p className={p.stakeLine}>{ryntraLaunch ? digits(w.rentLine(solText(rent)), lang) : w.selfLaunchLine}</p>
            {shown ? (
              <>
                <KitFacts rows={ticketFacts(w, shown, c, coin, minuteText, question)} />
                <OneLine label={w.details} line={costLine(w, shown, lang)}>
                  <p>{w.risk1}</p>
                  <p>{w.risk2}</p>
                </OneLine>
              </>
            ) : null}
            <RiskLine />
            {lackLine ? <Note>{lackLine}</Note> : short && !refusal ? <Note>{w.rBalance}</Note> : null}
            {refusal ? <Refused refusal={refusal} reason={reason} /> : null}
          </div>
          <Action onClick={press} busy={busy} disabled={busy}>
            {connection ? (phase === 'building' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.open(sideWord)) : w.connect}
          </Action>
        </>
      )}
    </Panel>
  );

  return (
    <Page kind="cabinet" data-pari-new="" data-state={outcome ? outcome.kind : (refusal ?? phase)} data-judge={judge}>
      <PageHead title={w.newTitle} tabs={back} />
      <ActionBody side={ticket} sideLabel={w.stakeTitle}>
        <Panel gap={16} label={w.termsTitle} edge>
          <Title as="h2">{w.termsTitle}</Title>
          <fieldset className={p.form} disabled={LOCKED.has(phase) || outcome !== null}>
            <div className={p.choice}>
              <Kick>{w.kind}</Kick>
              <Segment<'price' | 'event'>
                label={w.kind}
                value={form.template}
                onChange={(id) => set('template', id)}
                items={[
                  { id: 'price', label: w.tPrice },
                  { id: 'event', label: w.tEvent },
                ]}
              />
            </div>
            {form.template === 'price' ? (
              <>
                <Field
                  label={w.coin}
                  value={form.asset}
                  onChange={(text) => set('asset', text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))}
                  bad={tried && lacks.includes('asset')}
                  aside={
                    <span className={p.tools}>
                      {QUICK_COINS.map((ticker) => (
                        <Quiet key={ticker} size="s" onClick={() => set('asset', ticker)} aria-pressed={form.asset === ticker}>
                          {ticker}
                        </Quiet>
                      ))}
                    </span>
                  }
                />
                <div className={p.choice}>
                  <Kick>{w.dir}</Kick>
                  <Segment<'price_above' | 'price_below'>
                    label={w.dir}
                    value={form.kind}
                    onChange={(id) => set('kind', id)}
                    items={[
                      { id: 'price_above', label: w.above },
                      { id: 'price_below', label: w.below },
                    ]}
                  />
                </div>
                <AmountField label={w.level} value={form.threshold} onChange={(text) => set('threshold', text)} unit="$" />
                <Field label={w.minute} type="datetime-local" value={form.minute} onChange={(text) => set('minute', text)} bad={tried && lacks.some((l) => l.startsWith('minute'))} />
              </>
            ) : (
              <>
                <div className={p.choice}>
                  <Kick>{w.question}</Kick>
                  <NoteField label={w.question} placeholder={w.questionHint} value={form.question} onChange={(text) => set('question', text)} max={QUESTION_MAX} rows={2} />
                </div>
                <Field label={w.known} type="datetime-local" value={form.known} onChange={(text) => set('known', text)} bad={tried && lacks.some((l) => l.startsWith('known'))} />
              </>
            )}
            <div className={p.choice}>
              <Kick>{w.collectFor}</Kick>
              <Segment<string>
                label={w.collectFor}
                value={form.collect === null ? OWN : String(form.collect)}
                onChange={(id) => set('collect', id === OWN ? null : Number(id))}
                items={[...COLLECT_CHOICES.map((seconds) => ({ id: String(seconds), label: w[COLLECT_WORD[seconds]] as string })), { id: OWN, label: w.cOwn }]}
              />
            </div>
            {form.collect === null ? <Field label={w.collectUntil} type="datetime-local" value={form.collectUntil} onChange={(text) => set('collectUntil', text)} bad={tried && lacks.includes('collect')} /> : null}
            <div className={p.choice}>
              <Kick>{w.judge}</Kick>
              <Segment<Judge> label={w.judge} value={judge} onChange={(id) => set('judge', id)} items={judgeChoices(form.template, ryntra).map((id) => ({ id, label: w[JUDGE_WORD[id]] as string }))} />
            </div>
            {judge === 'wallet' ? <Field label={w.judgeWallet} value={form.judgeWallet} placeholder={w.walletHint} onChange={(text) => set('judgeWallet', text.trim())} bad={tried && lacks.includes('judgeWallet')} /> : null}
            {judge === 'ryntra' ? (
              <div className={p.choice}>
                <Kick>{w.launchBy}</Kick>
                <Segment<'ryntra' | 'self'>
                  label={w.launchBy}
                  value={form.launch}
                  onChange={(id) => set('launch', id)}
                  items={[
                    { id: 'ryntra', label: w.launchRyntra },
                    { id: 'self', label: w.launchSelf },
                  ]}
                />
              </div>
            ) : null}
            <Field label={w.invited} lines={2} placeholder={w.invitedHint} value={form.invited} onChange={(text) => set('invited', text)} bad={tried && (lacks.includes('invited') || lacks.includes('invitedMany'))} />
          </fieldset>
        </Panel>
      </ActionBody>
    </Page>
  );
}
