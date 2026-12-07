'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { MANDATE_NET } from '@/city/lib/bots/mandate';
import { scoutMoneyOpen } from '@/lib/scout/flag';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { budgetIssue, type AgentBudget } from '@/lib/mandate/budget';
import type { PaperPosition } from '@/lib/scout/paper';
import type { ScoutView } from '@/lib/scout/view';
import { MenuIcon } from '@/terminal/shell/menu-icons';
import { coinHref } from '@/terminal/shell/shelves';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, AmountField, Cell, Chip, CoinLogo, Figure, Info, Kick, Page, PageHead, Panel, PanelRow, Quiet, Table, TableHead, TableRow, Tile, Title, changeText, changeTone, priceText } from '@/terminal/ui';
import { AgentTabs } from './AgentTabs';
import { leadCard, type ScoutBudgetCard } from './money';
import { useScoutMoney, type ScoutMoneyNote } from './money-store';
import { readView, setBudget, startBudget, useScout, useScoutView } from './store';
import { DEFAULT_BUDGET, codeWord, decisionRows, exitWords, minutesSince, personPaper, reasonWord, solField, solSigned, solTyped, stateWord, whyWord } from './view';
import { SCOUT, type ScoutWords } from './words';
import sc from './scout.module.css';

const COLUMNS = 'minmax(150px, 1.1fr) minmax(170px, 1.4fr) minmax(130px, 1fr) minmax(120px, 0.9fr) 44px';

/**
 * The Scout with money: one signature of her budget — her day, her trade, her term — and it buys the coins it finds and
 * sells them by itself (`lib/scout/money.server.ts`). Drawn wherever the agent's mandate is mainnet's, unless the Scout's
 * own emergency switch closes it; closed, practice on paper is the one action left.
 */
const MONEY_OPEN = scoutMoneyOpen(process.env.NEXT_PUBLIC_RYNTRA_SCOUT_MONEY) && MANDATE_NET === 'mainnet';
const DECISIONS_SHOWN = 8;

/** The term she typed, whole days; null — not a term. */
function daysTyped(text: string): number | null {
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 ? value : null;
}

const NOTE_WORD: Readonly<Record<NonNullable<ScoutMoneyNote>, keyof ScoutWords>> = {
  started: 'noteStarted',
  partial: 'notePartial',
  declined: 'noteDeclined',
  failed: 'noteFailed',
  already: 'noteAlready',
  budget: 'noteBudget',
  stopped: 'noteStopped',
  rest: 'noteRest',
  nothing: 'noteNothing',
};

/** How the Scout works: what it reads, what the model does and what code does, how it leaves, how money joins later. */
function HowInfo() {
  const w = useWords(SCOUT);
  return (
    <Info label={w.how}>
      <span className={sc.facts}>
        <span>{w.howRead}</span>
        <span>{w.howModel}</span>
        <span>{w.howMoney}</span>
        <span>{exitWords(w)}</span>
        <span>{w.howPaper}</span>
      </span>
    </Info>
  );
}

/**
 * The Scout — the agent that finds new coins by itself. It reads every new coin, leaves the traps out by their numbers
 * and the chain, has a model write a short thesis, and lets code size the trade inside the person's budget. The person
 * writes a day, a trade and a term and signs her budget once: the Scout buys what it finds and leaves by itself, every
 * sale back to her wallet. Practice on paper is the quiet second step. The details of each trade stand behind its «i».
 */
