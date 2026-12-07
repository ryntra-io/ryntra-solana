'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { isCommandKey, typingIn } from '@/city/lib/command/keys';
import type { Coin, Command } from '@/city/lib/command/parse';
import { funnelSay } from '@/city/lib/crew/funnel-say';
import { COMMAND_MAX } from '@/city/lib/command/parse';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { spotIcon } from '@/city/lib/search/rank';
import { logoChain } from '@/terminal/market/depth-view';
import { CoinLogo, Icon, priceText } from '@/terminal/ui';
import { rowLabel } from './ask-label';
import { clearAnswer, useAsk } from './ask';
import { AskAnswer } from './AskAnswer';
import { clearClarify, useAskNote } from './ask-note';
import { closePanel } from './frame';
import { useAskRows, useSay } from './say';
import type { ShelfId } from './shelves';
import { useMarket } from './useMarket';
import { useNarrow, useTiny } from './useNarrow';
import { Voice } from './voice/Voice';
import { SHELL } from './words';
import s from './shell.module.css';

/**
 * «Tell your agent what to do» — in the header of every screen. Ctrl K (⌘K on a Mac) from anywhere but another field
 * puts the keyboard here, and «/» does too (`./Keys.tsx`). As the person types, the rows under the line say what the agent will do — the city's own
 * reading of the sentence, each row a shelf that is on; Enter or a tap opens that shelf with the sentence handed over.
 * The line opens and fills; it never signs.
 */
export function AgentLine() {
  const w = useWords(SHELL);
  const lang = useLang();
  const narrow = useNarrow();
  const tiny = useTiny();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [mac, setMac] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const list = useId();
  const rows = useAskRows(text);
  const say = useSay();
  // The agent reading a sentence through the model, or its «Уточни: …» for the sentence kept in the line.
  const reading = useAsk((st) => st.reading);
  const clarify = useAsk((st) => st.clarify);
  const note = useAskNote();
  // The line's own answer («what can you do», «earn on SOL») stands under the field until it goes.
  const answer = useAsk((st) => st.answer);
  const shown = open && rows.length > 0 && !note && !answer;
  const at = Math.min(active, Math.max(0, rows.length - 1));

  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);
  useEffect(() => setActive(0), [text]);

  // «Уточни: …»: the sentence comes back to the line, the keyboard with it, so the person says it again in place.
  useEffect(() => {
    if (!clarify) return;
    setText(clarify.said);
    setOpen(true);
    field.current?.focus();
  }, [clarify]);

  // A screen's own «Say it to your agent»: the sentence's start stands in the line, the keyboard with it, and
  // the person finishes it here — the same line, the same reading.
  const begun = useAsk((st) => st.begun);
  useEffect(() => {
    if (!begun) return;
    useAsk.setState({ begun: null });
    clearClarify();
    setText(begun.said);
    setOpen(true);
    const input = field.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(begun.said.length, begun.said.length);
  }, [begun]);

  // Ctrl K or ⌘K: into the line from anywhere but another field; pressed in the line, out of it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isCommandKey(event) || event.repeat) return;
      // The home page's own field stands in for the header's line there (shell.module.css): pressed in it, out of it.
      const own = field.current?.offsetParent ? null : document.querySelector<HTMLInputElement>("[data-terminal='hero'] input");
      if (own && document.activeElement === own) {
        event.preventDefault();
        own.blur();
        return;
      }
      if (typingIn(event.target)) return;
      event.preventDefault();
      if (document.activeElement === field.current) {
        field.current?.blur();
        return;
      }
      closePanel();
      if (own) {
        own.focus();
        return;
      }
      field.current?.focus();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const go = (index: number) => {
    // No row the line's own rules can open is still a sentence: the model may read it (`useSay`).
    if (!say(text, rows[index])) return;
    funnelSay('agent_said');
    setText('');
    setOpen(false);
    field.current?.blur();
  };

  return (
    <div className={s.say} data-city-command="">
      <label className={s.sayBox}>
        <Icon name="agents" />
        <input
          ref={field}
          className={s.sayInput}
          type="text"
          role="combobox"
          aria-label={w.say}
          aria-expanded={shown}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={shown ? `${list}-${at}` : undefined}
          placeholder={narrow ? (tiny ? w.sayTiny : w.sayShort) : w.say}
          value={text}
          maxLength={COMMAND_MAX}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          onFocus={() => {
            setOpen(true);
            // The first screen's one action, and the line where a sentence is said.
            funnelSay('agent_hint');
            funnelSay('agent_line');
          }}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            clearClarify();
            clearAnswer();
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && rows.length) {
              event.preventDefault();
              setActive((at + 1) % rows.length);
            } else if (event.key === 'ArrowUp' && rows.length) {
              event.preventDefault();
              setActive((at - 1 + rows.length) % rows.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              go(at);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              clearAnswer();
              if (text) setText('');
              else field.current?.blur();
            }
          }}
        />
        <Voice />
        <span className={s.key} aria-hidden="true">
          {w.key(mac)}
        </span>
      </label>
      <div className={s.rows} role="status" aria-live="polite" hidden={!(open || reading) || !note}>
        {note ? (
          <div className={`${s.row} ${s.note}`}>
            <Icon name="agents" />
            <span>{note}</span>
          </div>
        ) : null}
      </div>
      <div className={`${s.rows} ${s.answerRows}`} hidden={!answer || Boolean(note)}>
        <AskAnswer />
      </div>
      <div id={list} role="listbox" aria-label={w.rows} className={s.rows} hidden={!shown}>
        {rows.map((row, index) => (
          <div
            key={row.key}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === at}
            className={s.row}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActive(index)}
            onClick={() => go(index)}
          >
            <RowMark command={row.command} shelf={row.target.shelf} />
            <span>{rowLabel(row, lang)}</span>
            <RowPrice command={row.command} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The coin a row is about, if it is about one: a trade, an order, a ladder, a chart or the coin itself. */
function coinOf(command: Command): Coin | null {
  switch (command.kind) {
    case 'buy':
    case 'sell':
    case 'order':
    case 'chart':
    case 'coin':
      return command.coin;
    case 'ladder':
      return command.ask.coin;
    default:
      return null;
  }
}

/** A row's mark: the coin's own logo where the row is about a coin (QA 19.11: «BONK» wore the Market's sign), else its shelf's. */
function RowMark({ command, shelf }: { command: Command; shelf: ShelfId }) {
  const coin = coinOf(command);
  if (!coin) return <Icon name={shelf} />;
  const symbol = coin.symbol.replace(/^\$+/u, '');
  const first = coin.tower && coin.icon ? `/api/icon/${coin.mint}` : spotIcon(coin.mint, coin.icon);
  return (
    <i className={s.rowMark}>
      <CoinLogo {...logoChain(coin.mint, coin.icon, first)} symbol={symbol} size="s" eager />
    </i>
  );
}

/** The coin's price as the market read it, at the row's right; nothing where the market has none. */
function RowPrice({ command }: { command: Command }) {
  const lang = useLang();
  const towers = useMarket().towers;
  const coin = coinOf(command);
  const price = useMemo(() => {
    if (!coin) return null;
    const tower = towers.find((each) => each.id === coin.mint);
    return tower && !tower.unread?.includes('price') && tower.price > 0 ? tower.price : null;
  }, [coin, towers]);
  return price === null ? null : <b className={s.rowPrice}>{priceText(price, lang)}</b>;
}
