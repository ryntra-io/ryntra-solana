'use client';

import { useRouter } from 'next/navigation';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { run } from '@/city/lib/command/run';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { poolDoorHere, useLaunch } from '@/city/lib/launch/district';
import { dropHold, leaveHold } from '@/city/lib/launch/hold-fill';
import { usePool } from '@/city/lib/launch/pool';
import type { LaunchDraft } from '@/lib/launch/draft';
import type { Ask } from '@/terminal/shell/ask';
import { shelfHref, shelfOn } from '@/terminal/shell/shelves';
import { useTabInAddress } from '@/terminal/shell/address';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { useMarket } from '@/terminal/shell/useMarket';
import { SHELF_WORDS } from '@/terminal/shell/words';
import { ActionBody, Chip, Icon, Page, PageHead, Panel, Quiet, Tabs, cx } from '@/terminal/ui';
import { Act } from './Act';
import { launchDoors } from './doors';
import { EarlyMine } from './EarlyMine';
import { Form } from './Form';
import { fillOf, freshSkip, launchCommandOf } from './launch-view';
import { Glyph } from './glyphs';
import { FreshSolana, FreshTab, RyntraLaunches, ryntraShown, useFreshCoins, useRyntraLaunches } from './Lists';
import { FreshMini, FreshPanel, MinePanel, Preview } from './Side';
import { useLaunchModel, type LaunchModel } from './useLaunchModel';
import { LAUNCH_SCREEN } from './words';
import l from './launch.module.css';

type Tab = 'new' | 'mine' | 'fresh';
const TABS: readonly Tab[] = ['new', 'mine', 'fresh'];

/**
 * The Launch screen, a launchpad: the two ready formats, then the new coin: its picture large, its name and ticker, a line about it and its links, for a pool
 * when trading opens, the launch's price and the creator's share in one row and one action. Beside it, the coin as people
 * will see it and the coins new on the market. Underneath is the city's launch as it is: its store, its engine's routes,
 * its two flows and the creator's wallet. «Launch me a token» said to the agent — in the header's line, on every screen —
 * fills the form here; the screen draws no second line of its own (EYES-2 №21). The wallet opens only from the screen's
 * own button.
 */
