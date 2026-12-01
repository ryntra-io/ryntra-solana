'use client';

import { useEffect, useState } from 'react';
import type { LaunchEarlyAccessListResponse } from '@/lib/api/v1/contract';
import { launchEngine } from '@/city/lib/launch/district';
import { earlyLink } from '@/city/lib/launch/entry';
import { Action, Kick, Panel, Quiet } from '@/terminal/ui';
import { useWhen } from './Form';
import type { LaunchModel } from './useLaunchModel';
import l from './launch.module.css';

type EarlyListed = LaunchEarlyAccessListResponse['launches'][number];

/**
 * The link a creator hands their people, as a person can always take it: the address itself, standing in a
 * field to select and copy by hand, and one press that copies it. The press is the screen's amber action on the card of
 * a launch just set, a quiet one in a list. Nothing here asks the wallet for anything.
 */
export function EarlyLink({ m, mint, primary = false }: { m: LaunchModel; mint: string; primary?: boolean }) {
  const { w } = m;
  const [copied, setCopied] = useState(false);
  const link = typeof window === 'undefined' ? '' : earlyLink(window.location.origin, mint);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      /* The clipboard is not offered here: the link stands in its field, to be copied by hand. */
      setCopied(false);
    }
  };
  const Press = primary ? Action : Quiet;
  return (
    <div className={l.earlyLink} data-launch-early-link={mint}>
      <input className={l.earlyLinkText} readOnly value={link} aria-label={w.linkLabel} spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
      <Press onClick={() => void copy()}>{copied ? w.linkCopied : primary ? w.copyLink : w.copyLinkShort}</Press>
    </div>
  );
}

/**
 * The creator's own early-access launches, above «My coins»: each coin, when its people get in and when
 * everyone trades, and its link — so a link is found again after the page that made the launch is gone. The engine's
 * own records by the wallet's address; nothing where there is none, the wallet is not connected, or the read failed.
 */
export function EarlyMine({ m, shown }: { m: LaunchModel; shown: boolean }) {
  const { w } = m;
  const when = useWhen(m);
  const address = m.connection?.address ?? null;
  const settled = m.phase?.step === 'opened' ? m.phase.opened.mint : null;
  const [rows, setRows] = useState<readonly EarlyListed[]>([]);
  useEffect(() => {
    if (!shown || !address) return;
    let live = true;
    const read = launchEngine().earlyMine;
    if (!read) return;
    void read(address).then((answer) => {
      if (live && answer.ok) setRows(answer.data.launches.filter((row) => row.state !== 'PARTIAL'));
    });
    return () => {
      live = false;
    };
  }, [shown, address, settled]);
  if (!address || !rows.length) return null;
  return (
    <Panel pad="none" edge label={w.earlyHead} className={l.list}>
      <div className={l.listHead}>
        <Kick className={l.grow}>{w.earlyHead}</Kick>
      </div>
      <ul className={l.listRows}>
        {rows.map((row) => (
          <li key={row.mint} className={l.earlyRow} data-launch-early-row="">
            <span className={l.listWords}>
              <b>${row.symbol}</b>
              <span>{w.openedLine(when(row.opensAt, true), when(row.publicAt, true))}</span>
            </span>
            <EarlyLink m={m} mint={row.mint} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
