import { earlyScript } from './early';

/**
 * A screen's first reads, asked by the page as it arrives (`early.ts`): drawn on the server, run by the browser
 * while the screen's code is still coming. Nothing is drawn.
 */
export function EarlyReads({ urls }: { urls: readonly string[] }) {
  const script = earlyScript(urls);
  return script ? <script dangerouslySetInnerHTML={{ __html: script }} /> : null;
}
