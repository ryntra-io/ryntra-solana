'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { textFromRaw } from '@/lib/earn/model';
import type { PmAmmActionTicket, ShelfSummary } from '@/lib/predictions/shelf/types';
import { Facts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { Action, ActionBody, AmountField, CoinLogo, Info, NoteField, Page, PageHead, Panel, Quiet, QuietLink, Shares, Slider, TextField, Tile, Title } from '@/terminal/ui';
import { BLANK_FORM, CHANCE_MAX, CHANCE_MIN, END_AHEAD_SECONDS, MARKET_RENT_LAMPORTS, PAY_USDC, POOL_PROVIDER, QUESTION_LETTERS, QUICK_ENDS, SMALLEST_DEPOSIT_RAW, chanceOf, coinText, createIntent, createProblem, endOf, intentKey, lettersOf, localField, actionRefusalLine, moveText, payCoins, percentOfBps, quickEnd, quickLabel, rentOf, solText, type CreateForm, type PayCoin, type QuickEnd } from '../actions';
import { PREDICT_PATH, dayOptions, marketHref, refusalLine, type Refusal } from '../model';
import { Outcome } from '../Outcome';
import { MarketCard } from '../PredictScreen';
import { readCreateMarket } from '../say';
import { LOCKED, useCreateTicket } from '../store';
import { PREDICT } from '../words';
import t from '@/terminal/coin/ticket.module.css';
import v from '../predict.module.css';

type W = (typeof PREDICT)['en'];

/** The approved design's quick amounts, in dollars. */
const QUICK = ['10', '50', '100', '500'] as const;
const QUICK_WORD = { day: 'cDay', week: 'cWeek', month: 'cMonth', quarter: 'cQuarter' } as const;
/** What a creator may write of the rule and the source, as the shelf's route takes them. */
const RULE_MAX = 1_200;
const SOURCE_MAX = 600;
/** The fee the pool takes of a trade and the creator's half of it, basis points — the ticket's own once it is built. */
const FEE_BPS = 200;

/** The market as its card will show it on the list: the question, the chance, both sides at their price, the pool. */
function previewOf(form: CreateForm, w: W, owner: string | null, coin: PayCoin): ShelfSummary {
  const yes = form.chance / 100;
  const end = endOf(form.end);
  const typed = form.liquidity.trim().replace(',', '.');
  const heldRaw = /^\d+(\.\d+)?$/.test(typed) ? String(Math.round(Number(typed) * 10 ** coin.decimals)) : null;
  const leading = [
    { id: 'yes', label: 'Yes', probability: yes, venueMarketId: 'new' },
    { id: 'no', label: 'No', probability: 1 - yes, venueMarketId: 'new' },
  ];
  return {
    provider: POOL_PROVIDER,
    label: '',
    summary: { id: 'new', title: form.question.trim() || w.previewQuestion, subtitle: null, image: null, status: 'open', venue: POOL_PROVIDER, venues: [POOL_PROVIDER], volume: null, endDate: end === null ? null : new Date(end).toISOString(), categories: [], marketCount: 1, aggKey: null, structureType: 'binary', arbReturn: null, leading, pool: { createdAt: '', creator: owner ?? '', ryntra: false, heldRaw, coin, feeBps: FEE_BPS, winner: null } },
  };
}

/**
 * What the wallet is asked to sign, read before it is: what leaves the wallet — the liquidity, the market's rent, the
 * network's cost —, what the creator earns of every trade, who names the result, what the pool's own model says of the
 * liquidity by the end, and the protocol's risk. Figures and single lines; how the pool works stands behind its «i».
 */
function Review({ ticket, form, w }: { ticket: PmAmmActionTicket; form: CreateForm; w: W }) {
  const lang = useLang();
  const end = endOf(form.end);
  const day = end === null ? w.none : dateText(end, { ...dayOptions(end, Date.now()), hour: '2-digit', minute: '2-digit' }, lang);
  const pct = (bps: number) => digits(percentOfBps(bps), lang);
  const rent = rentOf(ticket);
  const model = ticket.program.paperExpectation;
  return (
    <>
      <div className={v.reviewHead}>
        <h3 className={v.eventTitle}>{String(ticket.facts.question ?? form.question)}</h3>
        <span className={v.kick}>{w.cUntilStart(day, pct(ticket.terms.openingBps ?? form.chance * 100))}</span>
      </div>
      <div className={v.reviewFacts}>
        <Facts
          rows={[
            [w.fLeaves, digits(moveText(ticket.moves.collateral, ticket.pay.decimals, ticket.pay.symbol) ?? '', lang)],
            [w.fRent, rent && !rent.back ? digits(rent.text, lang) : null],
            [w.fNetwork, digits(solText(ticket.networkFeeLamports, 5), lang)],
            [w.fYourFee, w.fYourFeeValue(pct(ticket.program.creatorFeeBps), pct(ticket.program.swapFeeBps))],
            [w.resultBy, w.fResultValue],
          ]}
        />
      </div>
      <OneLine tone="warn" label={w.fModelInfo} line={w.fModel(pct(model.endValueBps))}>
        <p>{w.fModelText1(pct(model.atOpeningBps))}</p>
        <p>{w.fModelText2}</p>
        <p>{w.oneSignature}</p>
        <p>{w.keysText}</p>
      </OneLine>
      <Note tone="plain">{ticket.risk[lang]}</Note>
    </>
  );
}

/**
 * «Create a market» — the shelf's own form, at `/predictions/new`: anyone opens a «Yes / No» market from here. The
 * question (the network holds it in 64 bytes), when it ends — in the person's own zone —, the chance it opens at, and
 * the liquidity that opens its pool, with no cap of Ryntra's; the rule and its public source behind one disclosure.
 * Beside the form: the market's card as the list will show it, and what a creator gets. «Review market» asks the
 * server for the exact bytes — built, checked and simulated on mainnet; what they do is read before the one amber
 * action opens the wallet over exactly them. Once the market lands its own page opens. A sentence said to the agent's
 * line fills the question and the end; it never signs.
 */
export function CreateScreen() {
  const w = useWords(PREDICT);
  const lang = useLang();
  const router = useRouter();
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  // The coin the market is paid in: USDC unless the person picks another coin of the wallet's.
  const coins = useMemo(() => payCoins(holdings), [holdings]);
  const [coinMint, setCoinMint] = useState<string>(PAY_USDC.mint);
  const [menu, setMenu] = useState(false);
  const coin = coins.find((each) => each.mint === coinMint) ?? PAY_USDC;
  const held = spendable(holdings, coin.mint);

  const [form, setForm] = useState<CreateForm>(BLANK_FORM);
  const [chanceText, setChanceText] = useState(String(BLANK_FORM.chance));
  const [quick, setQuick] = useState<QuickEnd | null>(null);
  const [rules, setRules] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  // The clock the form's bounds are held to; the first paint knows none, so the server and the browser draw the same.
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const phase = useCreateTicket((st) => st.phase);
  const built = useCreateTicket((st) => st.built);
  const refusal = useCreateTicket((st) => st.refusal);
  const reason = useCreateTicket((st) => st.reason);
  const outcome = useCreateTicket((st) => st.outcome);
  const stateKey = useCreateTicket((st) => st.key);
  // Another visit, another market: nothing built for the last one stands here.
  useEffect(() => () => useCreateTicket.getState().again(), []);

  const change = (part: Partial<CreateForm>) => {
    if (LOCKED.has(useCreateTicket.getState().phase)) return;
    setForm((was) => ({ ...was, ...part }));
  };
  // A sentence said to the agent's line: the question and the end, filled; the person does the rest.
  useAskHere((ask) => {
    const said = readCreateMarket(ask.said);
    // What the wallet is signing holds still: the line fills the form only before or after.
    if (!said || LOCKED.has(useCreateTicket.getState().phase)) return;
    useCreateTicket.getState().again();
    setReviewing(false);
    setQuick(null);
    setForm((was) => ({ ...was, question: said.question, end: said.endsAt === null ? was.end : localField(said.endsAt) }));
  });

  const letters = lettersOf(form.question.trim());
  const problem = now ? createProblem(form, now, coin.decimals, held) : 'missing';
  const chanceTyped = chanceOf(chanceText) !== null && Number(chanceText) >= CHANCE_MIN;
  const intent = useMemo(() => (now && chanceTyped ? createIntent(owner, form, now, coin.decimals, held, coin.mint) : null), [owner, form, now, held, chanceTyped, coin.decimals, coin.mint]);
  const key = intent ? intentKey(intent) : null;
  const shown = built && stateKey === key ? built.ticket : null;
  // The ticket read last stays on screen while its bytes are built again: the review never falls back to the form.
  const last = useRef<PmAmmActionTicket | null>(null);
  if (shown) last.current = shown;
  const review = reviewing && (shown ?? (phase === 'building' ? last.current : null));
  // A refusal sends the person back to the form, with its one line there.
  useEffect(() => {
    if (refusal) setReviewing(false);
  }, [refusal]);
  // Landed: the market's own page, with its link to share.
  const landed = outcome?.kind === 'done' && built ? built.ticket.market : null;
  useEffect(() => {
    if (landed) router.push(`${marketHref(POOL_PROVIDER, landed)}?new=1`);
  }, [landed, router]);

  const end = endOf(form.end);
  const busy = phase === 'building' || LOCKED.has(phase);
  // The program's figures in the line read in the person's own form of numbers.
  const refused = refusal ? digits(actionRefusalLine(w, refusal, reason, (r: Refusal) => refusalLine(w, r, POOL_PROVIDER, null)), lang) : null;
  const press = () => {
    if (!connection) return connectWallet();
    if (review && shown) return void useCreateTicket.getState().confirm(connection);
    if (!intent) return;
    setReviewing(true);
    void useCreateTicket.getState().prepare(intent, key);
  };
  const edit = () => {
    useCreateTicket.getState().again();
    last.current = null;
    setReviewing(false);
  };
  const label = !connection ? w.connect : phase === 'building' ? w.preparing : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : review ? w.create : w.cReview;
  const long = problem === 'questionLong';
  // Said only when the limit is hit, in letters, as the counter counts.
  const line =
    problem === 'questionLong'
      ? w.cQuestionLong(String(QUESTION_LETTERS))
      : problem === 'endNear'
        ? w.aEndNear(String(Math.ceil(END_AHEAD_SECONDS / 60)))
        : problem === 'liquiditySmall'
          ? w.aSmallest(digits(`${coinText(SMALLEST_DEPOSIT_RAW, coin.decimals)} ${coin.symbol}`, lang))
          : problem === 'balance'
            ? w.rBalance
            : null;

  const back = (
    <QuietLink href={PREDICT_PATH} size="s">
      {w.back}
    </QuietLink>
  );
  const preview = useMemo(() => previewOf(form, w, owner, coin), [form, w, owner, coin]);
  const side = (
    <>
      <div className={v.preview} inert>
        <span className={v.kick}>{w.previewTitle}</span>
        <MarketCard row={preview} w={w} />
      </div>
      <div className={v.sideTiles}>
        <Tile label={w.fYourFee} value={digits(percentOfBps(FEE_BPS / 2), lang)} />
        <Tile label={w.resultBy} value={w.you} />
        <Tile label={w.fRent} value={digits(solText(MARKET_RENT_LAMPORTS), lang)} />
      </div>
    </>
  );

  return (
    <Page kind="studio" data-predict-create="" data-state={outcome ? outcome.kind : review ? 'review' : phase === 'building' ? 'building' : 'form'} data-stop={problem ?? undefined}>
      <PageHead title={w.createTitle} tabs={back} />
      <ActionBody side={side} sideLabel={w.previewTitle}>
        <Panel tone="hi" pad="l" gap={16} edge label={w.createTitle} className={v.createPanel}>
          {outcome ? (
            <Outcome outcome={outcome} done={w.doneCreate} following={phase === 'following'} onCheck={() => void useCreateTicket.getState().recheck()} onDone={edit}>
              {landed ? (
                <Action onClick={() => router.push(`${marketHref(POOL_PROVIDER, landed)}?new=1`)}>{w.openMarket}</Action>
              ) : (
                <Quiet full onClick={edit}>
                  {w.ok}
                </Quiet>
              )}
            </Outcome>
          ) : review ? (
            <>
              <Title as="h2">{w.cReviewTitle}</Title>
              <Review ticket={review} form={form} w={w} />
              <div className={v.act}>
                <Action onClick={press} busy={busy} disabled={busy || !shown}>
                  {label}
                </Action>
                <Quiet full onClick={edit} disabled={LOCKED.has(phase)}>
                  {w.cEdit}
                </Quiet>
              </div>
            </>
          ) : (
            <>
              <fieldset className={v.form} disabled={busy}>
                <div className={v.block}>
                  <TextField
                    label={w.cQuestion}
                    lines={2}
                    max={200}
                    bad={long}
                    value={form.question}
                    placeholder={w.cQuestionHint}
                    onChange={(question) => change({ question })}
                    aside={
                      <span className={v.count} data-over={long ? '' : undefined}>
                        {digits(w.cCount(String(letters), String(QUESTION_LETTERS)), lang)}
                      </span>
                    }
                  />
                </div>
                <div className={v.block}>
                  <TextField
                    label={w.cEnd}
                    type="datetime-local"
                    bad={problem === 'endNear'}
                    value={form.end}
                    min={now ? localField(now) : undefined}
                    onChange={(end) => {
                      setQuick(null);
                      change({ end });
                    }}
                    aside={
                      <Info label={w.cEndInfo}>
                        <span className={v.infoLines}>
                          <span>{end === null ? w.cEndNone : w.cEndUtc(dateText(end, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }, lang))}</span>
                          <span>{w.cEndAfter}</span>
                        </span>
                      </Info>
                    }
                  />
                  <Shares
                    label={w.cQuickEnd}
                    value={quick}
                    onPick={(id) => {
                      setQuick(id);
                      change({ end: quickEnd(id, Date.now()) });
                    }}
                    options={QUICK_ENDS.map((id) => ({ id, label: w[QUICK_WORD[id]] }))}
                  />
                </div>
                <div className={v.chance}>
                  <AmountField
                    size="s"
                    whole
                    label={w.cChance}
                    unit="%"
                    value={chanceText}
                    onChange={(text) => {
                      const typed = text.slice(0, 2);
                      setChanceText(typed);
                      const chance = chanceOf(typed);
                      if (chance !== null && Number(typed) >= CHANCE_MIN) change({ chance });
                    }}
                  />
                  <div className={v.chanceSide}>
                    <Slider
                      label={w.cChance}
                      min={CHANCE_MIN}
                      max={CHANCE_MAX}
                      value={form.chance}
                      valueText={`${form.chance}%`}
                      onChange={(chance) => {
                        setChanceText(String(chance));
                        change({ chance });
                      }}
                    />
                    <div className={v.chanceEnds} aria-hidden="true">
                      <span className={v.yes}>{`${w.yes} ${form.chance}%`}</span>
                      <span className={v.no}>{`${w.no} ${100 - form.chance}%`}</span>
                    </div>
                  </div>
                </div>
                <div className={v.block}>
                  <AmountField
                    label={w.cLiquidity}
                    aside={held !== null ? w.balance(digits(textFromRaw(held, coin.decimals, 2) || '0', lang)) : undefined}
                    value={form.liquidity}
                    onChange={(liquidity) => change({ liquidity })}
                    asset={{ symbol: coin.symbol, icon: iconOf(coin.mint) }}
                    onAsset={coins.length > 1 ? () => setMenu((was) => !was) : undefined}
                    assetLabel={w.cCoin}
                    assetOpen={coins.length > 1 ? menu : undefined}
                  />
                  {menu && coins.length > 1 ? (
                    <div className={v.coinList} role="menu" aria-label={w.cCoin}>
                      {coins.map((each) => (
                        <button
                          key={each.mint}
                          type="button"
                          role="menuitemradio"
                          aria-checked={each.mint === coin.mint}
                          className={t.menuRow}
                          onClick={() => {
                            setMenu(false);
                            setCoinMint(each.mint);
                          }}
                        >
                          <CoinLogo src={iconOf(each.mint)} symbol={each.symbol} size="s" />
                          <span className={t.menuName}>{each.symbol}</span>
                          <span className={t.menuAside}>{digits(textFromRaw(spendable(holdings, each.mint) ?? 0n, each.decimals, 2) || '0', lang)}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <Shares label={w.quick} value={(QUICK as readonly string[]).includes(form.liquidity) ? (form.liquidity as (typeof QUICK)[number]) : null} onPick={(liquidity) => change({ liquidity })} options={QUICK.map((id) => ({ id, label: quickLabel(id, coin.symbol) }))} />
                </div>
                <div className={v.rules}>
                  <Quiet size="s" aria-expanded={rules} onClick={() => setRules((was) => !was)}>
                    {w.rules}
                  </Quiet>
                  {rules ? (
                    <div className={v.ruleFields}>
                      <NoteField label={w.cRule} placeholder={w.cRuleHint} max={RULE_MAX} rows={2} value={form.rule} onChange={(rule) => change({ rule })} />
                      <TextField label={w.cSource} max={SOURCE_MAX} value={form.source} placeholder={w.cSourceHint} onChange={(source) => change({ source })} />
                      <p className={v.rulesText}>{w.cRulesNote}</p>
                    </div>
                  ) : null}
                </div>
              </fieldset>
              <div className={v.act}>
                {/* One place for the form's word and the server's: its height is kept, so the action never moves. */}
                <p className={v.problem} role={refused ? 'alert' : 'status'} data-down={refused ? '' : undefined} data-create-stop={line || refused ? 'form' : undefined}>
                  {refused ?? line ?? ''}
                </p>
                <Action onClick={press} busy={busy} disabled={busy || (connection !== null && !intent)}>
                  {label}
                </Action>
              </div>
            </>
          )}
        </Panel>
      </ActionBody>
    </Page>
  );
}
