'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { checkList, contactsFrom, isAddress, listCoin, namesToFind, stopping, toRead, totals, unitsText, type CheckedRow, type Issue, type NameRead } from '@/lib/privacy/payouts/check';
import { feeToRead, payableFee, payoutFee, type FeeRule, type PayoutFeeSetting } from '@/lib/privacy/payouts/fee';
import { parseList, PAY_COINS, type PayCoin } from '@/lib/privacy/payouts/list';
import { dueNow, repeatNow, standing } from '@/lib/privacy/payouts/repeat';
import { planPayout } from '@/lib/privacy/payouts/plan';
import { usePayouts } from '@/lib/privacy/payouts/usePayouts';
import { contactsOf, paidCount, paidTo, reportCsv, templateOf, unpaidOf, type LedgerLine, type PayoutRecord } from '@/lib/privacy/ledger/ledger';
import { PRIVATE_TEST } from '@/lib/privacy/network';
import { useMoneyStore } from '@/city/lib/money/store';
import { resolveSkrName } from '@/lib/solana/skr.client';
import { useRemembered } from '@/terminal/portfolio/private/useRemembered';
import { sendCoins } from '../private/send-view';
import { useContacts } from '../contacts/useContacts';
import { contactsOpen } from '../contacts/open';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { SeenLine } from '@/terminal/portfolio/private/PrivateBalance';
import { PRIVATE } from '@/terminal/portfolio/private/words';
import ps from '@/terminal/portfolio/private/private.module.css';
import { MenuIcon } from '@/terminal/shell/menu-icons';
import { Action, Chip, Figure, Icon, Info, Kick, Panel, Quiet, QuietLink, SayLine, Segment } from '@/terminal/ui';
import { LIST_FILE_ACCEPT, LIST_FILE_MAX_BYTES, feeText, issueTone, payCoins, payoutAmountSeen, reportName, reportWords, shownIssue, whoText, type PayoutAmountSeen } from './payouts-view';
import { MONEY_WORDS } from '../words';
import { ReportAccess } from '../report/Report';
import { PAYOUTS } from './words';
import p from './payouts.module.css';

type Words = (typeof PAYOUTS)['en'];

const SOL = PAY_COINS[0];
/** Recipients are read once the list has stood still this long. */
const READ_AFTER_MS = 450;
/** A `.skr` name asked again right before the money moves waits this long, as «Send» waits. */
const NAME_CHECK_MS = 8_000;

