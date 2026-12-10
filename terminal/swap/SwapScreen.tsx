'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { run } from '@/city/lib/command/run';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { flowLive } from '@/city/lib/money/flag';
import { useMoneyStore } from '@/city/lib/money/store';
import { choiceOf, useTrade, type CoinRef } from '@/city/lib/trade/store';
import { SOL, USDC, type PayAsset } from '@/city/lib/trade/tiles';
import { useWallet } from '@/city/lib/trade/wallet';
import { spotIcon } from '@/city/lib/search/rank';
import { readCoinFacts } from '@/city/lib/search/sources';
import { TICKET_OPEN, iconOf } from '@/terminal/coin/Ticket';
import { MONEY, payLogo } from '@/terminal/coin/staples';
import { bare } from '@/terminal/coin/parts';
import { logoChain } from '@/terminal/market/depth-view';
import { coinHref, shelfOn } from '@/terminal/shell/shelves';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { useMarket } from '@/terminal/shell/useMarket';
import { ActionBody, CoinLogo, Icon, Page, PageHead, Panel, Tabs, changeText, changeTone, priceText, usdText } from '@/terminal/ui';
import { RELAY_BRIDGE } from './bridge-words';
import { swapDoors, type Place } from './doors';
import { lookalikeOf } from '@/lib/world/text-safety/lookalike';
import { BRIDGE_PATH, FILL_LIFE_MS, SOL_REF, SWAP_PATH, addFill, sayTrade, showMoney, useSwapScreen } from './state';
import { amountOfLink, leaveOf, pairOfLink } from './swap-view';
import { Recent } from './Recent';
import { SwapTicket } from './SwapTicket';
import { useDepthCoins } from './useDepthCoins';
import { useLeave } from './useLeave';
import { SWAP } from './words';
import s from './swap.module.css';

/* The bridge comes with its tab: its other networks' wallets and routes (viem, Relay) were a third of the swap's
   first code, on a phone the seconds before the form could take a tap. A page opened on the bridge draws it on the
   server as before; a swap's page fetches it once the screen is idle, so the tab switches at once. */
const BridgeForm = dynamic(() => import('./BridgeForm').then((m) => m.BridgeForm));
const BridgeRoutes = dynamic(() => import('./BridgeRoutes').then((m) => m.BridgeRoutes));
const BridgeTransfers = dynamic(() => import('./BridgeTransfers').then((m) => m.BridgeTransfers));

/** The form's two tabs: a coin for a coin on Solana, or money between networks. */
export type TradeTab = 'swap' | 'bridge';

/**
 * The Swap screen: one form for a swap and a bridge, on the one
 * page every section shares: the tab's name at the head, the form's card at the top in the middle with its
 * two tabs — «Swap · Bridge» — at its top, switching in place, and under it what lives beside that tab: the pair's two
 * coins, the recent swaps and the market's coins; or the popular ways into Solana and the person's transfers. `/swap`
 * and `/bridge` open the same screen on their tab, and a switch writes the tab's own address without leaving the page.
 * A limit is the coin's own page (the spot), a transfer stands in the Portfolio; the chart is the coin's page too.
 *
 * Everything under it is the city's logic as it stands — the trade card (`city/lib/trade/**`) and the bridge's store
 * (`./bridge-store`). A sentence for the agent that leads here fills the form's own fields; the person confirms there.
 */