export function ScoutScreen() {
  const w = useWords(SCOUT);
  const lang = useLang();
  useScoutView();
  useEffect(() => startBudget(), []);
  const state = useScout((st) => st.view);
  const budget = useScout((st) => st.budget);
  const started = useScout((st) => st.started);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [perDay, setPerDay] = useState('');
  const [perTrade, setPerTrade] = useState('');
  const [days, setDays] = useState('');
  const [editing, setEditing] = useState(false);
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const moneyStatus = useScoutMoney((st) => st.status);
  const cards = useScoutMoney((st) => st.cards);
  const moneyTaken = useScoutMoney((st) => st.open);
  const note = useScoutMoney((st) => st.note);
  const busy = useScoutMoney((st) => st.busy);
  useEffect(() => {
    if (MONEY_OPEN) void useScoutMoney.getState().follow(owner);
  }, [owner]);
  const lead = MONEY_OPEN ? leadCard(cards) : null;
  // The fields show her own kept numbers until she types — never ours: with none kept they stay empty.
  useEffect(() => {
    if (budget === DEFAULT_BUDGET) return;
    setPerDay(solField(budget.perDayLamports, lang));
    setPerTrade(solField(budget.perTradeLamports, lang));
  }, [budget, lang]);
  const typed = useMemo(() => {
    const day = solTyped(perDay);
    const trade = solTyped(perTrade);
    return day && trade ? { perDayLamports: day, perTradeLamports: trade } : null;
  }, [perDay, perTrade]);
  const dayTyped = solTyped(perDay);
  const term = daysTyped(days);
  const money: AgentBudget | null = typed && term ? { perDay: typed.perDayLamports, perTrade: typed.perTradeLamports, days: term } : null;
  const moneyIssue = money ? budgetIssue(money) : null;
  const view = state.view;
  const paper = useMemo(() => personPaper(view, typed ?? budget, now), [view, typed, budget, now]);
  const open = paper.positions.filter((row) => row.position.closedAt === null).length;
  /* With her budget at work the list is what her money bought — the desk's entries the book says landed — and the count
     above is taken from the same rows, so the screen never says two things. */
  const rows = lead ? paper.positions.filter((row) => lead.buys.includes(`b:${row.position.mint}:${row.position.openedAt}`)) : paper.positions;
  const locked = started && !editing;

  const practise = () => {
    if (!typed) return;
    setBudget(typed, true);
    setEditing(false);
  };
  /* The one amber action on screen: her budget under one signature; with her budget at work, none (her stop is quiet);
     after a stop that left something, «Take it home». Closed by the emergency switch, practice on paper is the action. */
  const primary: Readonly<{ kind: string; label: string; busy: boolean; disabled: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void }> | null = lead
    ? lead.status === 'working' && !lead.pending
      ? null
      : { kind: 'home', label: w.takeHome, busy: busy === lead.policy, disabled: !connection || busy !== null, onClick: () => connection && void useScoutMoney.getState().stop(connection, lead) }
    : MONEY_OPEN && moneyTaken
      ? {
          kind: 'start',
          label: !connection ? w.connect : moneyStatus === 'proof' || moneyStatus === 'proving' ? w.proveWallet : w.start,
          busy: busy === 'start',
          /* Her day comes first: until she writes it there is nothing to sign. */
          disabled: busy !== null || moneyStatus === 'proving' || (connection !== null && moneyStatus !== 'proof' && !dayTyped),
          onClick: (event) => {
            if (!connection) return connectWallet();
            if (moneyStatus === 'proof') return void useScoutMoney.getState().prove(connection);
            /* A number not written yet, or a budget the chain cannot hold: the cursor goes to the first empty number —
               nothing is signed. */
            if (!money || moneyIssue) {
              const inputs = [...(event.currentTarget.closest('section')?.querySelectorAll<HTMLInputElement>('input') ?? [])];
              return (inputs.find((input) => !input.value.trim()) ?? inputs[0])?.focus();
            }
            void useScoutMoney.getState().start(connection, money);
          },
        }
      : locked
        ? null
        : { kind: 'practice', label: w.practice, busy: false, disabled: !typed, onClick: practise };

  return (
    <Page kind="studio" className={sc.screen} data-scout="">
      <PageHead title={w.agents} tabs={<AgentTabs value="scout" />} />

      <ActionBody
        sideLabel={w.today}
        side={
          <>
            <PanelRow>
              <Side view={view} failed={state.status === 'failed'} now={now} />
            </PanelRow>
            <Bought rows={rows} ready={state.status !== 'reading'} />
          </>
        }
      >
        <Panel tone="hi" pad="l" gap={16} label={w.scout}>
          <div className={sc.head}>
            <span className={sc.badge}>
              <MenuIcon name="scout" />
            </span>
            <div className={sc.headWords}>
              <Title as="h2" className={sc.title}>
                {w.scout}
              </Title>
              <span className={sc.job}>{w.job}</span>
            </div>
            <HowInfo />
          </div>

          {/* The one figure: the result on the person's budget once the Scout has traded; before that, the budget a day she
              wrote — or, with none written, what to do — never a bare «— SOL» (QA 20.11, as вада 91 of the wallet). */}
          <div className={sc.result} data-scout-result="">
            {lead ? (
              <MoneyResult card={lead} rows={rows} />
            ) : paper.positions.length ? (
              <>
                <Kick>{w.resultKick}</Kick>
                <Figure value={solSigned(paper.resultLamports, lang)} unit="SOL" size="xl" tone={paper.resultLamports > 0n ? 'up' : paper.resultLamports < 0n ? 'down' : undefined} />
                <span className={sc.resultLine}>{w.resultLine(digits(String(paper.positions.length), lang), digits(String(open), lang))}</span>
              </>
            ) : (
              <>
                <Kick>{w.budgetKick}</Kick>
                {dayTyped ? <Figure value={solField(dayTyped, lang)} unit="SOL" size="xl" /> : <Figure value={w.writeBudget} size="l" />}
                <span className={sc.resultLine}>{w.noResult}</span>
              </>
            )}
          </div>

          {lead ? null : (
            <div className={sc.fields}>
              <AmountField label={w.perDay} size="s" unit="SOL" value={perDay} onChange={setPerDay} readOnly={locked && !MONEY_OPEN} />
              <AmountField label={w.perTrade} size="s" unit="SOL" placeholder="—" value={perTrade} onChange={setPerTrade} readOnly={locked && !MONEY_OPEN} />
              {MONEY_OPEN ? <AmountField label={w.perDays} size="s" placeholder="—" value={days} onChange={setDays} whole /> : null}
            </div>
          )}

          {primary ? (
            <Action busy={primary.busy} disabled={primary.disabled} onClick={primary.onClick} {...{ [`data-scout-${primary.kind}`]: '' }}>
              {primary.label}
            </Action>
          ) : null}
          {lead ? (
            <MoneyActions card={lead} />
          ) : started || (MONEY_OPEN && moneyTaken) ? (
            <div className={sc.actions}>
              {started ? (
                <>
                  <Chip tone={MONEY_OPEN && moneyTaken ? 'plain' : 'ok'} dot>
                    {w.working}
                  </Chip>
                  <span className={sc.grow} />
                  {MONEY_OPEN && moneyTaken ? null : (
                    <Quiet onClick={() => setEditing(true)} data-scout-change="">
                      {w.change}
                    </Quiet>
                  )}
                  <Quiet onClick={() => setBudget(budget, false)} data-scout-stop="">
                    {w.stopIt}
                  </Quiet>
                </>
              ) : MONEY_OPEN && moneyTaken ? (
                <Quiet full disabled={!typed} onClick={practise} data-scout-practice="">
                  {w.practice}
                </Quiet>
              ) : null}
            </div>
          ) : null}
          {note ? (
            <span className={sc.resultLine} role="status" data-scout-note={note}>
              {w[NOTE_WORD[note]] as string}
            </span>
          ) : null}
          {lead || (MONEY_OPEN && moneyTaken) ? <span className={sc.paperLine}>{w.safeLine}</span> : null}
        </Panel>
      </ActionBody>
    </Page>
  );
}