/** What the engine says of each name, asked together; an answer not given is «not checked». */
async function findNames(list: readonly string[]): Promise<Map<string, NameRead>> {
  const out = new Map<string, NameRead>();
  await Promise.all(
    list.map(async (name) => {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), NAME_CHECK_MS);
      try {
        const read = await resolveSkrName(name, { signal: stop.signal });
        out.set(name, read.state === 'FOUND' ? { state: 'FOUND', address: read.address } : { state: read.state });
      } catch {
        out.set(name, { state: 'UNAVAILABLE' });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return out;
}

/** A coin's decimals by its symbol among the payout's coins; SOL's when it is not one of them. */
const decimalsOf = (coins: readonly PayCoin[], symbol: string): number => (coins.find((c) => c.symbol === symbol) ?? SOL).decimals;

function save(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const ISSUE_KEY: Readonly<Record<Issue, keyof Words>> = {
  who: 'who',
  address: 'address',
  solName: 'solName',
  finding: 'finding',
  noName: 'noName',
  unchecked: 'unchecked',
  amount: 'amount',
  coin: 'coin',
  mixed: 'mixed',
  self: 'self',
  small: 'small',
  lookalike: 'lookalike',
  nameMismatch: 'nameMismatch',
  onlyPrivate: 'onlyPrivate',
  duplicate: 'duplicate',
  new: 'new',
  noPrivate: 'noPrivate',
};

/** The tab's sign, its name and one line, in the middle of the panel — every state without a list starts so. */
function Blank({ w, line }: { w: Words; line?: string }) {
  return (
    <div className={p.blank}>
      <span className={p.blankSign} aria-hidden="true">
        <MenuIcon name="payouts" />
      </span>
      <h2 className={p.blankTitle}>{w.blankTitle}</h2>
      <p className={p.line}>{line ?? w.blankLine}</p>
    </div>
  );
}

/**
 * «Money → Payouts»: a list of people paid from the private balance. On screen: the list, the sum and how
 * many people, «Others see», one line of the fee and the signatures, one amber «Pay out». After it: «Paid N of N» and
 * the quiet «Report», «Repeat». What for, the links, how it works — behind «i». Only with the private balance open.
 */
export function Payouts({ onConnect, feeSetting }: { onConnect: () => void; feeSetting?: PayoutFeeSetting }) {
  const w = useWords(PAYOUTS);
  const wp = useWords(PRIVATE);
  const wm = useWords(MONEY_WORDS);
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const phase = usePrivate((st) => st.phase);
  const busy = usePrivate((st) => st.busy);
  const held = usePrivate((st) => st.held);
  const st = usePayouts();

  useEffect(() => {
    usePrivate.getState().follow(connection?.wallet ?? null, owner);
    usePayouts.getState().follow(connection?.wallet ?? null, owner);
  }, [connection?.wallet, owner]);

  if (!owner) {
    return (
      <>
        <Blank w={w} />
        <Action onClick={onConnect}>{wm.connect}</Action>
      </>
    );
  }
  const signsV1 = connection ? walletSignsV1(connection.wallet) : false;
  // A payout under way keeps its panel whatever the private balance is doing (a link reads it again mid-way).
  if (st.run) return <List w={w} owner={owner} signsV1={signsV1} held={held} feeSetting={feeSetting} />;
  if (phase === 'loading' || phase === 'none') return <Bones />;
  if (phase === 'failed') {
    return (
      <>
        <Blank w={w} line={w.notRead} />
        <Quiet full onClick={() => void usePrivate.getState().refresh()}>
          {w.again}
        </Quiet>
      </>
    );
  }
  if (phase === 'elsewhere') {
    return (
      <>
        <Blank w={w} line={w.elsewhere} />
        <QuietLink href="/portfolio">{w.toPortfolio}</QuietLink>
      </>
    );
  }
  if (phase === 'off') {
    return (
      <>
        <Blank w={w} line={w.privateOff} />
        <SeenLine action="enable" w={wp} />
        <Action busy={busy === 'on'} disabled={busy !== null} onClick={() => void usePrivate.getState().turnOn()}>
          {busy === 'on' ? w.turningOn : w.turnOn}
        </Action>
      </>
    );
  }
  // Turned on before, not opened in this tab yet: the wallet opens it with one signature, as in Portfolio.
  if (phase === 'locked') {
    return (
      <>
        <Blank w={w} line={wp.lockedLine} />
        <Action busy={busy === 'open'} disabled={busy !== null} onClick={() => void usePrivate.getState().unlock()}>
          {busy === 'open' ? wp.working : wp.openDo}
        </Action>
      </>
    );
  }
  if (phase === 'cannot') {
    return (
      <>
        <Blank w={w} line={wp.cannotLine} />
        <QuietLink href="/private/check">{wp.checkWallet}</QuietLink>
      </>
    );
  }
  if (phase !== 'ready') return null;
  if (st.result) return <Result w={w} />;
  return <List w={w} owner={owner} signsV1={signsV1} held={held} feeSetting={feeSetting} />;
}

function Bones() {
  return (
    <div className={p.bones} aria-busy="true">
      <span />
      <span />
      <span />
    </div>
  );
}

function List({ w, owner, signsV1, held, feeSetting }: { w: Words; owner: string; signsV1: boolean; held: unknown; feeSetting?: PayoutFeeSetting }) {
  const lang = useLang();
  const wp = useWords(PRIVATE);
  const st = usePayouts();
  const [adding, setAdding] = useState(false);
  const [checkingNames, setCheckingNames] = useState(false);
  const [draft, setDraft] = useState('');
  const file = useRef<HTMLInputElement>(null);

  // The coins the private balance pays in, read as «Send» reads them, SOL always among them.
  const assets = useMoneyStore((m) => m.wallet?.assets ?? null);
  const remembered = useRemembered(owner);
  const coins = useMemo(() => payCoins(sendCoins((held as Parameters<typeof sendCoins>[0] | null) ?? [], assets ?? [], remembered)), [held, assets, remembered]);
  const symbols = useMemo(() => coins.map((c) => c.symbol), [coins]);
  // The address book names people first; the names of earlier payouts after it.
  const { book } = useContacts(contactsOpen() ? owner : null);
  const bookList = useMemo(() => (book.state === 'ready' ? book.contacts : []), [book]);
  const rows = useMemo(() => parseList(st.text, symbols), [st.text, symbols]);
  const contacts = useMemo(() => contactsFrom(bookList, contactsOf(st.ledger)), [bookList, st.ledger]);
  const paid = useMemo(() => new Set([...paidTo(st.ledger), ...bookList.map((c) => c.to).filter((to) => isAddress(to))]), [st.ledger, bookList]);
  const template = useMemo(() => templateOf(st.ledger), [st.ledger]);
  const checked = useMemo(
    () =>
      checkList({
        rows,
        owner,
        contacts,
        paid,
        registered: st.registered,
        way: st.way,
        coins,
        names: st.names,
        accepted: st.accepted,
      }),
    [rows, owner, contacts, paid, st.registered, st.way, coins, st.names, st.accepted],
  );
  const coin = useMemo(() => listCoin(rows, coins) ?? SOL, [rows, coins]);
  // `.skr` names on the list are asked of the engine once the list stands still — each once, until the list changes.
  const toFind = useMemo(() => namesToFind(rows, contacts).filter((n) => !st.names.has(n)).join(','), [rows, contacts, st.names]);
  useEffect(() => {
    if (!toFind) return;
    let live = true;
    const timer = setTimeout(() => {
      void findNames(toFind.split(',')).then((found) => {
        if (live) usePayouts.getState().setNames(new Map([...usePayouts.getState().names, ...found]));
      });
    }, READ_AFTER_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [toFind]);
  const stops = useMemo(() => stopping(checked), [checked]);
  // Ryntra's fee as the server's settings set it (`RYNTRA_PRIVATE_PAYOUT_FEE_BPS`); none without them, and none while
  // the ring has not said Ryntra's address has a private balance (a transfer to it would be refused).
  const setFee = useMemo(() => payoutFee(feeSetting), [feeSetting]);
  const fee = useMemo(() => payableFee(setFee, st.registered), [setFee, st.registered]);
  const paying = useMemo(() => checked.filter((r) => !stops.includes(r)), [checked, stops]);
  const plan = useMemo(
    () =>
      st.parts && st.can
        ? planPayout({
            rows: paying,
            coin: coin.symbol,
            parts: st.partsMint === coin.mint ? st.parts : [],
            mergeOn: st.mergeOn,
            perTransfer: st.can.perTransfer,
            canMerge: st.can.canMerge && (st.mergeOn || st.can.canTurnMergeOn),
            canPack: true,
            fee,
          })
        : null,
    [paying, coin, st.parts, st.partsMint, st.can, st.mergeOn, fee],
  );

  // Recipients are read once the list stands still; the balance's parts again whenever the balance moved.
  const unread = useMemo(() => [...toRead(checked, st.registered), ...feeToRead(setFee, st.registered)].join(','), [checked, st.registered, setFee]);
  useEffect(() => {
    const timer = setTimeout(() => void usePayouts.getState().prepare(unread ? unread.split(',') : [], false, coin.mint), READ_AFTER_MS);
    return () => clearTimeout(timer);
  }, [unread, coin.mint]);
  useEffect(() => {
    void usePayouts.getState().prepare([], true, coin.mint);
  }, [held, coin.mint]);

  const total = plan?.total ?? totals(checked).get(coin.symbol) ?? 0n;
  const people = paying.length;
  const noPrivate = checked.filter((r) => r.issues.includes('noPrivate')).length;
  const known = paying.every((r) => r.route !== null);
  const run = st.run;
  // Ryntra's fee address not read yet (or its read failed): «Pay out» waits, so the line and the payout never differ.
  const feeUnread = feeToRead(setFee, st.registered).length > 0;
  const ready = !run && !checkingNames && rows.length > 0 && stops.length === 0 && known && plan !== null && plan.signatures > 0 && plan.short === 0n && !plan.stuck && !st.reading && !feeUnread && signsV1 && st.partsMint === coin.mint;
  const fig = (units: bigint) => digits(unitsText(units, coin.decimals), lang);
  const solFig = (units: bigint) => digits(unitsText(units, SOL.decimals), lang);
  const due = dueNow(st.repeats, st.ledger, Date.now());

  /** «Pay out»: every `.skr` name the list pays is asked again first; a name that moved stops here and shows anew. */
  const payOut = async () => {
    if (!plan || !ready) return;
    const asked = namesToFind(rows, contacts);
    if (asked.length) {
      setCheckingNames(true);
      const again = await findNames(asked).finally(() => setCheckingNames(false));
      const moved = asked.some((n) => {
        const was = st.names.get(n);
        const now = again.get(n);
        return !was || !now || was.state !== 'FOUND' || now.state !== 'FOUND' || was.address !== now.address;
      });
      if (moved) {
        usePayouts.getState().setNames(new Map([...usePayouts.getState().names, ...again]));
        return;
      }
    }
    void usePayouts.getState().pay({ rows: paying, plan, coin, fee });
  };

  const addDraft = () => {
    if (!draft.trim()) return;
    usePayouts.getState().add(draft);
    setDraft('');
    setAdding(false);
  };

  const box = (
    <div className={p.box}>
      <textarea
        className={p.input}
        aria-label={w.listLabel}
        placeholder={w.listHint}
        value={draft}
        rows={rows.length ? 3 : 5}
        spellCheck={false}
        autoComplete="off"
        translate="no"
        onChange={(event) => setDraft(event.target.value)}
      />
      <input
        ref={file}
        className={p.file}
        type="file"
        accept={LIST_FILE_ACCEPT}
        aria-label={w.fileLabel}
        onChange={async (event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          if (picked && picked.size <= LIST_FILE_MAX_BYTES) usePayouts.getState().add(await picked.text());
        }}
      />
    </div>
  );

  if (!rows.length) {
    return (
      <>
        <Blank w={w} />
        {due ? (
          <SayLine tall onSay={() => usePayouts.getState().payMonth(due.repeat, due.window)}>
            {w.monthlyDue(due.repeat.people)}
          </SayLine>
        ) : template ? (
          <SayLine tall onSay={() => usePayouts.getState().setText(template)}>
            {w.sayLast}
          </SayLine>
        ) : null}
        {box}
        <div className={p.row}>
          <Quiet size="s" onClick={() => file.current?.click()}>
            {w.file}
          </Quiet>
        </div>
        <Action size="m" disabled={!draft.trim()} onClick={addDraft}>
          {w.addLines}
        </Action>
      </>
    );
  }

  return (
    <>
      <div className={p.head}>
        <Kick>{w.listLabel}</Kick>
        <span className={p.grow} />
        {PRIVATE_TEST ? <Chip>{w.net}</Chip> : null}
        <Info label={w.howTitle}>
          <span className={p.how}>
            <span>{w.how1}</span>
            <span>{w.how2}</span>
            <span>{w.how3}</span>
            <span>{w.how4}</span>
            <span>{w.how5}</span>
            {plan && plan.walletSol > 0n ? <span>{w.linkFees(solFig(plan.walletSol))}</span> : null}
            {st.due ? <span>{w.monthlyLine}</span> : null}
            <span>{w.netFee}</span>
            {PRIVATE_TEST ? <span>{w.how6}</span> : null}
          </span>
        </Info>
      </div>

      <ul className={p.list} aria-label={w.listLabel}>
        {checked.map((row) => (
          <Line key={row.id} row={row} w={w} lang={lang} locked={run !== null} decimals={decimalsOf(coins, row.coin)} />
        ))}
      </ul>

      {!run ? (
        adding ? (
          <>
            {box}
            <div className={p.row}>
              <Quiet size="s" disabled={!draft.trim()} onClick={addDraft}>
                {w.addLines}
              </Quiet>
              <Quiet size="s" onClick={() => file.current?.click()}>
                {w.file}
              </Quiet>
            </div>
          </>
        ) : (
          <div className={p.row}>
            <Quiet size="s" onClick={() => setAdding(true)}>
              {w.add}
            </Quiet>
          </div>
        )
      ) : null}

      <span className={p.grow} />

      <div className={p.sum}>
        <Kick>{w.toPay}</Kick>
        <div className={p.sumLine}>
          <Figure value={fig(total)} unit={coin.symbol} size="m" />
          <span className={p.people}>· {w.people(people)}</span>
        </div>
      </div>

      {noPrivate > 0 && !run ? (
        <div className={p.way}>
          <p className={p.line}>{w.noPrivateLine(noPrivate)}</p>
          <Segment
            label={w.way}
            value={st.way}
            onChange={(way) => usePayouts.getState().setWay(way)}
            items={[
              { id: 'link', label: w.wayLink },
              { id: 'open', label: w.wayOpen },
            ]}
          />
          <p className={p.line} data-tone={st.way === 'open' ? 'warn' : undefined}>
            {st.way === 'open' ? w.wayOpenLine : w.wayLinkLine}
          </p>
        </div>
      ) : null}

      <PayoutSeen w={w} wp={wp} amount={payoutAmountSeen(paying.map((r) => r.route))} />

      <Status w={w} plan={plan} fee={fee} feeUnread={feeUnread} stops={stops.length} fig={(u) => `${fig(u)} ${coin.symbol}`} signsV1={signsV1} onAgain={() => void usePayouts.getState().prepare(unread ? unread.split(',') : [], true, coin.mint)} />

      <Action busy={run !== null || checkingNames} disabled={!ready} onClick={() => void payOut()}>
        {run ? w[run.stage] : w.pay}
      </Action>
    </>
  );
}

/**
 * «Others see» for a payout, in the private balance's own look: who pays — seen; who receives — seen; how much — by the
 * way its people are paid (`payoutAmountSeen`): hidden between private balances, seen once a link is taken to
 * a wallet, seen for whoever is paid straight to a wallet. The line above it (the way chosen) and this one say the same.
 * The ring's default transfer writes each recipient's address as its output's open owner tag (checked on the SDK's own
 * build, `scripts/privacy/payouts-offline.mjs`, P2), so «to whom» is never said to be hidden here.
 */
function PayoutSeen({ w, wp, amount }: { w: Words; wp: (typeof PRIVATE)['en']; amount: PayoutAmountSeen }) {
  const how: Readonly<Record<PayoutAmountSeen, string>> = { hidden: wp.seenNo, ifWallet: w.seenIfWallet, partSeen: w.seenPart, seen: wp.seenYes };
  const parts: readonly (readonly [string, string, boolean])[] = [
    [wp.seenWho, wp.seenYes, true],
    [w.seenTo, wp.seenYes, true],
    [wp.seenAmount, how[amount], amount !== 'hidden'],
  ];
  return (
    <p className={ps.seen} aria-label={wp.seen} data-payout-seen={amount}>
      <span>{wp.seen}:</span>
      {parts.map(([name, said, seen]) => (
        <span key={name} className={ps.seenPart}>
          {name} — <b className={seen ? ps.seenYes : ps.seenNo}>{said}</b>
        </span>
      ))}
    </p>
  );
}

/** The one line before the signature: what stops the payout, else the fee and the signatures. Its height is kept. */
function Status({ w, plan, fee, feeUnread, stops, fig, signsV1, onAgain }: { w: Words; plan: ReturnType<typeof planPayout> | null; fee: FeeRule; feeUnread: boolean; stops: number; fig: (u: bigint) => string; signsV1: boolean; onAgain: () => void }) {
  const wp = useWords(PRIVATE);
  const lang = useLang();
  const reading = usePayouts((st) => st.reading);
  const failed = usePayouts((st) => st.readFailed);
  const run = usePayouts((st) => st.run);
  let said: ReactNode;
  if (run) said = <span>{w.progress(Math.min(run.signed + 1, run.signatures), run.signatures)}</span>;
  else if (!signsV1) {
    said = (
      <>
        <span className={p.warn}>{w.noV1}</span>
        <QuietLink href="/private/check" size="s">
          {wp.checkWallet}
        </QuietLink>
      </>
    );
  } else if (stops > 0) said = <span className={p.stop}>{w.fix(stops)}</span>;
  else if (failed) {
    said = (
      <>
        <span className={p.stop}>{w.readFailed}</span>
        <Quiet size="s" onClick={onAgain}>
          {w.again}
        </Quiet>
      </>
    );
  } else if (!plan || reading || feeUnread) said = <span>{w.reading}</span>;
  else if (plan.stuck) said = <span className={p.stop}>{w.stuck}</span>;
  else if (plan.short > 0n) {
    said = (
      <>
        <span className={p.stop}>{w.short(fig(plan.short))}</span>
        <QuietLink href="/portfolio" size="s">
          {w.hideMore}
        </QuietLink>
      </>
    );
  } else if (plan.approvals < plan.signatures) {
    said = <span>{`${feeText(w, fee, plan.fee, plan.signatures, fig, lang)} · ${w.approvals(plan.approvals)}`}</span>;
  } else said = <span>{feeText(w, fee, plan.fee, plan.signatures, fig, lang)}</span>;
  return (
    <div className={p.status} role="status">
      {said}
    </div>
  );
}

function Line({ row, w, lang, locked, decimals }: { row: CheckedRow; w: Words; lang: 'en' | 'uk'; locked: boolean; decimals: number }) {
  const issue = shownIssue(row);
  const tone = issue ? issueTone(issue) : null;
  const who = whoText(row);
  return (
    <li className={p.item} data-tone={tone ?? undefined}>
      <span className={p.who}>
        <span className={p.name} translate="no">
          {who}
        </span>
        {row.note ? <span className={p.note}>{row.note}</span> : null}
      </span>
      <span className={p.amount}>{row.units !== null ? `${digits(unitsText(row.units, decimals), lang)} ${row.coin}` : '—'}</span>
      <span className={p.flag}>
        {issue === 'lookalike' && row.address ? (
          // A look-alike waits for the person's word, as «Send» waits: the whole address, then «It is the one».
          <Quiet size="s" disabled={locked} aria-label={`${w.lookalike}: ${row.address}`} onClick={() => usePayouts.getState().accept(row.address as string)}>
            {w.lookalikeOk}
          </Quiet>
        ) : issue ? (
          <Chip tone={tone === 'note' ? 'plain' : 'warn'}>{w[ISSUE_KEY[issue]] as string}</Chip>
        ) : null}
      </span>
      <button type="button" className={p.drop} aria-label={w.remove(who)} disabled={locked} onClick={() => usePayouts.getState().drop(row.line)}>
        <Icon name="close" size="s" />
      </button>
    </li>
  );
}

const STATE_KEY: Readonly<Record<LedgerLine['state'], keyof Words>> = {
  paid: 'statePaid',
  failed: 'stateFailed',
  waiting: 'stateWaiting',
};

function Result({ w }: { w: Words }) {
  const lang = useLang();
  const result = usePayouts((st) => st.result);
  const repeats = usePayouts((st) => st.repeats);
  const ledger = usePayouts((st) => st.ledger);
  const [copied, setCopied] = useState<string | null>(null);
  if (!result) return null;
  const { record, end, why, links } = result;
  const n = paidCount(record);
  // «Monthly» from this payout: once it went whole, and is not itself a month of another monthly payout.
  const monthly = repeats.find((r) => r.stopped === null && (r.from === record.id || r.id === record.repeat?.id)) ?? null;
  const monthlyAt = monthly ? repeatNow(monthly, ledger, Date.now()) : null;
  const day = (at: number) => dateText(at, { day: 'numeric', month: 'short' }, lang);
  const rest = unpaidOf({
    ...record,
    lines: record.lines.filter((l) => l.state === 'failed'),
  });
  return (
    <>
      <div className={p.done}>
        <Kick>{w.tab}</Kick>
        <h2 className={p.doneTitle}>{w.paidOf(n, record.lines.length)}</h2>
        {end !== 'done' ? <p className={end === 'unknown' ? p.warn : p.stop}>{end === 'unknown' ? w.unknown : why === 'refused' ? w.refused : w.failed}</p> : null}
        {monthlyAt?.kind === 'paid' ? (
          <p className={p.line} role="status">
            {w.monthlyOn(day(monthlyAt.next))}
          </p>
        ) : null}
      </div>
      <ul className={p.list}>
        {record.lines.map((line, i) => (
          <li key={i} className={p.item} data-tone={line.state === 'paid' ? undefined : line.state === 'failed' ? 'stop' : 'ask'}>
            <span className={p.who}>
              <span className={p.name} translate="no">
                {line.name ?? whoText({ name: null, to: line.to, address: line.to })}
              </span>
              {line.note ? <span className={p.note}>{line.note}</span> : null}
            </span>
            <span className={p.amount}>{`${digits(line.amount, lang)} ${line.coin}`}</span>
            <span className={p.flag}>
              <Chip tone={line.state === 'paid' ? 'ok' : 'warn'}>{line.how === 'link' && line.state === 'paid' ? w.howLink : (w[STATE_KEY[line.state]] as string)}</Chip>
            </span>
          </li>
        ))}
      </ul>
      {links.length ? (
        <div className={p.links}>
          <Kick>{w.linksTitle}</Kick>
          {links.map((link) => (
            <div key={link.url} className={p.linkRow}>
              <span className={p.grow} translate="no">
                {record.lines[link.line]?.name ??
                  whoText({
                    name: null,
                    to: record.lines[link.line]?.to ?? null,
                    address: null,
                  })}
              </span>
              <Quiet
                size="s"
                onClick={async () => {
                  if (await copyText(link.url)) setCopied(link.url);
                }}
              >
                {copied === link.url ? w.copied : w.copy}
              </Quiet>
            </div>
          ))}
        </div>
      ) : null}
      <span className={p.grow} />
      <div className={p.row}>
        <Quiet size="s" onClick={() => save(reportName(record.at), reportCsv([record], reportWords(w)), 'text/csv')}>
          {w.report}
        </Quiet>
        {end === 'done' && !monthly && !record.repeat ? (
          <Quiet size="s" onClick={() => void usePayouts.getState().startRepeat(record)}>
            {w.monthly}
          </Quiet>
        ) : null}
        {end === 'done' ? (
          <Quiet
            size="s"
            onClick={() =>
              usePayouts.getState().again(
                unpaidOf({
                  ...record,
                  lines: record.lines.map((l) => ({
                    ...l,
                    state: 'failed' as const,
                  })),
                }),
              )
            }
          >
            {w.repeat}
          </Quiet>
        ) : rest ? (
          // Only lines that surely did not go: a line whose answer was lost is never offered again here.
          <Quiet size="s" onClick={() => usePayouts.getState().again(rest)}>
            {w.payRest}
          </Quiet>
        ) : null}
        <span className={p.grow} />
        <Quiet size="s" onClick={() => usePayouts.getState().again()}>
          {w.newPayout}
        </Quiet>
      </div>
    </>
  );
}

/** «Past payouts» beside the tab: each payout's day and people, its report, and «use as list». */
export function PayoutHistory() {
  const w = useWords(PAYOUTS);
  const wp = useWords(PRIVATE);
  const lang = useLang();
  const ledger = usePayouts((st) => st.ledger);
  const repeats = usePayouts((st) => st.repeats);
  const run = usePayouts((st) => st.run);
  const phase = usePrivate((st) => st.phase);
  const day = (at: number) => dateText(at, { day: 'numeric', month: 'short' }, lang);
  const file = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <Panel pad="none" label={w.history} className={p.historyPanel}>
      <div className={p.historyHead}>
        <Kick className={p.historyKick}>{w.history}</Kick>
      </div>
      <div className={p.history}>
        {standing(repeats).length ? (
          <ul className={p.historyList} aria-label={w.monthly}>
            {standing(repeats).map((repeat) => {
              const at = repeatNow(repeat, ledger, Date.now());
              return (
                <li key={repeat.id} className={p.historyItem}>
                  <span className={p.grow}>{at.kind === 'due' ? w.monthlyDueRow(repeat.people) : w.monthlyRow(repeat.people, at.kind === 'paid' ? day(at.next) : '—')}</span>
                  {at.kind === 'due' ? (
                    <Quiet size="s" disabled={run !== null} onClick={() => usePayouts.getState().payMonth(repeat, at.window)}>
                      {w.monthlyPay}
                    </Quiet>
                  ) : null}
                  <Quiet size="s" disabled={run !== null} onClick={() => void usePayouts.getState().stopRepeat(repeat.id)}>
                    {w.monthlyStop}
                  </Quiet>
                </li>
              );
            })}
          </ul>
        ) : null}
        {ledger.length ? (
          <ul className={p.historyList}>
            {ledger.slice(0, 12).map((record: PayoutRecord) => (
              <li key={record.id} className={p.historyItem}>
                <span className={p.grow}>{w.historyRow(dateText(record.at, { day: 'numeric', month: 'short', year: 'numeric' }, lang), record.lines.length)}</span>
                <Quiet size="s" onClick={() => save(reportName(record.at), reportCsv([record], reportWords(w)), 'text/csv')}>
                  {w.report}
                </Quiet>
                <Quiet
                  size="s"
                  disabled={run !== null}
                  onClick={() =>
                    usePayouts.getState().again(
                      unpaidOf({
                        ...record,
                        lines: record.lines.map((l) => ({
                          ...l,
                          state: 'failed' as const,
                        })),
                      }),
                    )
                  }
                >
                  {w.asList}
                </Quiet>
              </li>
            ))}
          </ul>
        ) : (
          <p className={p.line}>{w.historyNone}</p>
        )}
        {phase === 'ready' ? (
          <div className={p.row}>
            <Quiet
              size="s"
              onClick={async () => {
                const owner = usePayouts.getState().owner;
                const text = await usePayouts.getState().keyCopyFile(wp.copyTitle);
                if (!text || !owner) return;
                save(`ryntra-private-${owner.slice(0, 6)}.txt`, text, 'text/plain');
                await usePrivate.getState().copySaved();
              }}
            >
              {w.keyCopy}
            </Quiet>
            <Quiet size="s" onClick={() => file.current?.click()}>
              {w.restore}
            </Quiet>
            <input
              ref={file}
              className={p.file}
              type="file"
              accept=".txt,text/plain"
              aria-label={w.restore}
              onChange={async (event) => {
                const picked = event.target.files?.[0];
                event.target.value = '';
                if (!picked) return;
                const added = await usePayouts.getState().restore(await picked.text());
                setSaid(added === null ? w.notRestored : w.restored(added));
              }}
            />
          </div>
        ) : null}
        {said ? (
          <p className={p.line} role="status">
            {said}
          </p>
        ) : null}
        <ReportAccess focus="out" />
      </div>
    </Panel>
  );
}
