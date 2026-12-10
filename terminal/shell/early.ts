/**
 * A screen's first reads, asked by the page itself. A screen reads its data from the browser once its code has
 * come and run — on a phone with a slow processor and network that was the 7th–15th second, though the page had come in
 * half a second. The page now carries a few lines that ask for the screen's first reads at once, while the code is still
 * coming; when the screen's own read asks for the same address, it takes that answer instead of asking again.
 *
 * Only plain reads (GET) the same for everyone: no wallet, no key, nothing the person typed. An answer is handed once, to
 * the first read of its address within `EARLY_FRESH_MS`; a later read, or one after that, goes to the network as
 * before. An early read that failed hands nothing: the screen's read asks itself. The early reads go at the scripts' own
 * (low) priority, so the stylesheets the first frame waits for come first. Nothing else of the page's requests is
 * touched — the router's, the wallet's and every write go on as they were.
 *
 * Pure, no imports: the pages render the script on the server (`EarlyReads.tsx`), `node --test` reads it here.
 */

/** How long an early answer waits for the screen's own read of the same address. */
export const EARLY_FRESH_MS = 20_000;

/** The early reads a page may ask for: the engine's own addresses, nothing else. */
export function earlyAddress(url: string): boolean {
  return url.startsWith('/api/') && !url.includes('..') && url.length <= 400 && !/[\s"'<>\\]/.test(url);
}

/**
 * The page's lines: ask for `urls` now, and hand each answer to the screen's first read of the same address. The
 * addresses go in as JSON with `<` escaped, so no address can close the script.
 */
export function earlyScript(urls: readonly string[]): string {
  const asked = [...new Set(urls.filter(earlyAddress))];
  if (!asked.length) return '';
  const list = JSON.stringify(asked).replace(/</g, '\\u003c');
  return `(function(u){try{var w=window,o=location.origin,E=w.__ryntraEarly||(w.__ryntraEarly={}),t=Date.now();u.forEach(function(x){if(!E[x])E[x]={t:t,p:fetch(x,{credentials:"same-origin",priority:"low",headers:{accept:"application/json"}}).catch(function(){return null})}});if(w.__ryntraEarlyOn)return;w.__ryntraEarlyOn=1;var f=w.fetch;w.fetch=function(i,n){try{var x=typeof i==="string"?i:i instanceof URL?i.href:i&&i.url,m=String((n&&n.method)||(i&&typeof i==="object"&&i.method)||"GET").toUpperCase();if(x&&x.indexOf(o)===0)x=x.slice(o.length);var e=x&&m==="GET"&&E[x];if(e){delete E[x];if(Date.now()-e.t<${EARLY_FRESH_MS})return e.p.then(function(r){return r&&r.ok?r:f.call(w,i,n)})}}catch(_){}return f.call(w,i,n)}}catch(_){}})(${list});`;
}

const SOL = 'So11111111111111111111111111111111111111112';
const q = encodeURIComponent;

/** The Market's (home page's) first reads: what changed, the Pulse's three feeds and the table's first lists. */
export function marketEarly(lang: 'en' | 'uk'): string[] {
  return [
    `/api/changed?locale=${lang === 'uk' ? 'uk' : 'en'}`,
    '/api/spot/pulse?feed=new&mode=meme',
    '/api/spot/pulse?feed=soon&mode=meme',
    '/api/spot/pulse?feed=dex&mode=meme',
    '/api/city/earn',
    '/api/v1/market/depth?list=trending&kind=all&window=1h',
    '/api/v1/market/depth?list=trending&kind=meme&window=1h',
    '/api/v1/market/depth?list=trending&kind=crypto&window=1h',
  ];
}

/** A coin's first reads: its market, its facts, its risk and its trades. */
export function coinEarly(mint: string): string[] {
  const m = q(mint);
  return [`/api/spot/market?mint=${m}`, `/api/spot/token?mint=${m}&part=overview`, `/api/spot/token?mint=${m}&part=risk`, `/api/spot/token?mint=${m}&part=trades`];
}

/** A futures market's first reads: the markets, its book and its funding. */
export function futuresEarly(symbol: string): string[] {
  const s = q(symbol.toUpperCase());
  return ['/api/solana/futures/markets', `/api/solana/futures/book?symbol=${s}`, `/api/solana/futures/funding?symbol=${s}`];
}

/** Earn's first reads: the pools and the piers. */
export const EARN_EARLY: readonly string[] = ['/api/city/earn', '/api/city/earn/piers', '/api/solana/earn', '/api/v1/earn/pools', '/api/pro/pools'];

/** Predictions' first reads: the calls, the judge's word and the shelf's numbers. */
export const PREDICT_EARLY: readonly string[] = ['/api/predictions/calls', '/api/predictions/pari/judge', '/api/predictions/shelf/numbers', '/api/predictions/numbers'];

/** Launch's first reads: the presets, the new coins and the markets launched. */
export const LAUNCH_EARLY: readonly string[] = [
  '/api/v1/launch/presets/sets?limit=24',
  '/api/v1/launch/presets',
  '/api/v1/launch/stock-pair',
  '/api/v1/market/depth?list=fresh&window=1h',
  '/api/spot/pulse?feed=new&mode=meme',
  '/api/spot/pulse?feed=soon&mode=meme',
  '/api/v1/launch/markets',
];

/** The agent's first reads: the table's lists its panels stand on. */
export const AGENT_EARLY: readonly string[] = [
  '/api/v1/market/depth?list=trending&kind=all&window=1h',
  '/api/v1/market/depth?list=trending&kind=meme&window=1h',
  '/api/v1/market/depth?list=trending&kind=crypto&window=1h',
];

export { SOL as EARLY_SOL };
