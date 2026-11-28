'use client';

import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
import { fallOf, type LaterCode } from './later-code';

export { laterCode, retryImport, type LaterCode } from './later-code';

/*
 * A part of the pool's desk whose code comes after the page's first: the ticket, the tables under the chart,
 * DLMM Pro's own trades, Earn's pick. Three things a part does that `next/dynamic` alone did not:
 *
 * - its code, once here — asked for as the page came alive (`warmDesk`), or come for another part of the same module —
 *   stands at once: no frame of a frame first (a lazy part shows its fallback once even when its code is here);
 * - a phone between two towers that drops its code: asked again twice, a moment apart (`retryImport`);
 * - its code still not here after that: its own frame says so with one quiet «Try again», where it stands — the pool's
 *   page stays (before, the page's error caught it and the whole pool fell). Anything else a part throws is the page's,
 *   as before.
 *
 * Each part where it stands has its own lazy part: one that fell on one pool's page never stands fallen on the next, and
 * a fall whose code came since stands the part again — never sent up to the page.
 */

export type LaterLook<F = never> = Readonly<{
  /** The part's frame while its code comes; `frame` — how the page says it will stand (the ticket: `TicketFrame`). */
  wait: (frame?: F) => ReactNode;
  /** The part's frame when its code did not come, with its one «Try again» — as tall as its wait. */
  fell: (again: () => void, frame?: F) => ReactNode;
}>;

/**
 * A part from a later module: `pick` names the component in it. The part takes its own props, and `frame` — how the page
 * says its frame should stand while its code comes (`look.wait`, `look.fell`).
 */
export function later<M, P extends object, F = never>(code: LaterCode<M>, pick: (module: M) => ComponentType<P>, look: LaterLook<F>): ComponentType<P & { frame?: F }> {
  const make = () => lazy(() => code.get().then((module) => ({ default: pick(module) })));
  function Part({ frame, ...props }: P & { frame?: F }) {
    // Decided once for the part where it stands: its code here, it stands at once; not yet, it keeps its frame until the
    // code comes. Never the one for the other later — the part would start over, whatever the person typed in it.
    const [Here] = useState<ComponentType<P> | null>(() => {
      const came = code.here();
      return came ? pick(came) : null;
    });
    // Its own lazy part, made where it stands — never one a part on another page made, that may have fallen there.
    const [Lazy, setLazy] = useState(() => (Here ? null : make()));
    const [turn, setTurn] = useState(0);
    const shown = props as P;
    if (Here) return <Here {...shown} />;
    if (!Lazy) return null;
    const again = () => {
      setLazy(() => make());
      setTurn((n) => n + 1);
    };
    return (
      <Fell key={turn} code={code} again={again} fell={() => look.fell(again, frame)} back={() => look.wait(frame)}>
        <Suspense fallback={look.wait(frame)}>
          <Lazy {...shown} />
        </Suspense>
      </Fell>
    );
  }
  return Part;
}

type FellProps = Readonly<{ code: LaterCode<unknown>; again: () => void; fell: () => ReactNode; back: () => ReactNode; children: ReactNode }>;

/**
 * Catches a part whose code did not come: its frame and «Try again»; its code come since, the part again. Any other error
 * goes on to the page's (`fallOf`).
 */
class Fell extends Component<FellProps, { fallen: boolean; error: unknown }> {
  state = { fallen: false, error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { fallen: true, error };
  }

  componentDidMount() {
    this.standAgain();
  }

  componentDidUpdate() {
    this.standAgain();
  }

  /** A fall whose code came since: the part again, from a fresh lazy part. */
  private standAgain() {
    if (this.state.fallen && fallOf(this.props.code, this.state.error) === 'back') this.props.again();
  }

  render() {
    if (!this.state.fallen) return this.props.children;
    const fall = fallOf(this.props.code, this.state.error);
    if (fall === 'page') throw this.state.error;
    return fall === 'back' ? this.props.back() : this.props.fell();
  }
}
