'use client';

import { useState } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Kick, Segment, TextField } from '@/terminal/ui';
import { SLIPPAGE_DEFAULT_BPS, SLIPPAGE_PICKS, slippagePct, slippageShown, slippageTyped } from './slippage';
import { AGENTS } from './words';
import a from './agents.module.css';

/**
 * «Slippage» on the bot's card: a ready pick or her own figure. What she picks is what the policy she signs
 * holds; nothing else of the card moves. Her own figure not yet a slippage she may sign (empty, «150») — the card holds
 * none (`null`), and nothing is signed until it does: the card never signs a figure it does not show.
 */
export function SlippagePick({ value, onChange }: { value: number | null; onChange: (bps: number | null) => void }) {
  const w = useWords(AGENTS);
  const lang = useLang();
  const ready = value !== null && SLIPPAGE_PICKS.includes(value);
  const [own, setOwn] = useState(!ready);
  const [text, setText] = useState(ready || value === null ? '' : String(value / 100));
  const bad = own && text !== '' && slippageTyped(text) === null;
  return (
    <div className={a.slippage} data-agent-slippage="">
      <Kick>{w.slippage}</Kick>
      <Segment
        label={w.slippage}
        items={[...SLIPPAGE_PICKS.map((bps) => ({ id: String(bps), label: slippagePct(bps, lang) })), { id: 'own', label: w.slippageOwn }]}
        value={own || value === null ? 'own' : String(value)}
        onChange={(id) => {
          if (id === 'own') {
            setOwn(true);
            return onChange(slippageShown(true, text, SLIPPAGE_DEFAULT_BPS));
          }
          setOwn(false);
          onChange(slippageShown(false, text, Number(id)));
        }}
      />
      {own ? (
        <TextField
          label={w.slippageOwnLabel}
          value={text}
          bad={bad}
          placeholder="2"
          onChange={(next) => {
            setText(next);
            onChange(slippageShown(true, next, SLIPPAGE_DEFAULT_BPS));
          }}
        />
      ) : null}
    </div>
  );
}
