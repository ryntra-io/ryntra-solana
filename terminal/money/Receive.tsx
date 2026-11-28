'use client';

import { useEffect } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useWallet } from '@/city/lib/trade/wallet';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { grouped } from '@/city/lib/money/recipient';
import { BRIDGE_PATH } from '@/terminal/shell/shelves';
import { Action, Chip, Icon, Kick, Quiet, QuietLink } from '@/terminal/ui';
import { SeenLine } from '@/terminal/portfolio/private/PrivateBalance';
import { PRIVATE } from '@/terminal/portfolio/private/words';
import { PRIVATE_SEND } from './private/send-words';
import { Qr, useCopy } from './parts';
import { MONEY_WORDS } from './words';
import m from './money.module.css';

/**
 * «Receive»: the wallet's own Solana address, whole and as a QR, and one copy — the screen's one amber press. From
 * another network the money comes over the bridge (`/bridge`, Relay), a quiet door where the bridge is open. Nothing
 * here signs, asks the engine or moves anything. Without a wallet the tab is «Money»'s own blank (`NoWallet.tsx`).
 *
 * The address reads in its groups of four, four groups a line, and a line never breaks inside a group: a
 * person checks it against what they paste by those groups.
 */
/** The grouped address as its lines: four groups of four a line, one space between them. */
function lines(groupedAddress: string): string[] {
  const groups = groupedAddress.split(' ');
  const out: string[] = [];
  for (let at = 0; at < groups.length; at += 4) out.push(groups.slice(at, at + 4).join(' '));
  return out;
}

export function Receive({ owner, bridge, privately = false }: { owner: string; bridge: boolean; privately?: boolean }) {
  const w = useWords(MONEY_WORDS);
  const [copied, copy] = useCopy();
  return (
    <>
      <div className={m.receive}>
        <Qr value={owner} label={w.addressQr} />
        <div className={m.receiveWords}>
          <Kick>{w.yourAddress}</Kick>
          <p className={m.address} translate="no">
            {lines(grouped(owner)).map((line) => (
              <span key={line}>{line}</span>
            ))}
          </p>
          <div className={m.chips}>
            <Chip dot>{w.solanaOnly}</Chip>
          </div>
          {privately ? <PrivateLine owner={owner} /> : <p className={m.line}>{w.receiveLine}</p>}
        </div>
      </div>
      <div className={m.grow} />
      {bridge ? (
        <QuietLink href={BRIDGE_PATH} className={m.door}>
          {w.fromNetwork}
          <Icon name="arrow" size="s" />
        </QuietLink>
      ) : null}
      <Action onClick={() => copy(owner)}>{copied === owner ? w.copied : w.copyAddress}</Action>
    </>
  );
}

/**
 * «Receive» in the private mode: the same address and QR, and one line — a private transfer to this address
 * lands in the private balance (the registry ties the address to it). With the private balance off, one quiet press
 * turns it on; nothing else changes.
 */
function PrivateLine({ owner }: { owner: string }) {
  const w = useWords(PRIVATE_SEND);
  const wp = useWords(PRIVATE);
  const connection = useWallet((st) => st.connection);
  const phase = usePrivate((st) => st.phase);
  const busy = usePrivate((st) => st.busy);
  useEffect(() => {
    usePrivate.getState().follow(connection?.wallet ?? null, owner);
  }, [connection?.wallet, owner]);
  if (phase === 'off') {
    return (
      <>
        <p className={m.line}>{w.receiveOff}</p>
        <SeenLine action="enable" w={wp} />
        <Quiet size="s" disabled={busy !== null} aria-busy={busy === 'on' || undefined} onClick={() => void usePrivate.getState().turnOn()}>
          {w.receiveOn}
        </Quiet>
      </>
    );
  }
  // Said only where it holds: the balance is on (open in this tab or not yet). Reading, failed or elsewhere — the open line.
  if (phase === 'ready' || phase === 'locked') return <p className={m.line}>{w.receivePrivate}</p>;
  return null;
}