/** Her budget at work: her day, and how many coins it bought and holds now — counted from the rows the list below shows. */
function MoneyResult({ card, rows }: { card: ScoutBudgetCard; rows: ReturnType<typeof personPaper>['positions'] }) {
  const w = useWords(SCOUT);
  const lang = useLang();
  const holding = rows.filter((row) => card.holding.includes(row.position.mint)).length;
  return (
    <>
      <Kick>{w.budgetKick}</Kick>
      <Figure value={solField(BigInt(card.perDay), lang)} unit="SOL" size="xl" />
      <span className={sc.resultLine}>{w.moneyLine(digits(String(rows.length), lang), digits(String(holding), lang))}</span>
    </>
  );
}

/**
 * What her budget at work offers: its state, «Pause» or «Resume», and «Stop» — one signature, everything home. A start that
 * landed in part, or something left after her stop, has «Take it home» as the screen's one action instead.
 */
function MoneyActions({ card }: { card: ScoutBudgetCard }) {
  const w = useWords(SCOUT);
  const connection = useWallet((st) => st.connection);
  const busy = useScoutMoney((st) => st.busy);
  if (card.status !== 'working' || card.pending) return null;
  return (
    <div className={sc.actions}>
      <Chip tone={card.frozen ? 'warn' : 'ok'} dot>
        {card.frozen ? w.paused : w.workingMoney}
      </Chip>
      <span className={sc.grow} />
      <Quiet disabled={!connection || busy !== null} onClick={() => connection && void useScoutMoney.getState().freeze(connection, card.policy, !card.frozen)} data-scout-pause="">
        {card.frozen ? w.resume : w.pause}
      </Quiet>
      <Quiet disabled={!connection || busy !== null} aria-busy={busy === card.policy} onClick={() => connection && void useScoutMoney.getState().stop(connection, card)} data-scout-money-stop="">
        {w.stopIt}
      </Quiet>
    </div>
  );
}

