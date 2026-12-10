'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { opensFromLink, SAY_PARAM, sentenceOfQuery } from '../../lib/mcp/say.ts';
import { modelWanted } from './ask-route.ts';
import { beginSentence } from './ask.ts';
import { useAskRows, useSay } from './say';
import { shelfHref, shelfOn } from './shelves.ts';
import { useLinkLeft } from './link-left';
import { NARROW } from './useNarrow';

/**
 * A sentence that came in a link — `ryntra.io/?say=trade 1 SOL a day`, the link another AI writes for the person through
 * Ryntra's MCP (`lib/mcp/**`) — said to the agent once, as the page opens, and taken out of the address.
 *
 * The line's own reading decides, as if the person had typed it: a reading a link may open (`lib/mcp/say.ts` — never a
 * transfer, never a question) that the line's rules read in full opens its screen filled, and the person signs there.
 * Anything else — a transfer, a question, a sentence only the model could place — stands in the agent's line for the
 * person to read and say themselves. No model is asked on a link's word, and nothing here signs.
 */
export { LINK_LEFT_MS, takeLinkLeft, useLinkLeft } from './link-left';

export function LinkSay() {
  const [said, setSaid] = useState<string | null>(null);
  const rows = useAskRows(said ?? '');
  const say = useSay();
  const router = useRouter();

  // Once, as the frame opens: the sentence out of the address, in place (the router follows the browser's own history),
  // so Back and a reload never say it again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(SAY_PARAM)) return;
    const sentence = sentenceOfQuery(url.search);
    url.searchParams.delete(SAY_PARAM);
    window.history.replaceState(window.history.state, '', url);
    if (sentence) setSaid(sentence);
  }, []);

  useEffect(() => {
    if (!said) return;
    setSaid(null);
    const first = rows[0] ?? null;
    if (first && opensFromLink(first.command.kind) && !modelWanted(said, first)) say(said, first);
    else {
      beginSentence(said);
      useLinkLeft.setState({ left: { said, at: Date.now() } });
      if (window.matchMedia(NARROW).matches && shelfOn('agents') && window.location.pathname !== shelfHref('agents', 'live')) router.push(shelfHref('agents', 'live'));
    }
  }, [said, rows, say, router]);

  return null;
}