export function LaunchScreen({ convictionOpen }: { convictionOpen?: boolean } = {}) {
  // One terminal: a desk shows the whole screen, a phone its own narrow one.
  const phone = useNarrow();
  const desk = !phone;
  const m = useLaunchModel();
  const w = useWords(LAUNCH_SCREEN);
  const shelves = useWords(SHELF_WORDS);
  const lang = useLang();
  const router = useRouter();
  const towers = useMarket().towers;
  const [tab, setTab] = useState<Tab>('new');
  // The menu leads to a tab: `/launch?tab=mine`; every turn of the tabs is written back.
  useTabInAddress(tab, setTab, TABS, 'new');
  const [byAgent, setByAgent] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [ideaState, setIdeaState] = useState<Readonly<{ idea: string; variant: number }> | null>(null);
  const draftAbort = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const status = useLaunch((st) => st.status);

  // A sentence for this screen, from the header's line or an agent's «Hire»: it waits until the engine named its
  // presets — whether the pool's door is open is read from them — and then fills the form, never a launch under way.
  const [waiting, setWaiting] = useState<Ask | null>(null);
  useAskHere((ask) => setWaiting(ask));
  const market = useRef(towers);
  market.current = towers;
  const model = useRef(m);
  model.current = m;
  // The draft as the agent's sentence left it: its mark stays until the person changes the form themselves.
  const filled = useRef<Readonly<{ name: string; symbol: string }> | null>(null);
  // Snapshot of name/symbol at the instant an AI draft begins so «Try another» (non-empty form) never self-aborts,
  // while manual typing immediately cancels the in-flight draft.
  const draftBaseline = useRef<Readonly<{ name: string; symbol: string }> | null>(null);

  const runIdeaDraft = useCallback(
    async (idea: string, variant: number) => {
      draftAbort.current?.abort();
      const controller = new AbortController();
      draftAbort.current = controller;
      const snap = useLaunch.getState().draft;
      draftBaseline.current = { name: snap.name, symbol: snap.symbol };
      setDrafting(true);
      setDraftNote(null);
      setByAgent(false);
      setIdeaState({ idea, variant });
      try {
        const res = await fetch('/api/launch/draft', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idea, lang, variant }),
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; draft?: LaunchDraft } | null;
        if (controller.signal.aborted) return;
        const drafted = body?.ok && body.draft ? body.draft : null;
        if (!drafted) {
          setDraftNote(w.draftFailed);
          nameRef.current?.focus({ preventScroll: true });
          return;
        }
        const launch = useLaunch.getState();
        const step = launch.phase?.step ?? null;
        const busyStep = step !== null && step !== 'done' && step !== 'pooled' && step !== 'opened' && step !== 'failed';
        if (model.current.pressing() || busyStep) return;
        // Clear any previous coin's picture when a reroll or new idea arrives without an image.
        launch.setDraft({
          name: drafted.name,
          symbol: drafted.symbol,
          picture: drafted.picture,
        });
        model.current.setAbout({ description: drafted.description });
        model.current.leave('description');
        filled.current = { name: drafted.name, symbol: drafted.symbol };
        draftBaseline.current = null;
        setByAgent(true);
      } catch {
        if (!controller.signal.aborted) {
          setDraftNote(w.draftFailed);
          nameRef.current?.focus({ preventScroll: true });
        }
      } finally {
        if (draftAbort.current === controller) {
          draftBaseline.current = null;
          setDrafting(false);
        }
      }
    },
    [lang, w.draftFailed],
  );

  useEffect(() => () => draftAbort.current?.abort(), []);

  useEffect(() => {
    if (!waiting || status === 'reading') return;
    setWaiting(null);
    const poolOpen = poolDoorHere();
    // A conceptual sentence («Запусти токен про кота-космонавта») drafts name, ticker, description and
    // picture via `/api/launch/draft` while preserving any pool or Conviction hold terms from the sentence.
    if (waiting.intent?.kind === 'launchIdea') {
      setTab('new');
      const launch = useLaunch.getState();
      const step = launch.phase?.step ?? null;
      const busyStep = step !== null && step !== 'done' && step !== 'pooled' && step !== 'opened' && step !== 'failed';
      if (model.current.pressing() || busyStep) return;
      if (step === 'done' || step === 'pooled' || step === 'opened' || step === 'failed') model.current.another();
      else model.current.forget();
      launch.setDraft({ name: '', symbol: '', picture: null });
      model.current.setAbout({ description: '' });
      const command = launchCommandOf(waiting.said, waiting.command, market.current, poolOpen);
      run(
        command,
        launchDoors((draft) => {
          const fill = fillOf(draft, poolOpen, new Date());
          if (fill.pool) {
            usePool.getState().setChoice(fill.pool);
            launch.setEarly(null);
          }
          if (fill.hold) leaveHold(null, fill.hold);
          else dropHold();
        }),
      );
      void runIdeaDraft(waiting.intent.idea, 0);
      return;
    }
    draftAbort.current?.abort();
    draftBaseline.current = null;
    setDrafting(false);
    setDraftNote(null);
    setIdeaState(null);
    const command = launchCommandOf(waiting.said, waiting.command, market.current, poolOpen);
    run(
      command,
      launchDoors((draft) => {
        setTab('new');
        const launch = useLaunch.getState();
        const step = launch.phase?.step ?? null;
        // As the city's own door: a launch on its way — from the press on — or a stopped one keeps its form exactly as
        // it is; a stopped launch says what happened and holds its one way on (a pool's «Continue» among them).
        if (model.current.pressing() || (step !== null && step !== 'done' && step !== 'pooled')) return;
        // A coin that landed makes room for the next one.
        if (step === 'done' || step === 'pooled') model.current.another();
        else model.current.forget();
        const fill = fillOf(draft, poolOpen, new Date());
        if (fill.pool) {
          usePool.getState().setChoice(fill.pool);
          launch.setEarly(null);
        }
        const said = { ...(fill.symbol ? { symbol: fill.symbol } : {}), ...(fill.name ? { name: fill.name } : {}) };
        if (Object.keys(said).length) launch.setDraft(said);
        // «… and hold my coins above ×2 until summer» — the multiple and the lock left for the form's Conviction
        // switch, which turns itself on with them; a sentence without it lets an earlier one go.
        if (fill.hold) leaveHold(null, fill.hold);
        else dropHold();
        const now = useLaunch.getState().draft;
        filled.current = { name: now.name, symbol: now.symbol };
        // The mark says what is true: the agent filled the form only where its sentence named something.
        setByAgent(Boolean(fill.name || fill.symbol || fill.pool || fill.hold));
        if (!fill.name) nameRef.current?.focus({ preventScroll: true });
      }),
    );
  }, [waiting, status, runIdeaDraft]);

  const draft = useLaunch((st) => st.draft);
  useEffect(() => {
    const was = filled.current;
    const base = draftBaseline.current;
    if (drafting && base && (draft.name !== base.name || draft.symbol !== base.symbol)) {
      draftAbort.current?.abort();
      draftBaseline.current = null;
      setDrafting(false);
    }
    if (byAgent && was && (draft.name !== was.name || draft.symbol !== was.symbol)) setByAgent(false);
  }, [draft, byAgent, drafting]);

  const topUp = shelfOn('swap') ? () => router.push(shelfHref('swap', 'live')) : null;
  const newPicture = () => fileRef.current?.click();
  const edit = () => nameRef.current?.focus();
  const act = <Act m={m} onTopUp={topUp} onNewPicture={newPicture} onEdit={edit} />;

  const tabs = (
    <Tabs
      bare
      label={w.views}
      value={tab}
      onChange={setTab}
      items={[
        { id: 'new', label: w.newCoin },
        { id: 'mine', label: w.mine },
        { id: 'fresh', label: w.freshTab },
      ]}
    />
  );
  // The launch fee is said once, in the form's own row: the head marks only what changes the screen.
  const marks = [
    drafting ? <Chip key="drafting" tone="warn">{w.drafting}</Chip> : null,
    !drafting && byAgent ? <Chip key="agent" tone="warn">{w.byAgent}</Chip> : null,
    !drafting && byAgent && ideaState ? (
      <Quiet key="reroll" size="s" onClick={() => void runIdeaDraft(ideaState.idea, ideaState.variant + 1)}>
        {w.draftAgain}
      </Quiet>
    ) : null,
    m.network === 'solana:devnet' ? <Chip key="net">{w.testNet}</Chip> : null,
  ].filter(Boolean);
  // The side column: on a desk the coin as people will see it and the coins new on the market; on a phone the launches
  // on Ryntra and the new coins, under the form.
  // The market's new coins, read once for the side list and the tab alike.
  const coins = useFreshCoins();
  // The launches on Ryntra, read once: none Ryntra took down or launched as a test stands among the new coins, and on a
  // phone, where they are listed above the new coins, none of them is listed twice.
  const ryntra = useRyntraLaunches();
  const skip = useMemo(() => (ryntra === null ? null : freshSkip(ryntra, null)), [ryntra]);
  const skipBeside = useMemo(() => (ryntra === null ? null : freshSkip(ryntra, desk ? null : ryntraShown(ryntra))), [ryntra, desk]);
  const fresh = <FreshSolana m={m} coins={coins} skip={skipBeside} fallback={<FreshMini m={m} onAll={() => setTab('fresh')} />} />;
  // Right column of the 2-column Studio: live coin preview at the top (updating as the creator types) + fresh market coins beneath it.
  const side = desk ? (
    <>
      <Preview m={m} />
      {fresh}
    </>
  ) : (
    <>
      <RyntraLaunches m={m} rows={ryntra} />
      {fresh}
    </>
  );

  return (
    <Page kind="studio" data-launch-screen="" data-tab={tab}>
      <PageHead title={shelves.launch} tabs={tabs} mark={marks.length ? marks : null} />
      <div className={l.view} data-off={tab !== 'new' ? '' : undefined}>
        <ActionBody side={side}>
          <Formats m={m} />
          <Panel tone="hi" pad="l" gap={20} edge label={w.newCoin} className={l.coinPanel}>
            {/* The form's fields, as tall as they are; the one action under them stays in sight at the window's foot. */}
            <div className={l.coinFields}>
              {draftNote ? <p role="status" className={l.line}>{draftNote}</p> : null}
              <Form m={m} fileRef={fileRef} nameRef={nameRef} convictionOpen={convictionOpen} />
            </div>
            {act}
          </Panel>
        </ActionBody>
      </div>
      <div className={l.view} data-off={tab !== 'mine' ? '' : undefined}>
        <ActionBody>
          <EarlyMine m={m} shown={tab === 'mine'} />
          <MinePanel m={m} shown={tab === 'mine'} onResume={() => setTab('new')} />
        </ActionBody>
      </div>
      <div className={l.view} data-off={tab !== 'fresh' ? '' : undefined}>
        <ActionBody>
          <FreshTab m={m} coins={coins} skip={skip} fallback={<FreshPanel m={m} />} />
        </ActionBody>
      </div>
    </Page>
  );
}

