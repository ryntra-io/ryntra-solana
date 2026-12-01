'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { lamportsSol } from '@/city/lib/bots/format';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useAgentLadder } from '@/city/lib/launch/agent-ladder';
import { takeHold, useHoldFill } from '@/city/lib/launch/hold-fill';
import { useWallet } from '@/city/lib/trade/wallet';
import { CONVICTION_ENTRY_ESTIMATE } from '@/lib/conviction-auto/costs';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { Segment, Switch } from '@/terminal/ui';
import { LOCK_CHOICES, X_CHOICES, multipleText, type LockMonths, type Multiple } from './conviction-view';
import { useIntent } from './intent';
import { readFormDoor, useConvictionReads } from './store';
import { CONVICTION } from './words';
import c from './conviction.module.css';

/**
 * The creator's switch on the Launch form: «Hold my coins above ×N». On, it shows the floor and the lock as
 * two rows of choices and one line under them — the floor, the lock and who pays the rent; how it works stands behind
 * «i». Under them one more switch, on by default: «Your agent puts it in when the coin reaches its pool» — once the coin
 * is out, the agent's one approval (`city/lib/launch/agent-ladder.ts`), and the ladder goes in by itself at the pool. Off,
 * or the agent's door closed, or the wallet said no: the terms are kept under its mint and the ladder waits for the pool —
 * one signature from «My coins» or the coin's own screen. Drawn only where the engine serves the package.
 *
 * `landed` — the coin the form just launched: the creator's word is kept under it.
 * `doorOpen` — server-evaluated conviction gate so opening `/launch` never fires a 404 probe request.
 */
export function HoldToggle({ still, landed, doorOpen }: { still: boolean; landed: string | null; doorOpen?: boolean }) {
  const lang = useLang();
  const storeDoor = useConvictionReads((st) => st.formDoor);
  const door = doorOpen !== undefined ? (doorOpen ? 'open' : 'closed') : storeDoor;
  const form = useIntent((st) => st.form);
  const ids = { name: useId(), how: useId(), agent: useId() };
  const [how, setHow] = useState(false);

  useEffect(() => {
    if (doorOpen !== undefined) {
      useConvictionReads.setState({ formDoor: doorOpen ? 'open' : 'closed' });
      return;
    }
    void readFormDoor();
  }, [doorOpen]);
  // The coin is out. With the agent on: its one approval now — from then the agent puts the ladder in when the coin
  // reaches its pool, with no signature at that moment. Signed herself, or the agent's door closed, or the wallet said
  // no: the word stays under its mint until its pool, as before. The next coin starts with the switch off.
  const kept = useRef<string | null>(null);
  const asked = useRef<string | null>(null);
  const connection = useWallet((st) => st.connection);
  useEffect(() => {
    const hold = useIntent.getState().form;
    // Once a coin, whenever the door opens: the coin's word is never lost to a door that opened late.
    if (landed && door === 'open' && asked.current !== landed) {
      asked.current = landed;
      if (hold.on && hold.agent && connection) {
        void useAgentLadder
          .getState()
          .ask(connection, { coin: landed, fill: { x: hold.x, lockMonths: hold.months, amount: null } })
          .then((said) => {
            // A part landed: the coins are in her vault — «Continue» on «Agents» finishes it, not «My coins».
            if (said !== 'done' && said !== 'partial' && said !== 'checking') useIntent.getState().remember(landed, hold);
          });
      } else useIntent.getState().remember(landed, hold);
    }
    if (!landed && kept.current) useIntent.getState().setForm({ on: false });
    kept.current = landed;
  }, [landed, door, connection]);

  if (door !== 'open') return null;
  const x = multipleText(form.x, lang);
  return <Toggle still={still} door={door} form={form} x={x} ids={ids} how={how} setHow={setHow} />;
}

/**
 * The switch itself, once the door is open: «… and hold my coins above ×2 until summer» said to the agent
 * turns it on with the multiple and the lock taken from the sentence — once; the screen's head says the agent filled it.
 */
