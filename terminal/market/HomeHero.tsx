'use client';

import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { agentCoins, bookOf } from '@/city/lib/command/parse';
import { funnelSay } from '@/city/lib/crew/funnel-say';
import { useWords } from '@/city/lib/i18n/dict';
import type { Tower } from '@/city/lib/market/types';
import { clearAnswer, useAsk } from '@/terminal/shell/ask';
import { clearClarify, useAskNote } from '@/terminal/shell/ask-note';
import { AskAnswer } from '@/terminal/shell/AskAnswer';
import { NEW_COINS, SCOUT_AGENT, askRows, newCoinsRow, perpRow, scoutRow } from '@/terminal/shell/ask-route';
import { scoutReady } from '@/terminal/agents/scout/AgentTabs';
import { engineGates } from '@/terminal/shell/engine';
import { takeLinkLeft, useLinkLeft } from '@/terminal/shell/link-left';
import { useSay } from '@/terminal/shell/say';
import { shelfOn, type ShelfId } from '@/terminal/shell/shelves';
import { NARROW, useNarrow } from '@/terminal/shell/useNarrow';
import { Icon, Panel, cx } from '@/terminal/ui';
import { Voice } from '@/terminal/shell/voice/Voice';
import { floorOpen } from '@/terminal/futures/hedge/floor-link';
import { SAY_FLOOR } from '@/terminal/futures/hedge/link-words';
import { useMarkets } from '@/terminal/predict/useShelf';
import { DEPTH } from './depth-words';
import { HERO, heroCoin, readySentences, type Sentence } from './sentences';
import { MARKET } from './words';
import h from './home.module.css';

const onShelf = (id: ShelfId) => shelfOn(id);

/** Where «Find new coins» opens: the Scout once its screen stands, the market's new coins before it. */
const scoutTarget = () => (scoutReady() ? SCOUT_AGENT : NEW_COINS);

/**
 * The agent's panel at the top of the Market (the navigator, macket 17.11): what Ryntra is in one
 * sentence — «Say what to do. Your agent does the rest.» — the agent's field with the screen's one amber «Say», three
 * ready sentences in one tap, and one line on the money: the budget is the person's, a stop at any moment,
 * the keys stay theirs. It is the screen's one panel of action, with the brand's cut corner.
 *
 * A sentence goes to the agent's line of the terminal (`useSay`): its shelf opens with the card; the wallet is asked for
 * there, once the person has decided. Each ready sentence stands only when a shelf that is on takes it.
 *
 * Where it stands: on a desk, at the top of the Market (`place="market"`); on a phone, on the
 * Agent's own screen (`place="agent"`) — the phone's Market opens on its tiles, and the agent stands in one place only.
 * Both are drawn and the width picks one, so the first paint never jumps.
 */
