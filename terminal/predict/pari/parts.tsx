'use client';

import { useId, type ReactNode } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Result } from '@/terminal/earn/bits';
import { Action, Chip, Info, Kick, Quiet, cx } from '@/terminal/ui';
import { MINUTE_OPTIONS, coinText, countdownOf, dollarText, graduatedOf, leftText, percentText, priceOf, solText, splitOf, type PariView, type Refusal } from './model';
import type { PariTicket } from './flow';
import type { Outcome as Settled } from './store';
import { PARI } from './words';
import p from './pari.module.css';

type W = (typeof PARI)['en'];

/** A moment in the screen's own zone, as a deciding minute reads: «16:00, 8 Dec». */
export function useMinuteText(): (seconds: number) => string {
  const lang = useLang();
  return (seconds) => dateText(seconds * 1000, MINUTE_OPTIONS, lang);
}

/** A bet's question in the person's language: from its written rule (price or graduation), or an own event's name. */
export function useQuestion(): (view: Pick<PariView, 'rule' | 'name'>) => string {
  const w = useWords(PARI);
  const lang = useLang();
  const minute = useMinuteText();
  return (view) => {
    const price = priceOf(view);
    if (price) return digits(w.priceQ(price.asset, price.above ? w.above : w.below, dollarText(price.threshold), minute(price.at)), lang);
    const grad = graduatedOf(view);
    if (grad) return digits(w.gradQ(grad.asset, minute(grad.at)), lang);
    return view.name;
  };
}

/** A bet's state in one quiet chip: mint only for the result, warm for what waits. */
export function StateChip({ view }: { view: PariView }) {
  const w = useWords(PARI);
  const word =
    view.state === 'collecting'
      ? w.sCollect
      : view.state === 'ready'
        ? w.sStarting
        : view.state === 'live'
          ? w.sLive
          : view.state === 'awaiting'
            ? w.sDeciding
            : view.state === 'voided'
              ? w.sVoided
              : view.state === 'stuck'
                ? w.sBack
                : view.winning === 'no'
                  ? w.sResultNo
                  : w.sResultYes;
  const tone = view.state === 'resolved' || view.state === 'settled' ? 'ok' : view.state === 'collecting' || view.state === 'live' ? 'warn' : 'plain';
  return (
    <Chip tone={tone} dot={view.state === 'collecting' || view.state === 'live'}>
      {word}
    </Chip>
  );
}

/** The one countdown a bet has now — stakes close, trading ends, the judge's grace runs out — or nothing. */
export function Countdown({ view, now }: { view: PariView; now: number }) {
  const w = useWords(PARI);
  const lang = useLang();
  const to = countdownOf(view, now);
  if (!to) return null;
  const left = leftText(to.at - now, { d: w.uD, h: w.uH, m: w.uM, s: w.uS });
  if (!left) return null;
  const said = to.to === 'stakes' ? w.stakesClose(left) : to.to === 'market' ? w.marketEnds(left) : w.graceEnds(left);
  return (
    <span className={p.clock} role="timer">
      {digits(said, lang)}
    </span>
  );
}

/**
 * The two sides of the bank: «Yes» in mint from the left, «No» in flare from the right, each with its stakes and its
 * share. With nothing staked yet the halves stand quiet and even.
 */
export function Scale({ view, size = 'm' }: { view: Pick<PariView, 'yesTotal' | 'noTotal' | 'collateral'>; size?: 'm' | 'l' }) {
  const w = useWords(PARI);
  const lang = useLang();
  const split = splitOf(view);
  const coin = view.collateral;
  const side = (word: string, amount: bigint, share: number) => digits(`${word} ${coinText(amount, coin.decimals)} ${coin.symbol}${split.even ? '' : ` · ${percentText(share)}%`}`, lang);
  return (
    <div className={cx(p.scale, size === 'l' && p.scaleL)} data-even={split.even ? '' : undefined}>
      <div className={p.scaleWords}>
        <span className={p.yes}>{side(w.yes, split.yes, split.yesShare)}</span>
        <span className={p.no}>{side(w.no, split.no, split.noShare)}</span>
      </div>
      <div className={p.scaleBar} role="img" aria-label={w.split}>
        {split.even || split.yesShare > 0 ? <span className={p.scaleYes} style={{ flexGrow: split.even ? 1 : split.yesShare }} /> : null}
        {split.even || split.noShare > 0 ? <span className={p.scaleNo} style={{ flexGrow: split.even ? 1 : split.noShare }} /> : null}
      </div>
    </div>
  );
}

/** The bank and how many stakes are in it. */
export function Bank({ view }: { view: PariView }) {
  const w = useWords(PARI);
  const lang = useLang();
  const split = splitOf(view);
  return (
    <span className={p.bank}>
      <Kick>{w.bank}</Kick>
      <span className={p.bankFigure}>{digits(`${coinText(split.total, view.collateral.decimals)} ${view.collateral.symbol}`, lang)}</span>
      <span className={p.dim}>{digits(w.stakesCount(String(view.commitCount)), lang)}</span>
    </span>
  );
}

