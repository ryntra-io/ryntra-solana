'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { Action, Page, Panel, QuietLink, Title } from '@/terminal/ui';
import { BOUNDARY } from './words';
import b from './boundary.module.css';

/** Quiet token-only skeleton shown between terminal route transitions. */
export function TerminalLoading() {
  const w = useWords(BOUNDARY);
  return (
    <Page kind="desk">
      <div className={b.wrap} role="status" aria-busy="true" aria-label={w.loading}>
        <div className={b.bar} aria-hidden="true" />
        <div className={b.grid} aria-hidden="true">
          <div className={b.bone} />
          <div className={b.boneTall} />
        </div>
      </div>
    </Page>
  );
}

/** In-terminal error boundary keeping users inside the terminal frame with one clear action. */
export function TerminalError({ onRetry }: { onRetry: () => void }) {
  const w = useWords(BOUNDARY);
  return (
    <Page>
      <Panel tone="hi" pad="l" gap={16} edge label={w.errorTitle} className={b.errorBox}>
        <Title as="h1">{w.errorTitle}</Title>
        <p className={b.errorLine}>{w.errorLine}</p>
        <div className={b.actions}>
          <Action size="m" full={false} onClick={onRetry}>
            {w.retry}
          </Action>
          <QuietLink href="/" size="m">
            {w.toMarket}
          </QuietLink>
        </div>
      </Panel>
    </Page>
  );
}
