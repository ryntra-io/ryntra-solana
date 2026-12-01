'use client';

import { useId, useState } from 'react';
import { useLang } from '@/city/lib/i18n/lang';
import { pct } from '@/city/lib/launch/format';
import { SHARE_MAX_OTHERS, keptPercent, nextRow, type ShareProblem, type ShareRow } from '@/city/lib/launch/share';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { Quiet, Switch, cx } from '@/terminal/ui';
import { Glyph } from './glyphs';
import type { LaunchModel } from './useLaunchModel';
import l from './launch.module.css';

/** A share as typed: digits only; an empty field is no share yet, never a zero. */
function percentOf(text: string): number {
  const digits = text.replace(/[^\d]/g, '').slice(0, 3);
  return digits ? Number(digits) : Number.NaN;
}

/**
 * «Team»: the creator's fees shared with up to four more wallets — the city's «Share earnings» on the
 * terminal's form, the engine's own rule (`city/lib/launch/share.ts`). One row with a switch, as the ladder and the
 * shield; on, each member is a wallet and a whole per cent, and the creator keeps the rest. What the split is and that
 * nobody can change it after the launch stands behind «i». Nothing here builds or signs: the press hands the rows to the
 * city's flow, which reads the split's bytes back before the wallet sees them.
 */
export function Team({ m, disabled }: { m: LaunchModel; disabled: boolean }) {
  const { w } = m;
  useLang();
  const ids = { name: useId(), how: useId() };
  const [open, setOpen] = useState(false);
  const rows = m.team;
  const on = rows.length > 0;
  const set = (at: number, patch: Partial<ShareRow>) => m.setTeam(rows.map((row, index) => (index === at ? { ...row, ...patch } : row)));
  const kept = keptPercent(rows);
  const said: Record<ShareProblem, string> = { address: w.teamBadWallet, repeated: w.teamRepeated, self: w.teamSelf, small: w.teamSmall, whole: w.teamWhole, tooMuch: w.teamTooMuch, tooMany: w.teamTooMany };
  return (
    <div className={l.block} data-launch-team={on ? 'on' : 'off'}>
      <div className={l.ladder}>
        <Switch on={on} labelledBy={ids.name} disabled={disabled} onChange={(next) => m.setTeam(next ? [nextRow([])] : [])} />
        <span id={ids.name} className={l.ladderName}>
          {w.team}
        </span>
        <span className={l.grow} />
        {on && Number.isFinite(kept) && kept > 0 ? <span className={l.teamKept}>{w.teamYou(pct(kept * 100))}</span> : null}
        <ExplainButton label={w.teamInfo} open={open} controls={ids.how} onToggle={() => setOpen((was) => !was)} />
      </div>
      {open ? <ExplainBox id={ids.how}>{w.teamHow}</ExplainBox> : null}
      {on ? (
        <div className={l.teamRows}>
          {rows.map((row, at) => (
            <div key={at} className={l.teamRow} data-launch-team-row="">
              <label className={cx(l.link, l.grow)}>
                <Glyph name="people" small />
                <input
                  className={l.linkText}
                  value={row.address}
                  maxLength={44}
                  placeholder={w.teamWallet}
                  aria-label={w.teamWalletOf(at + 1)}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={disabled}
                  onChange={(event) => set(at, { address: event.target.value.trim() })}
                />
              </label>
              <label className={cx(l.link, l.teamPart)}>
                <input
                  className={l.linkText}
                  value={Number.isFinite(row.percent) ? String(row.percent) : ''}
                  inputMode="numeric"
                  maxLength={3}
                  aria-label={w.teamPartOf(at + 1)}
                  autoComplete="off"
                  disabled={disabled}
                  onChange={(event) => set(at, { percent: percentOf(event.target.value) })}
                />
                <span aria-hidden="true">%</span>
              </label>
              <button type="button" className={l.teamDrop} aria-label={w.teamRemoveOf(at + 1)} disabled={disabled} onClick={() => m.setTeam(rows.filter((_, index) => index !== at))}>
                <Glyph name="remove" small />
              </button>
            </div>
          ))}
          {m.teamSaid && m.teamProblem ? (
            <p className={l.teamNote} role="status" data-launch-team-problem={m.teamProblem}>
              {said[m.teamProblem]}
            </p>
          ) : null}
          {rows.length < SHARE_MAX_OTHERS ? (
            <Quiet size="s" className={l.teamAdd} disabled={disabled} onClick={() => m.setTeam([...rows, nextRow(rows)])}>
              {w.teamAdd}
            </Quiet>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
