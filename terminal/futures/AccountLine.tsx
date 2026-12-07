'use client';

import { accountKind, collateralOf } from '@/city/lib/exchange/account';
import { closingOnlyNow } from '@/city/lib/exchange/flag';
import { BUSY, useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Quiet, usdText } from '@/terminal/ui';
import { EX } from '@/city/components/exchange/words';
import { dollars } from './figures';
import { openMoney } from './money';
import { FUT } from './words';
import f from './futures.module.css';

type LineKind = 'loading' | 'shown' | null;

/** Whether the line stands, so the page keeps room for it under its last block: a wallet with a Phoenix account. */
export function useLineKind(): LineKind {
  const connected = useWallet((st) => Boolean(st.connection));
  const read = useExchange((st) => st.account);
  const kind = accountKind(connected, read, false);
  if (kind === 'connect' || kind === 'invite' || kind === 'frozen' || kind === 'unavailable') return null;
  return kind === 'loading' ? 'loading' : 'shown';
}

/**
 * The Phoenix account over Long and Short on a phone: what is free, what the positions hold, and the two moves of USDC.
 * Either move opens the ticket's sheet with its form already open — the same form and Review as the ticket's own strip,
 * so a deposit or a withdrawal is one tap away from any view without opening the ticket first. Nothing shows before a
 * wallet is connected or while Phoenix has no account for it: the ticket says what to do then.
 */
export function AccountLine({ onMoney }: { onMoney: () => void }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const kind = useLineKind();
  const read = useExchange((st) => st.account);
  const states = useExchange((st) => st.collateralStates);
  const phase = useExchange((st) => st.phase);
  if (kind === null) return null;
  if (kind === 'loading') return <span className={f.lineWait} aria-label={w.readingAccount} />;
  const collateral = collateralOf(read.value);
  const busy = BUSY.has(phase);
  const free = collateral?.withdrawableMicro != null ? Number(collateral.withdrawableMicro) / 1e6 : null;
  // The row is a phone's width: from ten thousand dollars on, a sum is said short, so the two moves keep their place.
  const money = (value: number | null | undefined) => (value != null && Math.abs(value) >= 10_000 ? usdText(value, lang) : dollars(value, lang));
  const closed = states === null ? w.readingRights : !states.deposit && !states.withdraw ? w.notOpen : undefined;
  // A Phoenix that lets accounts only close takes no deposit: the move stands, quiet, as the ticket's own strip does.
  const noDeposit = busy || closingOnlyNow() || !states?.deposit || !collateral?.canDeposit;
  const move = (action: 'deposit' | 'withdraw') => {
    const st = useExchange.getState();
    // An old outcome or refusal left behind is let go first, so the sheet opens on the form rather than on it.
    if (!BUSY.has(st.phase) && !st.pending && (st.result || st.asking)) st.back();
    openMoney(action);
    onMoney();
  };
  return (
    <div className={f.line} role="group" aria-label={fw.under}>
      <span className={f.lineFigure}>
        <span>{w.free}</span>
        <b>{money(free)}</b>
      </span>
      <span className={f.lineFigure}>
        <span>{w.inUse}</span>
        <b>{money(collateral?.heldUsd)}</b>
      </span>
      <span className={f.lineMoves}>
        <Quiet size="s" title={closed} disabled={noDeposit} onClick={() => move('deposit')}>
          {w.deposit}
        </Quiet>
        <Quiet size="s" title={closed} disabled={busy || !states?.withdraw || !collateral?.canWithdraw} onClick={() => move('withdraw')}>
          {w.withdraw}
        </Quiet>
      </span>
    </div>
  );
}