export function HomeHero({ towers, place = 'market' }: { towers: readonly Tower[]; place?: 'market' | 'agent' }) {
  const w = useWords(DEPTH);
  const m = useWords(MARKET);
  const say = useSay();
  // The agent reading a sentence through the model, or its «Уточни: …» — in place of the line on the money.
  const note = useAskNote();
  // The line's own answer («what can you do», «earn on SOL»): a line and ready sentences, by the field.
  const answer = useAsk((st) => st.answer);
  // On a desk the ready sentences stand right by it: «what can you do» is its line alone there (`ready`).
  const told = (className: string, ready = false) => (answer && !note ? <AskAnswer className={className} ready={ready} /> : null);
  // A phone's field is too narrow for the whole example: it asks the short question, the sentences stand under it.
  const narrow = useNarrow();
  const titleId = useId();
  const [text, setText] = useState('');
  const [missed, setMissed] = useState(false);
  // A link's sentence that does not open a screen by itself (a transfer, a question): it stands here for the person to read
  // and say — the header's line is hidden on this page, and a phone has none at all: the field shown takes it.
  const left = useLinkLeft((st) => st.left);
  useEffect(() => {
    if (!left || window.matchMedia(NARROW).matches !== (place === 'agent')) return;
    const said = takeLinkLeft();
    if (said) setText(said);
  }, [left, place]);
  const book = useMemo(() => bookOf(towers), [towers]);
  const named = useRef<string | null>(null);
  // «Long SOL with a floor», last, while the Futures shelf is on — and only once the markets, read once, show one of
  // Ryntra's own on SOL standing for the floor now: nothing is held for it, so the sentences before it never move.
  const floorWords = useWords(SAY_FLOOR);
  const futuresOn = onShelf('futures');
  const shelf = useMarkets(futuresOn ? '' : null, null);
  const solMark = towers.find((tower) => tower.symbol.toUpperCase() === 'SOL')?.price ?? null;
  const floorText = floorWords.sentence('SOL');
  const floorRows = shelf.value?.markets ?? null;
  const floorReady = futuresOn && floorRows !== null && Boolean(perpRow(floorText, onShelf)?.perp?.floor) && floorOpen(floorRows, 'SOL', 'long', solMark !== null && solMark > 0 ? solMark : null, Date.now());
  const sentences = useMemo(() => {
    const gates = engineGates();
    const offered = agentCoins(book, 8);
    const traded = offered.find((coin) => coin.symbol === named.current) ?? heroCoin(offered);
    if (traded) named.current = traded.symbol;
    // No sum in an example — the budget is the person's, chosen in the agent's card.
    // «Find new coins» opens the Scout once its screen stands; before it, the market's new coins.
    const candidates: Sentence[] = [...(onShelf(scoutTarget().shelf) ? [{ id: 'scout' as const, text: m.sayScout }] : []), ...(traded ? [{ id: 'tradeDaily' as const, text: m.sayTradeDaily(traded.symbol) }] : []), { id: 'launch', text: m.sayLaunch }, { id: 'earn', text: m.sayEarn('SOL') }, ...(floorReady ? [{ id: 'floor' as const, text: floorText }] : [])];
    return readySentences(candidates, (said) => askRows(said, book, { subject: null }, onShelf, gates)[0]?.command.kind ?? null, HERO.length + (floorReady ? 1 : 0));
  }, [book, m, floorReady, floorText]);
  const example = sentences.find((s) => s.id === 'tradeDaily')?.text ?? sentences[0]?.text ?? null;

  // A ready sentence goes to the agent's line; «Find new coins» opens the agent that finds them, the Scout, at once — or,
  // before its screen stands, the market's new coins: never a card filled with what the terminal cannot run.
  const tap = (sentence: Sentence) => {
    funnelSay('agent_hint');
    if (say(sentence.text, sentence.id === 'scout' ? (scoutReady() ? scoutRow(sentence.text) : newCoinsRow(sentence.text)) : undefined)) funnelSay('agent_said');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const said = text.trim();
    if (!said) return;
    funnelSay('agent_hint');
    if (say(said)) {
      funnelSay('agent_said');
      setMissed(false);
    } else setMissed(true);
  };

  /* The agent's field and its amber «Say», in the panel. */
  const ask = () => (
    <form className={h.ask} onSubmit={submit} data-missed={missed ? '' : undefined} aria-labelledby={titleId}>
      <span className={h.askBox}>
        <Icon name="agents" className={h.askMark} />
        <input
          className={h.askField}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setMissed(false);
            clearClarify();
            clearAnswer();
          }}
          placeholder={example && !narrow ? w.homeAsk(example) : w.homeAskShort}
          aria-label={w.homeAskShort}
          enterKeyHint="go"
          autoComplete="off"
        />
        <Voice put={(said) => (setText(said), setMissed(false))} />
      </span>
      <button type="submit" className={h.askGo}>
        {w.homeSay}
        <Icon name="arrow" size="s" />
      </button>
    </form>
  );

  return (
    <>
      <Panel tone="hi" pad="none" className={cx(h.hero, place === 'market' ? h.onMarket : h.onAgent)} label={w.homeTitle1}>
        {/* `hero` on the Market: the desk's header steps its line aside for it (shell.module.css). */}
        <div className={h.inner} data-terminal={place === 'market' ? 'hero' : 'agent-hero'}>
          {/* The promise is not the page's heading: «Market» stays its one h1. */}
          <p id={titleId} className={h.title}>
            <span>{w.homeTitle1}</span> <span className={h.titleSoft}>{w.homeTitle2}</span>
          </p>
          {ask()}
          <div className={h.under}>
            {sentences.length ? (
              <div className={h.says}>
                {sentences.map((sentence) => (
                  <button key={sentence.id} type="button" className={h.say} data-say={sentence.id} onClick={() => tap(sentence)}>
                    <Icon name="agents" size="s" />
                    <span>{sentence.text}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {/* The agent's answer (reading, «Clarify: …») in its own line of plain size, in the edge's place. */}
            {note ? <AskNote note={note} className={h.note} /> : told(h.answer, true)}
            <p className={h.safe} data-hero-limit="" data-under-note={note ? '' : undefined}>
              <Shield />
              <span>
                {m.heroLimit.split(' · ').map((part, at) => (
                  <Fragment key={part}>
                    {at ? ' ' : null}
                    {/* A line breaks only before a «·», never after one; the short parts never break inside. */}
                    <span className={at ? h.part : undefined}>
                      {at ? <span className={h.dot}>·{'\u00a0'}</span> : null}
                      {part}
                    </span>
                  </Fragment>
                ))}
              </span>
            </p>
          </div>
        </div>
      </Panel>
    </>
  );
}

/** The agent's answer to what was said — reading it, or «Clarify: …» — in one calm line. */
function AskNote({ note, className }: { note: string; className: string }) {
  return (
    <p className={className} role="status" aria-live="polite" data-say-note="">
      <Icon name="agents" size="s" />
      {note}
    </p>
  );
}

const Shield = () => (
  <svg className={h.shield} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3l7 3v5.5c0 4.4-3 8.2-7 9.5-4-1.3-7-5.1-7-9.5V6zM9 12l2 2 4-4" />
  </svg>
);
