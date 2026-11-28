import { readStatus, stopAnswerOf } from '@/city/lib/bots/mandate-sign';
import { MANDATE_NET, type MandateRecord } from '@/city/lib/bots/mandate';
import { citySigner } from '@/city/lib/app-bridge/route';
import { ALONG_DEADLINE_MS, alongside, buildAlong, sendAlong, within, type Along, type SignMany } from '@/lib/privacy/income/along';
import { incomePrivate } from '@/lib/privacy/income/model';
import { defaultGate } from '@/lib/privacy/gate/client';
import { privateNetwork } from '@/lib/privacy/network';
import { openPrivateBook } from '@/lib/privacy/usePrivate';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { readSettings } from './drive/read';
import { stopAlongAmount } from './along-amount';

/**
 * Her budget's «Stop» with what comes back put into her private balance in the same approval
 * (`lib/privacy/income/along.ts`). Only where all of it holds:
 * - income goes private — her word in her bots' settings, read for this very wallet, else the terminal's switch;
 * - the private balance runs on the agent's own network and is open in this browser for this wallet;
 * - her wallet signs the ring's transactions.
 * Otherwise — and whenever it is not ready within its deadline — there is nothing alongside and the «Stop» is the one it
 * always was.
 *
 * What goes in: the budget's SOL in the vault, read the moment she signs, less one trade — while the agent's rule still
 * stands it may buy once more before the stop lands — so the deposit never asks for more than comes back. The stop
 * closes the vault's wrapped SOL straight into her wallet as SOL (`lib/mandate/human.ts` `planWithdraw`). Where
 * her other bots live on the same vault, only part of it comes home — the stop's own word of what does, read the moment
 * she signs (`city/lib/bots/mandate-sign.ts` `stopAnswerOf`), and the deposit never asks for more than that.
 */
export async function stopAlong(connection: Readonly<{ wallet: string; address: string }>, record: MandateRecord, privateMode: boolean): Promise<Along | null> {
  const network = privateNetwork();
  if (!network || network !== MANDATE_NET || !walletSignsV1(connection.wallet)) return null;
  const open = openPrivateBook(connection.address);
  if (!open) return null;
  const kept = await within(readSettings(false), ALONG_DEADLINE_MS);
  // Her word is known only when her settings were read for this wallet; otherwise nothing rides along.
  if (!kept?.ok || kept.value.owner !== connection.address) return null;
  if (!incomePrivate(kept.value.incomePrivate, privateMode)) return null;
  const sign = citySigner.signTransactions as unknown as SignMany;
  let amount = 0n;
  return alongside(
    sign,
    async () => {
      const status = await readStatus(record);
      const lamports = status?.budgetLamports && /^\d+$/.test(status.budgetLamports) ? BigInt(status.budgetLamports) : 0n;
      amount = stopAlongAmount({ lamports, active: status?.active ?? null, perTrade: /^\d+$/.test(record.perTrade) ? BigInt(record.perTrade) : null, answer: stopAnswerOf(record.policy) });
      return buildAlong(open.ctx, { book: open.book, amount });
    },
    async (signed, unsigned) => {
      const landed = await sendAlong(open.ctx, signed, unsigned);
      (open.ctx.gate ?? defaultGate()).landed('in', amount);
      return landed;
    },
  );
}
