import type { StopAnswer } from '@/city/lib/bots/mandate-sign';

/**
 * What her stop's deposit into her private balance puts in, read the moment she signs: the budget's
 * SOL in the vault (`lamports`) less one trade while the agent's rule still stands (`active` not false) — it may buy once
 * more before the stop lands — and never more than the stop itself brings home as SOL (`answer`): where her other bots
 * live on the same vault only part of it comes home, and where another bot's sale pays into her own wrapped SOL, what
 * comes home stays wrapped and none of it is SOL in her wallet yet. Pure.
 */
export function stopAlongAmount(input: Readonly<{ lamports: bigint; active: boolean | null; perTrade: bigint | null; answer: StopAnswer | null }>): bigint {
  const { lamports } = input;
  const oneTrade = input.perTrade ?? lamports;
  const byVault = input.active === false ? lamports : lamports > oneTrade ? lamports - oneTrade : 0n;
  const answer = input.answer;
  if (!answer) return byVault;
  if (answer.homeWrapped) return 0n;
  /* The stop answered but did not say what comes home: nothing rides along. */
  if (answer.returnLamports === null || !/^\d{1,20}$/.test(answer.returnLamports)) return 0n;
  const home = BigInt(answer.returnLamports);
  return home < byVault ? home : byVault;
}