/** What the Scout bought on the person's numbers — the newest first — and why; the details behind each row's «i». */
function Bought({ rows, ready }: { rows: ReturnType<typeof personPaper>['positions']; ready: boolean }) {
  const w = useWords(SCOUT);
  const lang = useLang();
  const narrow = useNarrow();
  return (
    <Panel gap={10} label={w.bought}>
      <Kick>{w.bought}</Kick>
      {!ready ? (
        <span className={sc.bones} aria-hidden="true" />
      ) : !rows.length ? (
        <p className={sc.empty} role="status">
          {w.emptyBought}
        </p>
      ) : narrow ? (
        <div className={sc.list} aria-label={w.boughtLabel}>
          {rows.map((row) => (
            <div key={`${row.position.mint}:${row.position.openedAt}`} className={sc.listRow} data-scout-row="">
              <CoinLogo src={row.position.icon} symbol={row.position.symbol} />
              <span className={sc.listWords}>
                <Link className={sc.sym} href={coinHref(row.position.mint, 'live')}>
                  {row.position.symbol}
                </Link>
                <span className={sc.dim}>{whyWord(w, row.position)}</span>
              </span>
              <span className={sc.listFigures}>
                <span data-tone={changeTone(row.resultPct)}>{changeText(row.resultPct, lang)}</span>
                <span className={sc.dim}>{stateWord(w, row.position)}</span>
              </span>
              <Details w={w} position={row.position} spent={row.spentLamports} />
            </div>
          ))}
        </div>
      ) : (
        <Table columns={COLUMNS} minWidth={640} label={w.boughtLabel}>
          <TableHead>
            <Cell head>{w.coin}</Cell>
            <Cell head>{w.why}</Cell>
            <Cell head end>
              {w.result}
            </Cell>
            <Cell head>{w.state}</Cell>
            <Cell head />
          </TableHead>
          {rows.map((row) => (
            <TableRow key={`${row.position.mint}:${row.position.openedAt}`}>
              <span role="cell" className={sc.coinCell}>
                <CoinLogo src={row.position.icon} symbol={row.position.symbol} />
                <Link className={sc.sym} href={coinHref(row.position.mint, 'live')}>
                  {row.position.symbol}
                </Link>
              </span>
              <Cell>{whyWord(w, row.position)}</Cell>
              <Cell end tone={changeTone(row.resultPct)}>
                <span className={sc.stack}>
                  <span>{changeText(row.resultPct, lang)}</span>
                  <span className={sc.dim}>{`${solSigned(row.resultLamports, lang)} SOL`}</span>
                </span>
              </Cell>
              <Cell tone="dim">{stateWord(w, row.position)}</Cell>
              <span role="cell" className={sc.infoCell}>
                <Details w={w} position={row.position} spent={row.spentLamports} />
              </span>
            </TableRow>
          ))}
        </Table>
      )}
    </Panel>
  );
}