/**
 * The ready formats as cards, the same on a desk and a phone: «Quick start» is the curve and trades at once;
 * «Own pool» — a Meteora DLMM Pro pool of its own, trading from the time picked, never «at once» — where the
 * pool's door is open (D-M4); «Your people first» — early access, the creator's people buying at one price before
 * everyone — where the engine names its bounds; «Paired with a stock» — a curve bought and sold for a stock — where the engine offers one. A tap sets the form below; nothing is built or signed.
 */
function Formats({ m }: { m: LaunchModel }) {
  const { w } = m;
  // Whether the pool's door opens is known once the engine's presets are read: where the deployment's switch is open the
  // cards hold their place meanwhile, quiet, so the form under them never jumps down (0.14 of a phone's screen).
  const switchOpen = usePool((st) => st.switchOpen);
  const reading = !m.poolOpen && m.status === 'reading' && switchOpen;
  const still = m.working || m.settled || m.halfWay || reading;
  if (!m.poolOpen && !m.earlyOpen && !m.stockOpen && !reading) return null;
  const cards: { id: 'curve' | 'pool' | 'early' | 'stock'; glyph: 'bolt' | 'pool' | 'people' | 'stock'; name: string; why: string; tag: string | null }[] = [
    { id: 'curve', glyph: 'bolt', name: w.fmtQuick, why: w.fmtQuickWhy, tag: null },
    // While the presets are read the pool's card holds its place; after, each door shows only where it is open.
    ...(m.poolOpen || reading ? [{ id: 'pool' as const, glyph: 'pool' as const, name: w.fmtPool, why: w.fmtPoolWhy, tag: w.fmtPoolTag }] : []),
    ...(m.earlyOpen && m.caps.length ? [{ id: 'early' as const, glyph: 'people' as const, name: w.fmtEarly, why: w.fmtEarlyWhy, tag: null }] : []),
    // A coin bought and sold for a stock — where the engine offers at least one stock here.
    ...(m.stockOpen ? [{ id: 'stock' as const, glyph: 'stock' as const, name: w.fmtStock, why: w.fmtStockWhy, tag: null }] : []),
  ];
  if (cards.length < 2) return null;
  return (
    <div className={l.formats} role="group" aria-label={w.formats} data-launch-format={m.format} data-count={cards.length}>
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          aria-pressed={m.format === card.id}
          className={cx(l.format)}
          disabled={still}
          onClick={() => !still && m.chooseFormat(card.id)}
          data-launch-ready={card.id === 'curve' ? 'quick' : card.id}
        >
          <span className={l.formatSign}>
            <Glyph name={card.glyph} />
          </span>
          <span className={l.formatWords}>
            <span className={l.formatName}>
              <b>{card.name}</b>
              {card.tag ? <span className={l.formatTag}>{card.tag}</span> : null}
            </span>
            <span>{card.why}</span>
          </span>
          <span className={l.formatCheck} aria-hidden="true">
            <Icon name="check" size="s" />
          </span>
        </button>
      ))}
    </div>
  );
}
