'use client';

import { useEffect, useLayoutEffect, useMemo } from 'react';
import { BOOK_MS } from '@/city/lib/exchange/depth';
import { EXCHANGE_EXIT, setClosingOnly, setWalletMargin } from '@/city/lib/exchange/flag';
import { figuresKeyOf } from '@/city/lib/exchange/ticket';
import { BUSY, setExchangeEnv, ticketView, useExchange } from '@/city/lib/exchange/store';
import { startWallets, useWallet } from '@/city/lib/trade/wallet';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { useGuard } from './guard-store';
import { keyOpensFor, useDelegate } from './delegate-store';

/** How often each read runs while the screen is in view — the Exchange window's own beats (`ExchangeLayer.tsx`). */
const MARKETS_MS = 4_000;
const FUNDING_MS = 60_000;
const ACCOUNT_MS = 15_000;
const HISTORY_MS = 30_000;
/** The ticket asks the engine once the typing settles, and again while the question stands. */
const SETTLE_MS = 350;
const FIGURES_MS = 10_000;

const inView = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible';

function useEvery(on: boolean, ms: number, read: () => void): void {
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => {
      if (inView()) read();
    }, ms);
    return () => clearInterval(timer);
  }, [on, ms, read]);
}

const loadMarkets = () => {
  const exchange = useExchange.getState();
  void exchange.loadMarkets(true);
  if (exchange.funding.status === 'failed' && !exchange.funding.value) void exchange.loadFunding();
};
const loadFunding = () => void useExchange.getState().loadFunding();
/** Whether a wallet signs v1 bytes: only those hold margin, an order and its Guard in one transaction. */
const v1Of = (wallet: string): boolean => {
  try {
    return walletSignsV1(wallet);
  } catch {
    return false;
  }
};

/** The gates and the wallet's USDC with them: read again each minute, so margin from the wallet counts what it holds now. */
const GATES_MS = 60_000;
let gatesAt = 0;
const loadAccountAndGates = () => {
  const exchange = useExchange.getState();
  void exchange.loadAccount();
  if (exchange.orderStates === null || exchange.collateralStates === null || Date.now() - gatesAt > GATES_MS) {
    gatesAt = Date.now();
    void exchange.loadGates();
  }
};
const loadHistory = () => void useExchange.getState().loadHistory();
const loadBook = () => void useExchange.getState().loadBook();
const readFigures = () => {
  if (!BUSY.has(useExchange.getState().phase)) void useExchange.getState().readFigures();
};

/**
 * The Futures screen's reads, on the city Exchange's own store (`city/lib/exchange/store.ts`) as it is: it opens the
 * market named in the address (else the one last open, else SOL), follows the connected wallet, keeps Phoenix's markets,
 * the funding, the book, the account and — while its tab is on screen — the history recent, and asks the engine for the
 * ticket's figures once the typing settles. Everything signed is signed on the store's Review, by the person's wallet.
 */
export function useFutures(symbol: string | null, historyOn: boolean): void {
  const owner = useExchange((st) => st.owner);
  const open = useExchange((st) => st.symbol);
  const markets = useExchange((st) => st.markets);
  const draft = useExchange((st) => st.draft);
  const figures = useExchange((st) => st.figures);
  const maxFor = useExchange((st) => st.maxFor);
  const orderStates = useExchange((st) => st.orderStates);
  const collateralStates = useExchange((st) => st.collateralStates);
  const keyOpens = useDelegate((st) => keyOpensFor(st, owner));
  const walletV1 = useWallet((st) => (st.connection ? v1Of(st.connection.wallet) : false));
  const address = useWallet((st) => st.connection?.address ?? null);

  useEffect(() => startWallets(), []);
  // The Guard's switch as this browser keeps it, once for the whole screen (the ticket, the positions, the phone).
  useEffect(() => useGuard.getState().hydrate(), []);
  useEffect(() => setExchangeEnv({ refreshHoldings: (delays) => useWallet.getState().refreshHoldings(delays) }), []);
  // The city keeps closing out only: the screen gives its mode back when it goes.
  useLayoutEffect(() => {
    setClosingOnly(false);
    return () => setClosingOnly(EXCHANGE_EXIT);
  }, []);
  // While it stands, an order brings its margin from the wallet in its own signature — for a wallet that signs
  // v1 bytes: legacy ones cannot hold the margin, an order and its Guard together, so they count the account's own only.
  useLayoutEffect(() => {
    setWalletMargin(walletV1);
    return () => setWalletMargin(false);
  }, [walletV1]);

  // The market of the address, or the one last open; a signature in the wallet holds the market in place.
  useEffect(() => {
    useExchange.getState().show(symbol);
    return () => useExchange.getState().hide();
  }, [symbol]);

  // The reads follow the wallet connected now: another wallet's account is never this one's.
  useEffect(() => useExchange.getState().follow(address), [address]);
  // Trades in one tap: this wallet's device key and whether the chain names it; nothing signs by it off screen.
  useEffect(() => {
    void useDelegate.getState().follow(address ?? null);
    return () => void useDelegate.getState().follow(null);
  }, [address]);
  useEffect(() => {
    if (owner) loadAccountAndGates();
  }, [owner]);

  useEvery(true, MARKETS_MS, loadMarkets);
  useEffect(() => {
    if (open) {
      loadFunding();
      loadBook();
    }
  }, [open]);
  useEvery(Boolean(open), FUNDING_MS, loadFunding);
  useEvery(Boolean(open), BOOK_MS, loadBook);
  useEvery(Boolean(owner), ACCOUNT_MS, loadAccountAndGates);

  const historyKind = useExchange((st) => st.historyKind);
  const reading = historyOn && Boolean(owner);
  useEffect(() => {
    if (reading) loadHistory();
  }, [reading, historyKind]);
  useEvery(reading, HISTORY_MS, loadHistory);

  // The ticket's question; the engine is asked once it settles, and again while it stands.
  const key = useMemo(() => {
    const view = ticketView({ symbol: open, markets, owner, draft, figures, maxFor, orderStates, collateralStates, keyOpens });
    return view.query ? figuresKeyOf(view.query) : null;
    // `walletV1` turns the wallet's margin on and off: the question changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, markets, owner, draft, figures, maxFor, orderStates, collateralStates, walletV1, keyOpens]);
  useEffect(() => {
    if (!key || useExchange.getState().figures?.key === key) return;
    const timer = setTimeout(readFigures, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  useEvery(Boolean(key), FIGURES_MS, readFigures);

  // Back to the tab after a while away: the markets and the account at once, not at the next beat.
  useEffect(() => {
    const back = () => {
      if (!inView()) return;
      loadMarkets();
      if (useExchange.getState().owner) loadAccountAndGates();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
}
