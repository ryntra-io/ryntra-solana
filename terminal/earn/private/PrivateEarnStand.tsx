'use client';

import { useWords } from '@/city/lib/i18n/dict';
import type { EarnEnd } from '@/lib/privacy/earn/flow';
import { Action, ActionBody, Kick, Page, PageHead, Panel } from '@/terminal/ui';
import { PrivateAddPart, PrivateBackPart, namesOf, type CoinName } from './PrivateEarn';
import { PRIVATE_EARN_STAND } from './words';

/* SOL–USDC — shapes for the eyes only; the stand reads and signs nothing. */
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const JITO = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
const POSITION = { address: 'stand-position' };
const SIDES = { x: { mint: WSOL, symbol: 'SOL', amount: 0, unclaimed: 0, priceUsd: null }, y: { mint: USDC, symbol: 'USDC', amount: 0, unclaimed: 0, priceUsd: null } };
const PLACES: Readonly<Record<string, number>> = { [USDC]: 6, [WSOL]: 9, [JITO]: 9 };
const names: CoinName = (mint) => (mint === JITO ? { symbol: 'JitoSOL', decimals: 9 } : namesOf(SIDES, (m) => PLACES[m] ?? null)(mint));
const NO_NAME: CoinName = () => null;

const FLOOR = { floor: { sol: 0n, tokens: {} }, mints: [] as readonly string[] };
const ADD_BREAK: EarnEnd = { ...FLOOR, kind: 'wallet', flow: 'add', out: 'stand', pool: [], hidden: [], onWallet: [{ mint: 'SOL', amount: 1_000_000_000n }], stays: [] };
const BACK_DONE: EarnEnd = {
  ...FLOOR,
  kind: 'done',
  flow: 'claim',
  out: null,
  pool: ['stand'],
  hidden: [
    { mint: USDC, amount: 3_400_000n, signature: 'a' },
    { mint: 'SOL', amount: 12_000_000n, signature: 'b' },
  ],
  stays: [
    { mint: JITO, amount: 4_000_000n, why: 'ring' },
    { mint: WSOL, amount: 1_000_000n, why: 'ring' },
  ],
};
const BACK_BREAK: EarnEnd = { ...FLOOR, kind: 'wallet', flow: 'exit', out: null, pool: ['stand'], hidden: [{ mint: 'SOL', amount: 105_000_000n, signature: 'c' }], onWallet: [{ mint: USDC, amount: 18_250_000n }], stays: [] };

/**
 * «Earn» from the private balance, in every state, for the eyes on a stand only (`/terminal/kit/private-earn`):
 * the part above the pool ticket's amber button, what a press can end in, and a position's fees and leave back into the
 * private balance. People never see it.
 */
export function PrivateEarnStand() {
  const w = useWords(PRIVATE_EARN_STAND);
  return (
    <Page data-private-earn-stand="">
      <PageHead title={w.title} />
      <ActionBody
        side={
          <Panel tone="hi" gap={14} label={w.add}>
            <Kick>{w.add}</Kick>
            <PrivateAddPart pool="stand-pool" plan={{ kind: 'go', out: 1_000_000_000n, topUp: 0n }} name={NO_NAME} shown={null} />
            <Action>{w.add}</Action>
          </Panel>
        }
      >
        <Panel gap={12} label={w.short}>
          <Kick>{w.short}</Kick>
          <PrivateAddPart pool="stand-pool" plan={{ kind: 'refuse', code: 'SHORT', out: 1_000_000_000n }} name={NO_NAME} shown={null} />
        </Panel>
        <Panel gap={12} label={w.addBreak}>
          <Kick>{w.addBreak}</Kick>
          <PrivateAddPart pool="stand-pool" plan={null} name={NO_NAME} shown={ADD_BREAK} />
        </Panel>
        <Panel gap={12} label={w.back}>
          <Kick>{w.back}</Kick>
          <PrivateBackPart position={POSITION} name={names} shown={null} />
        </Panel>
        <Panel gap={12} label={w.backDone}>
          <Kick>{w.backDone}</Kick>
          <PrivateBackPart position={POSITION} name={names} band={false} shown={BACK_DONE} />
        </Panel>
        <Panel gap={12} label={w.backBreak}>
          <Kick>{w.backBreak}</Kick>
          <PrivateBackPart position={POSITION} name={names} band={false} shown={BACK_BREAK} />
        </Panel>
      </ActionBody>
    </Page>
  );
}