export function SwapScreen({ tab: start = 'swap' }: { tab?: TradeTab } = {}) {
  const w = useWords(SWAP);
  const wb = useWords(RELAY_BRIDGE);
  const leave = useLeave();
  const bridgeOpen = flowLive('bridge') || flowLive('deposit');
  const [tab, setShown] = useState<TradeTab>(start === 'bridge' && bridgeOpen ? 'bridge' : 'swap');
  // A switch stays on the page: the address becomes the tab's own, so a reload or a shared link opens it again.
  const setTab = useCallback((next: TradeTab) => {
    setShown(next);
    const path = next === 'bridge' ? BRIDGE_PATH : SWAP_PATH;
    if (window.location.pathname !== path) window.history.replaceState(null, '', path);
  }, []);
  // The bridge is a tab of this screen now: a door to it switches the tab; any other door leads on as before.
  const go = useCallback((place: Place) => (place === 'bridge' ? (bridgeOpen ? setTab('bridge') : undefined) : leave(place)), [bridgeOpen, leave, setTab]);
  const deposit = flowLive('deposit');
  // A sentence handed to this screen fills its own fields; nothing is ordered or signed.
  useAskHere((ask) => run(ask.command, swapDoors(Date.now, go)));
  useOldTab(go);
  useLinkPair();
  // The bridge's networks and the person's transfers are read while its tab stands open.
  useEffect(() => {
    if (tab !== 'bridge') return;
    let stop: (() => void) | null = null;
    let gone = false;
    void import('./bridge-store').then(({ loadChains, loadTransfers, startFollowing }) => {
      if (gone) return;
      void loadChains();
      loadTransfers();
      stop = startFollowing();
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [tab]);
  // The bridge's code, fetched once the swap has drawn and the browser is idle: the tab then switches without a wait.
  useEffect(() => {
    if (!bridgeOpen) return;
    const warm = () => void import('./BridgeForm').then(() => import('./BridgeTransfers')).then(() => import('./BridgeRoutes'));
    const idle = typeof window.requestIdleCallback === 'function';
    const id = idle ? window.requestIdleCallback(warm, { timeout: 8_000 }) : window.setTimeout(warm, 2_000);
    return () => (idle ? window.cancelIdleCallback(id) : window.clearTimeout(id));
  }, [bridgeOpen]);
  // No USDC to pay with: the bridge into Solana, a tab away.
  const topUp = deposit
    ? () => {
        showMoney('bridge', 'in');
        setTab('bridge');
      }
    : undefined;

  // «Recent» reads this wallet's own ledger: the money logic follows the wallet that is connected.
  const owner = useWallet((st) => st.connection?.address ?? null);
  useEffect(() => useMoneyStore.getState().follow(owner), [owner]);
  // What ends on this screen — a swap, or the top-up's bridge — shows in «Recent» at once.
  useEffect(() => {
    const read = () => void useMoneyStore.getState().readActivity();
    const offTrade = useTrade.subscribe((card, before) => {
      if (card.phase !== before.phase && (card.phase === 'done' || card.phase === 'failed')) read();
    });
    const offMoney = useMoneyStore.subscribe((now, before) => {
      if ((now.send.settled && !before.send.settled) || (now.bridge.receipt && !before.bridge.receipt)) read();
    });
    return () => {
      offTrade();
      offMoney();
    };
  }, []);

  const bridge = tab === 'bridge';
  const name = bridge ? wb.title : w.title;
  // Compact 500 px centered column (Type B): the form's card with «Swap · Bridge» integrated at its top, and directly
  // beneath it at the exact same 500 px width — the pair's two coins and recent swaps, or the bridge routes and transfers.
  return (
    <Page data-bridge-screen={bridge ? '' : undefined} data-trade-tab={tab}>
      <PageHead compact={bridgeOpen} title={name} />
      <ActionBody
        sideLabel={bridge ? wb.transfers : w.side}
        side={
          bridge ? (
            <>
              <BridgeRoutes />
              <BridgeTransfers />
            </>
          ) : (
            <>
              <Pair />
              {owner ? <Recent title={w.recent} edge /> : null}
            </>
          )
        }
      >
        <Panel tone="hi" pad="l" gap={16} edge label={name} className={s.card}>
          {bridgeOpen ? (
            <Tabs
              fill
              items={[
                { id: 'swap', label: w.title },
                { id: 'bridge', label: wb.title },
              ]}
              value={tab}
              onChange={setTab}
              label={w.tabs}
              className={s.formTabs}
            />
          ) : null}
          {bridge ? <BridgeForm /> : TICKET_OPEN ? <SwapTicket onTopUp={topUp} /> : null}
        </Panel>
      </ActionBody>
    </Page>
  );
}

/**
 * The old tabs' addresses: `/swap?tab=limit` and `/swap?tab=bridge` are led on by the page itself before
 * anything is drawn; `/swap?tab=send` opens the Portfolio's transfer from here, its panel being the Portfolio's own
 * state. Any other `tab` leaves the address as the plain swap's.
 */
function useOldTab(go: (place: Place) => void): void {
  const router = useRouter();
  useEffect(() => {
    const url = new URL(window.location.href);
    const tab = url.searchParams.get('tab');
    if (tab === null) return;
    const leave = leaveOf(tab);
    if (leave === 'send' && flowLive('send')) return go('send');
    if (leave === 'bridge' && (flowLive('bridge') || flowLive('deposit'))) return go('bridge');
    if (leave === 'coin' && shelfOn('market')) return router.replace(coinHref(SOL.mint, 'live'));
    url.searchParams.delete('tab');
    window.history.replaceState(null, '', url);
  }, [go, router]);
}

/** A coin a link names, as the screen opens on it: SOL, USDC and USDT by heart, any other coin as the engine names it. */
async function coinOfMint(mint: string): Promise<CoinRef | null> {
  if (mint === SOL.mint) return SOL_REF;
  const money = MONEY.find((asset) => asset.mint === mint);
  if (money) return { id: mint, symbol: money.symbol, name: money.name ?? money.symbol, icon: payLogo(money) };
  const facts = await readCoinFacts(mint);
  // A coin whose ticker passes for a known coin's on another mint is not opened by a link: the search would not offer it.
  if (!facts || lookalikeOf(facts.symbol, mint)) return null;
  return { id: mint, symbol: facts.symbol, name: facts.name, icon: facts.icon };
}

/**
 * The pair a link names: `/swap?from=USDC&to=<mint>` opens the form on it — through the screen's own
 * fill, as a sentence for the agent would; nothing is ordered. A coin that pays beyond SOL and USDC is picked once the
 * card stands on the pair's coin. A link that names no pair leaves the form as it was.
 */
function useLinkPair(): void {
  useEffect(() => {
    const url = new URL(window.location.href);
    const pair = pairOfLink(url.searchParams.get('from'), url.searchParams.get('to'));
    if (!pair) return;
    let live = true;
    let off: (() => void) | null = null;
    let expire: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      const [coin, counter] = await Promise.all([coinOfMint(pair.subject), pair.counter ? coinOfMint(pair.counter) : Promise.resolve(null)]);
      if (!live || !coin) return;
      sayTrade(coin, pair.side, Date.now());
      // The amount a prepared link names, of the coin that goes — written with the rest of the fill.
      const amount = amountOfLink(url.searchParams.get('amount'), pair);
      if (amount) addFill({ amount });
      if (!counter) return;
      if (counter.id === SOL.mint || counter.id === USDC.mint) return addFill({ pay: counter.id === SOL.mint ? 'SOL' : 'USDC' });
      const asset: PayAsset = { mint: counter.id, symbol: bare(counter.symbol), decimals: MONEY.find((money) => money.mint === counter.id)?.decimals ?? null, name: counter.name, icon: counter.icon };
      let done = false;
      const put = () => {
        if (done) return true;
        const card = useTrade.getState();
        if (!card.open || card.view !== 'swap' || card.tower?.mint !== coin.id || card.phase !== 'idle') return false;
        done = true;
        card.pickCoin(asset);
        return true;
      };
      if (put()) return;
      off = useTrade.subscribe(() => {
        if (put()) off?.();
      });
      // The coin that pays waits for the card a minute at most, as a sentence's fill does.
      expire = setTimeout(() => off?.(), FILL_LIFE_MS);
    })();
    return () => {
      live = false;
      off?.();
      if (expire) clearTimeout(expire);
    };
  }, []);
}

/** The form's two coins as it stands now: what pays and what comes. */
function usePair(): readonly string[] {
  const subject = useSwapScreen((st) => st.subject);
  const tower = useTrade((st) => (st.view === 'swap' ? st.tower : null));
  const side = useTrade((st) => st.side);
  const pay = useTrade((st) => st.pay);
  const other = useTrade((st) => st.other);
  const holdings = useWallet((st) => st.holdings);
  return useMemo(() => {
    const coin = tower ?? { mint: subject.id, symbol: subject.symbol, name: subject.name, icon: subject.icon };
    const counter: PayAsset = choiceOf(coin, side, holdings, { pay, typed: '', other }).pay;
    const pair = side === 'buy' ? [counter.mint, coin.mint] : [coin.mint, counter.mint];
    return pair[0] === pair[1] ? [coin.mint] : pair;
  }, [tower, subject, side, pay, other, holdings]);
}

/**
 * One tile of the pair: the coin, its price and the day's move, and under them what a swap of it rests on — its market
 * cap, its liquidity and the day's volume — all as the engine read them; a figure it did not read is «—».
 */
type PairTile = Readonly<{ mint: string; symbol: string; name: string; logo: string | null; price: number; change: number | null; mcap: number | null; liquidity: number | null; volume: number | null }>;

/** A figure the engine read, or none: a zero or a missing one is never drawn as a fact. */
const factOf = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/**
 * Beside the form: the pair's two coins, whatever the pair — the logo, the price and the day's move, and the three facts
 * a swap of it rests on (market cap, liquidity, the day's volume; eyes pass 20.11, №18: two small tiles over an empty
 * column), a tap away from the coin's own page (the spot), where its chart and its limit are. The figures are the
 * engine's market read by mint (`/api/v1/market/depth`), the city's towers until it answers. A coin nobody priced has no
 * tile.
 */
function Pair() {
  const w = useWords(SWAP);
  const lang = useLang();
  const towers = useMarket().towers;
  const pair = usePair();
  const depth = useDepthCoins(pair, true);
  const byMint = useMemo(() => new Map(towers.map((tower) => [tower.id, tower])), [towers]);
  const tiles = pair.flatMap((mint): PairTile[] => {
    const coin = depth.get(mint);
    if (coin && coin.price !== null) {
      const symbol = bare(coin.symbol);
      return [
        {
          mint,
          symbol,
          name: mint === SOL.mint ? 'Solana' : coin.name,
          logo: logoOf(mint, spotIcon(mint, coin.icon)),
          price: coin.price,
          change: coin.stats['24h']?.change ?? null,
          mcap: factOf(coin.mcap),
          liquidity: factOf(coin.liquidity),
          volume: factOf(coin.stats['24h']?.volume),
        },
      ];
    }
    const tower = byMint.get(mint);
    if (!tower || tower.unread?.includes('price')) return [];
    const figure = (key: 'mcap' | 'liquidity' | 'volume24h') => (tower.unread?.includes(key) ? null : factOf(tower[key]));
    return [
      {
        mint,
        symbol: bare(tower.symbol),
        name: mint === SOL.mint ? 'Solana' : tower.name,
        logo: logoOf(mint, spotIcon(mint, tower.icon)),
        price: tower.price,
        change: tower.unread?.includes('change24h') ? null : tower.change24h,
        mcap: figure('mcap'),
        liquidity: figure('liquidity'),
        volume: figure('volume24h'),
      },
    ];
  });
  if (!tiles.length) return null;
  return (
    <div className={s.tiles} data-side="">
      {tiles.map((tile) => (
        <Link key={tile.mint} href={coinHref(tile.mint, 'live')} className={s.tile} aria-label={w.openCoin(tile.symbol)} data-swap-pair={tile.symbol}>
          <CoinLogo {...logoChain(tile.mint, tile.logo, tile.logo)} symbol={tile.symbol} size="m" />
          <span className={s.tileName}>
            <b>
              {tile.symbol}
              <Icon name="arrow" size="s" className={s.tileGo} />
            </b>
            <span>{tile.name}</span>
          </span>
          <span className={s.tileFigures}>
            <b>{priceText(tile.price, lang)}</b>
            {tile.change === null ? null : (
              <span data-tone={changeTone(tile.change)}>
                {changeText(tile.change, lang)} <i>{w.day}</i>
              </span>
            )}
          </span>
          <span className={s.tileFacts}>
            {(
              [
                [w.mcap, tile.mcap],
                [w.liquidity, tile.liquidity],
                [w.volume, tile.volume],
              ] as const
            ).map(([label, value]) => (
              <span key={label} className={s.tileFact}>
                <i>{label}</i>
                <b>{value === null ? '—' : usdText(value, lang)}</b>
              </span>
            ))}
          </span>
        </Link>
      ))}
    </div>
  );
}

/** A coin's logo: USDC its own; any other the engine's picture through the logo proxy. */
function logoOf(mint: string, proxied: string | null): string | null {
  return mint === USDC.mint ? iconOf(USDC) : proxied;
}