/** A trade's «i»: every reason, what would prove it wrong, what it cost and each sale. */
function Details({ w, position, spent }: { w: ScoutWords; position: PaperPosition; spent: bigint }) {
  const lang = useLang();
  const reasons = position.why.map((code) => codeWord(w, 'f', code)).filter((word): word is string => Boolean(word));
  const wrong = position.invalidation ? codeWord(w, 'i', position.invalidation) : null;
  return (
    <Info label={w.details(position.symbol)}>
      <span className={sc.facts}>
        {reasons.length ? <span>{reasons.join(' · ')}</span> : null}
        {wrong ? <span>{w.wrongIf(wrong)}</span> : null}
        <span>{w.spent(solField(spent, lang), priceText(position.entryPrice, lang))}</span>
        {position.sales.map((sale) => (
          <span key={`${sale.at}:${sale.reason}`}>{w.sold(codeWord(w, 'x', sale.reason) ?? sale.reason, priceText(sale.price, lang))}</span>
        ))}
      </span>
    </Info>
  );
}

/** The side: what the Scout read and left out today, and its latest decisions in one line each. */
function Side({ view, failed, now }: { view: ScoutView | null; failed: boolean; now: number }) {
  const w = useWords(SCOUT);
  const lang = useLang();
  const pass = view?.pass ?? null;
  const decisions = decisionRows(w, view?.decisions ?? [], DECISIONS_SHOWN);
  return (
    <>
      <Panel gap={12} label={w.today}>
        <Kick>{w.today}</Kick>
        {failed && !view ? (
          <span className={sc.failed} role="alert">
            {w.failed}
            <Quiet size="s" onClick={() => void readView()}>
              {w.again}
            </Quiet>
          </span>
        ) : null}
        <div className={sc.tiles}>
          <Tile label={w.seen} value={pass ? digits(String(pass.seen), lang) : '—'} />
          <Tile label={w.passed} value={pass ? digits(String(pass.screened), lang) : '—'} />
        </div>
        {view?.refusals.length ? (
          <div className={sc.cut}>
            <span className={sc.dim}>{w.cutMost}</span>
            {view.refusals.slice(0, 3).map(([code, count]) => {
              const word = reasonWord(w, code);
              return word ? (
                <span key={code} className={sc.cutRow}>
                  <span>{word}</span>
                  <span className={sc.count}>{digits(String(count), lang)}</span>
                </span>
              ) : null;
            })}
          </div>
        ) : null}
        <span className={sc.dim}>{pass ? w.lastPass(digits(String(minutesSince(pass.at, now)), lang)) : w.notYet}</span>
      </Panel>
      <Panel gap={10} label={w.decisions}>
        <Kick>{w.decisions}</Kick>
        {decisions.length ? (
          <div className={sc.decisions}>
            {decisions.map(({ entry, line }) => (
              <Link key={`${entry.mint}:${entry.at}:${entry.outcome}`} className={sc.decision} href={coinHref(entry.mint, 'live')} data-outcome={entry.outcome}>
                <span className={sc.sym}>{entry.symbol}</span>
                <span className={sc.dim}>{line}</span>
              </Link>
            ))}
          </div>
        ) : (
          <span className={sc.dim}>{w.noDecisions}</span>
        )}
      </Panel>
    </>
  );
}