/** A field of words or of a moment, in the field's form: its label, and the input. */
export function Field({ label, value, onChange, placeholder, type = 'text', bad = false, lines = 1, max, aside }: { label: string; value: string; onChange: (text: string) => void; placeholder?: string; type?: 'text' | 'datetime-local'; bad?: boolean; lines?: number; max?: number; aside?: ReactNode }) {
  const id = useId();
  return (
    <div className={p.field} data-bad={bad ? '' : undefined}>
      <div className={p.fieldHead}>
        <label htmlFor={id}>
          <Kick>{label}</Kick>
        </label>
        {aside}
      </div>
      {lines > 1 ? (
        <textarea id={id} className={p.fieldWords} rows={lines} maxLength={max} value={value} placeholder={placeholder} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input id={id} className={cx(p.fieldWords, type === 'datetime-local' && p.fieldWhen)} type={type} autoComplete="off" spellCheck={false} maxLength={max} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  );
}

export const REFUSAL_WORD: Readonly<Record<Refusal, keyof W>> = {
  busy: 'rBusy',
  stopped: 'rStopped',
  aged: 'rAged',
  blockhash: 'rBlockhash',
  spent: 'rSpent',
  gone: 'rGone',
  forbidden: 'rForbidden',
  invalid: 'rInvalid',
  sol: 'rSol',
  balance: 'rBalance',
  refused: 'rRefused',
  check: 'rCheck',
  network: 'rNetwork',
  cancelled: 'rCancelled',
};

/** A refusal in one line of flare; the server's own words — English — behind «Why» on an English screen only. */
export function Refused({ refusal, reason }: { refusal: Refusal; reason: string }) {
  const w = useWords(PARI);
  const lang = useLang();
  return (
    <p className={p.refused} role="alert">
      <span>{w[REFUSAL_WORD[refusal]] as string}</span>
      {reason && lang === 'en' ? (
        <Info label={w.why}>
          <p>{reason}</p>
        </Info>
      ) : null}
    </p>
  );
}

/** What the wallet's SOL does in one line: the network's fee, and a deposit that comes back. */
export function costLine(w: W, ticket: PariTicket, lang: 'en' | 'uk'): string {
  const fee = BigInt(ticket.changes.networkFeeLamports || '0');
  const rent = BigInt(ticket.changes.rentLamports || '0');
  const parts = [w.oneSignature, w.network(solText(fee))];
  if (rent > 0n) parts.push(w.deposit(solText(rent)));
  return digits(parts.join(' · '), lang);
}

/** The risk before a signature, one line, its breakdown behind «i». */
export function RiskLine() {
  const w = useWords(PARI);
  return (
    <p className={p.risk}>
      <span>{w.riskLine}</span>
      <Info label={w.riskInfo}>
        <p>{w.risk1}</p>
        <p>{w.risk2}</p>
        <p>{w.risk3}</p>
        <p>{w.risk4}</p>
      </Info>
    </p>
  );
}

/** How a move ended, in one answer: done; sent and waiting; did not go through; not known yet — checked again, never sent again. */
export function Outcome({ outcome, following, onCheck, onDone, extra }: { outcome: Settled; following: boolean; onCheck: () => void; onDone: () => void; extra?: ReactNode }) {
  const w = useWords(PARI);
  const link = outcome.signature ? explorerTxUrl('mainnet', outcome.signature) : null;
  const word = outcome.kind === 'done' ? w.done : outcome.kind === 'failed' ? w.failedSend : outcome.kind === 'sent' ? w.sentLine : w.unknown;
  return (
    <>
      <Result good={outcome.kind === 'done'} word={word} link={link} linkLabel={w.explorer} extra={extra} />
      {(outcome.kind === 'unknown' || outcome.kind === 'sent') && outcome.signature ? (
        <Action onClick={onCheck} busy={following} disabled={following}>
          {w.checkAgain}
        </Action>
      ) : (
        <Quiet full onClick={onDone}>
          {w.ok}
        </Quiet>
      )}
    </>
  );
}

/** A row of figures behind «About this bet»: names and their values, a row without a value left out. */
export function Facts({ rows }: { rows: readonly (readonly [string, string | null])[] }) {
  const shown = rows.filter((row): row is readonly [string, string] => row[1] !== null && row[1] !== '');
  return (
    <dl className={p.facts}>
      {shown.map(([name, value]) => (
        <div key={name} className={p.fact}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The rows while the first read is on its way: the same height as the cards they stand for. */
export function CardBones({ n, label }: { n: number; label: string }) {
  return (
    <div className={p.cards} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: n }, (_, at) => (
        <span key={at} className={p.cardBone} aria-hidden="true">
          <span className={cx(p.bone, p.boneShort)} />
          <span className={p.bone} />
          <span className={p.bone} />
          <span className={cx(p.bone, p.boneShort)} />
        </span>
      ))}
    </div>
  );
}

/** One line where content would stand — empty, or did not load (flare) — and its one way on beside it. */
export function Nothing({ line, down = false, children }: { line: string; down?: boolean; children?: ReactNode }) {
  return (
    <div className={p.nothing} role="status" data-down={down ? '' : undefined}>
      <span>{line}</span>
      {children}
    </div>
  );
}

/** A moment as a date and a time, for the facts behind «i». */
export function useWhen(): (seconds: number) => string {
  return useMinuteText();
}

/** A stake in its coin: «70 USDC». */
export function useCoin(): (raw: bigint | string, coin: PariView['collateral']) => string {
  const lang = useLang();
  return (raw, coin) => digits(`${coinText(raw, coin.decimals)} ${coin.symbol}`, lang);
}
