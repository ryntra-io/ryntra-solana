import { funnelSay, watchFunnel } from '@/city/lib/crew/funnel-watch';
import { useWallet } from '@/city/lib/trade/wallet';
import { SHELVES } from './shelves';

/**
 * The first action's funnel in the terminal: the same moments, counted the same way, now that the
 * terminal is the first screen. The frame says its first screen and its first frame drawn; the city's own watcher
 * (`city/lib/crew/funnel-watch.ts`) says the wallet connected, the sign-in, the agent's budget signed and a trade signed
 * and landed — the terminal's screens move the same stores. The agent's line says its own moments (`AgentLine.tsx`), the
 * Agents screen its card (`terminal/agents/NewAgent.tsx`). Nothing here reads an address or an amount. Returns the undo.
 */
export function startFunnel(): () => void {
  let frame1: number | null = null;
  let frame2: number | null = null;
  let started = false;
  const startVisible = () => {
    if (started) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    started = true;
    funnelSay('agent_home');
    // Double-rAF confirms the browser actually painted a visible frame.
    frame1 = requestAnimationFrame(() => {
      frame1 = null;
      frame2 = requestAnimationFrame(() => {
        frame2 = null;
        funnelSay('agent_drawn');
      });
    });
  };
  const onVisible = () => startVisible();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  startVisible();
  const stop = watchFunnel();
  // A wallet connected on the Agents screen is the wallet the agent's card waits for.
  const wallet = useWallet.subscribe((st, before) => {
    if (st.connection && !before.connection && location.pathname.startsWith(SHELVES.agents.path)) funnelSay('agent_wallet');
  });
  return () => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    if (frame1 !== null) cancelAnimationFrame(frame1);
    if (frame2 !== null) cancelAnimationFrame(frame2);
    stop();
    wallet();
  };
}