function Toggle({ still, door, form, x, ids, how, setHow }: { still: boolean; door: string; form: ReturnType<typeof useIntent.getState>['form']; x: string; ids: { name: string; how: string; agent: string }; how: boolean; setHow: (next: (was: boolean) => boolean) => void }) {
  const w = useWords(CONVICTION);
  const lang = useLang();
  const fill = useHoldFill((st) => (st.fill?.mint === null ? st.fill.id : null));
  useEffect(() => {
    if (fill === null || still || door !== 'open') return;
    const taken = takeHold(null);
    if (taken) useIntent.getState().setForm({ on: true, x: taken.x, months: taken.lockMonths });
    // Said to the agent: the agent does it — its row turns on with the sentence.
    if (taken?.byAgent) useIntent.getState().setForm({ agent: true });
  }, [fill, still, door]);
  return (
    <div className={c.toggle} data-conviction="form" data-on={form.on ? '' : undefined}>
      <div className={c.toggleRow}>
        <Switch on={form.on} labelledBy={ids.name} disabled={still} onChange={(on) => useIntent.getState().setForm({ on })} />
        <span id={ids.name} className={c.toggleName}>
          {w.toggle(x)}
        </span>
        <span className={c.grow} />
        <ExplainButton label={w.formInfo} open={how} controls={ids.how} onToggle={() => setHow((was) => !was)} />
      </div>
      {how ? <ExplainBox id={ids.how}>{w.formHow(x)}</ExplainBox> : null}
      {form.on ? (
        <>
          <div className={c.pick}>
            <span className={c.pickName}>{w.floor}</span>
            <fieldset className={c.bare} disabled={still}>
              <Segment<string> label={w.floor} value={String(form.x)} onChange={(next) => useIntent.getState().setForm({ x: Number(next) as Multiple })} items={X_CHOICES.map((one) => ({ id: String(one), label: multipleText(one, lang) }))} />
            </fieldset>
          </div>
          <div className={c.pick}>
            <span className={c.pickName}>{w.lockFor}</span>
            <fieldset className={c.bare} disabled={still}>
              <Segment<string> label={w.lockFor} value={String(form.months)} onChange={(next) => useIntent.getState().setForm({ months: Number(next) as LockMonths })} items={LOCK_CHOICES.map((one) => ({ id: String(one), label: w.months(digits(String(one), lang)) }))} />
            </fieldset>
          </div>
          <div className={c.toggleRow} data-conviction="agent">
            <Switch on={form.agent} labelledBy={ids.agent} disabled={still} onChange={(agent) => useIntent.getState().setForm({ agent })} />
            <span id={ids.agent} className={c.toggleName}>
              {w.byAgent}
            </span>
          </div>
          {form.agent ? (
            <p className={c.formLine} data-conviction-line="agent-cost">
              {/* Two parts that never break inside, the dot between them: on a phone the line breaks at the dot, if at all. */}
              <span className={c.keep}>{w.agentCost(lamportsSol(Number(CONVICTION_ENTRY_ESTIMATE.totalLamports), lang))}</span>
              {' · '}
              <span className={c.keep}>{w.agentBack(lamportsSol(Math.round(Number(CONVICTION_ENTRY_ESTIMATE.backLamports) / 10_000_000) * 10_000_000, lang))}</span>
            </p>
          ) : null}
          <p className={c.formLine} data-conviction-line="form">
            {w.formLine(x, w.monthsLong(digits(String(form.months), lang)))}
          </p>
        </>
      ) : null}
    </div>
  );
}

/** The landed card's line: the agent puts the ladder in when the coin reaches its pool — or the creator's word waits for it. */
export function useLandedHold(mint: string | null): string | null {
  const w = useWords(CONVICTION);
  const lang = useLang();
  const kept = useIntent((st) => (mint ? (st.kept?.[mint] ?? null) : null));
  const agent = useAgentLadder((st) => (mint ? (st.rows?.find((row) => row.coin === mint && row.status === 'watching') ?? null) : null));
  if (agent) return w.agentLine(`$${agent.symbol}`);
  return kept ? w.landedLine(multipleText(kept.x, lang)) : null;
}
