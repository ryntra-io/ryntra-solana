'use client';

import { useEffect } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { Icon, SayLine, cx } from '@/terminal/ui';
import { clearAnswer, useAsk } from './ask';
import { STAKE_PATH } from './ask-live';
import type { AskRow } from './ask-route';
import { useSay } from './say';
import { shelfOn } from './shelves';
import { SHELL } from './words';
import s from './shell.module.css';

/** The coin an example names. */
const EXAMPLE = 'JUP';

/** Staking's row: Earn's staking, the best of its coins in the ticket; the amount is the person's. */
const STAKE_ROW: AskRow = { key: 'live:stake', command: { kind: 'earn' }, target: { shelf: 'earn', mint: null, path: STAKE_PATH }, intent: { kind: 'stake', amount: null, usd: null } };

/**
 * The line's own answer, under the field it was said in — «what can you do»: the four things the agent does,
 * each a ready sentence said in one press; «earn on SOL»: the simplest way first, one press. It goes on a press, on a
 * new sentence typed, on Escape and on a tap away. Nothing here opens a screen by itself or signs.
 */
export function AskAnswer({ className, ready = false }: { className?: string; ready?: boolean }) {
  const w = useWords(SHELL);
  const say = useSay();
  const answer = useAsk((st) => st.answer);

  useEffect(() => {
    if (!answer) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('[data-ask-answer]')) return;
      clearAnswer();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearAnswer();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, [answer]);

  if (!answer) return null;
  const items: readonly Readonly<{ text: string; row?: AskRow }>[] =
    answer.kind === 'earn'
      ? shelfOn('earn')
        ? [{ text: w.earnStake, row: STAKE_ROW }]
        : []
      : ready
        ? []
        : [
          // Each of the four only where its shelf stands: a sentence never offered that no screen here takes.
          ...(shelfOn('launch') ? [{ text: w.helpLaunch }] : []),
          ...(shelfOn('agents') ? [{ text: w.helpTrade(EXAMPLE) }, { text: w.helpScout }] : []),
          ...(shelfOn('earn') ? [{ text: w.helpEarn('SOL') }] : []),
        ];
  const press = (item: (typeof items)[number]) => {
    clearAnswer();
    say(item.text, item.row);
  };
  return (
    <div className={cx(s.answer, className)} role="status" aria-label={w.answers} data-ask-answer={answer.kind}>
      <p className={s.answerLine}>
        <Icon name="agents" size="s" />
        <span>{answer.kind === 'earn' ? w.answerEarn : w.answerHelp}</span>
      </p>
      {items.length ? (
        <div className={s.answerSays}>
          {items.map((item) => (
            <SayLine key={item.text} onSay={() => press(item)}>
              {item.text}
            </SayLine>
          ))}
        </div>
      ) : null}
    </div>
  );
}
