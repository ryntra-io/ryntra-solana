'use client';

import { unitsShort } from '@/city/lib/earn/pier';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { claimFailureText } from '@/city/lib/launch/berth-words';
import { useWallet } from '@/city/lib/trade/wallet';
import { EARN } from '@/terminal/earn/words';
import { PrivateBackPart, type CoinName } from '@/terminal/earn/private/PrivateEarn';
import { usePrivateEarn } from '@/terminal/earn/private/usePrivateEarn';
import { PRIVATE_EARN } from '@/terminal/earn/private/words';
import { Quiet, privateModeOpen, usePrivateMode } from '@/terminal/ui';
import { claimKey, takeOf, useCreatorFees } from './creator-fees';
import l from './launch.module.css';

/**
 * «Take» on a creator's coin row: the one quiet button with what the engine's Review says it takes now;
 * nothing to take — no button. While it runs, the button says the step; the private balance's part says its own.
 */
export function TakeFees({ token }: { token: string }) {
  const w = useWords(EARN);
  const pw = useWords(PRIVATE_EARN);
  const lang = useLang();
  const [mode] = usePrivateMode();
  const connection = useWallet((st) => st.connection);
  const review = useCreatorFees((st) => (connection && st.wallet === connection.address ? st.reviews[token] : null));
  const phase = useCreatorFees((st) => st.phases[token] ?? null);
  const busy = useCreatorFees((st) => st.busy);
  const privStep = usePrivateEarn((st) => (st.on === claimKey(token) ? st.step : null));
  const ready = takeOf(review);
  const mine = busy === token;
  if (!review || !connection || (!ready && !mine)) return null;
  const amount = ready ? `${digits(unitsShort(BigInt(ready.expectedRaw), review.pair.decimals), lang)} ${review.pair.symbol}` : '';
  const step = mine ? (privStep === 'back' ? pw.hiding : privStep === 'open' ? pw.opening : phase?.step === 'sign' ? w.inWallet : phase?.step === 'send' ? w.sending : w.building) : null;
  return (
    <span className={l.mineTake}>
      <Quiet size="s" disabled={busy !== null} onClick={() => void useCreatorFees.getState().take(connection, token, mode === 'private')} data-launch-take="">
        {step ?? `${w.take} ${amount}`}
      </Quiet>
    </span>
  );
}

/** Under the row: how the last «Take» stopped, and — private — where what it took went. Nothing when there is nothing to say. */
export function TakeFeesEnd({ token }: { token: string }) {
  const lang = useLang();
  const address = useWallet((st) => st.connection?.address ?? null);
  const phase = useCreatorFees((st) => st.phases[token] ?? null);
  const review = useCreatorFees((st) => st.reviews[token] ?? null);
  const said = usePrivateEarn((st) => st.on === claimKey(token) && st.owner === address && (st.end !== null || st.step !== null));
  const failed = phase?.step === 'failed' ? claimFailureText(phase.failure, address, lang) : null;
  const name: CoinName = (mint) => (review && mint === review.pair.mint ? { symbol: review.pair.symbol, decimals: review.pair.decimals } : null);
  if (!failed && !(said && privateModeOpen())) return null;
  return (
    <div className={l.mineEnd} role="status">
      {failed ? <span>{failed}</span> : null}
      {said && privateModeOpen() ? <PrivateBackPart position={{ address: claimKey(token) }} name={name} band={false} /> : null}
    </div>
  );
}
