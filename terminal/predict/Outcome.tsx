'use client';

import type { ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Result } from '@/terminal/earn/bits';
import { Action, Quiet } from '@/terminal/ui';
import type { Outcome as Settled } from './store';
import { PREDICT } from './words';

const WORD = { placed: 'filling', filled: 'filled', notFilled: 'notFilled', sold: 'sold', collected: 'collected', done: 'ok', failed: 'failedSend', unknown: 'unknown' } as const;

/**
 * How a trade ended, in one answer: filled, sold or collected; placed and filling on the market; not filled (the order
 * closes and the money comes back); did not go through (only the network fee spent); or not known yet — checked again,
 * never sent again.
 *
 * An action's end reads the same way (`done` — what it did, in its screen's own word): on its way to the chain, done,
 * did not go through, or not known yet. `children` — what its screen offers once it is done.
 */
export function Outcome({ outcome, following, done, onCheck, onDone, children }: { outcome: Settled; following: boolean; done?: string; onCheck: () => void; onDone: () => void; children?: ReactNode }) {
  const w = useWords(PREDICT);
  const good = outcome.kind === 'filled' || outcome.kind === 'sold' || outcome.kind === 'collected' || outcome.kind === 'done';
  const link = outcome.signature ? explorerTxUrl('mainnet', outcome.signature) : null;
  // An action settles in its own transaction: while the chain is asked there is nothing «placed» to say.
  const waiting = done !== undefined && outcome.kind === 'placed';
  const word = waiting ? w.landing : outcome.kind === 'done' && done ? done : w[WORD[outcome.kind]];
  return (
    <>
      <Result good={good} word={word} line={outcome.kind === 'placed' && !waiting ? w.placed : null} link={link} linkLabel={w.explorer} />
      {(outcome.kind === 'unknown' || outcome.kind === 'placed') && outcome.signature ? (
        <Action onClick={onCheck} busy={following} disabled={following}>
          {w.checkAgain}
        </Action>
      ) : (
        (children ?? (
          <Quiet full onClick={onDone}>
            {w.ok}
          </Quiet>
        ))
      )}
    </>
  );
}
