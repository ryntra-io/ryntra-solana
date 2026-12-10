import { HOME_ENGLISH_ONLY, HOME_TO_APP } from "./lib/site/home-to-app.ts";
import type { NextConfig } from "next";
import { ENABLED_LOCALE_CODES } from "./app/i18n/locales.ts";
import { CUSTOMER_REDIRECTS } from "./lib/product/customer-routing.ts";
import { treasuryNetworkFrom } from "./lib/solana/treasury/model.ts";
import { onPredictHost, predictHostRedirects } from "./lib/predictions/predict-host.ts";
import { seekerRelayCspSources } from "./lib/solana/seeker-connect.ts";
import { appHostRedirects, appHostRewrites, atBothAddresses, ON_APP_HOST, siteHostRedirects, SITE_ORIGIN } from "./lib/product/app-address.ts";
import { OLD_PREFIXES, oldAddressRedirects, shadowedByOldAddresses } from "./city/lib/open/old-addresses.ts";
import { awaitingSources } from "./city/lib/open/site-map.ts";
import { oldChapterRedirects, shadowedByChapters, throughChapters } from "./city/lib/docs/old-chapters.ts";
import { takenByTerminal } from "./terminal/shell/shelves.ts";
import { asTerminalHome, terminalHomeRedirects, terminalHomeRewrites } from "./terminal/shell/home.ts";
import { RETIRED_PAGE_REDIRECTS, retiredPage } from "./lib/site/retired-pages.ts";
import { withPureBigintBuffer } from "./lib/build/bigint-buffer.ts";
import { withBundleMap } from "./lib/build/bundle-map.ts";
import { proverKeyRewrites } from "./lib/privacy/prover-keys.ts";

/* The landing is a page again — English at `/`, Ukrainian at `/uk`. What stays of it is the language map of the
   home page:

   - `/en` → `/` and `/ua` → `/uk`, permanently: each is the same page under
     its one address, and the address decides the language (plan §4);
   - every other language the home page once answered in, and their aliases,
     → `/`, temporarily: those languages are paused, not gone;
   - here, in the config, and never as a `redirect()` in a page: a page's
     redirect answers 200 with a meta refresh on production, which a crawler
     and a link preview do not read as a redirect; and one hop each.
 */
export const LANDING_ADDRESSES = { en: "/", uk: "/uk" } as const;
export const HOME_LANGUAGE_ADDRESSES = [
  /* The languages the home page answered in (`app/[lang]`)… */
  ...ENABLED_LOCALE_CODES.map((code) => `/${code}`),
  /* …and the aliases that used to lead to one of them. */
  "/ua", "/pt", "/pt-br", "/pt-pt", "/zh-cn", "/zh-CN", "/zh-tw", "/zh-hk",
  "/ko-kr", "/ko-KR", "/ru-ru", "/es-es", "/es-419",
] as const;
/** The parked languages: every language address but English, Ukrainian and their own short forms. */
export const PARKED_LANGUAGE_ADDRESSES = HOME_LANGUAGE_ADDRESSES.filter((source) => !["/en", "/uk", "/ua"].includes(source));
/* ryntra.io's home page and its door into the app, and the Ukrainian home leading to the English one (`lib/site/home-to-app.ts`). */
export { HOME_ENGLISH_ONLY, HOME_TO_APP };
export const LANDING_REDIRECTS = [
  ...HOME_TO_APP,
  ...HOME_ENGLISH_ONLY,
  { source: "/en", destination: LANDING_ADDRESSES.en, permanent: true },
  { source: "/ua", destination: LANDING_ADDRESSES.uk, permanent: true },
  ...PARKED_LANGUAGE_ADDRESSES.map((source) => ({ source, destination: LANDING_ADDRESSES.en, permanent: false })),
  /* `/uk/app` once led to Home at its Ukrainian address: it is an old address of the cabinet now, and
     opens the city with the rest of them (`OLD_ADDRESS_REDIRECTS` below). */
];

/* The old interface is closed: every address of the cabinet, of its Solana workspace, of
   Mission Control and of the aliases that led into them opens the district or window of the city that does the same
   work, for good, in one hop — the table and its reasons are `city/lib/open/old-addresses.ts` and
   `docs/city/OLD-ADDRESSES.md`. On app.ryntra.io the cabinet's `/solana/…` addresses lead to the city on ryntra.io.
   A shelf of the terminal that is on takes its own short address back (`/swap`, `/earn` …, `terminal/shell/shelves.ts`);
   with the terminal's switch closed, or no shelf ready, every row stands as it is. With the switch open the terminal is
   the home page (`terminal/shell/home.ts`): every row leads to the terminal's section that does the same
   work, the city's own window where it has none, and the city itself stands at `/city`. */
export const OLD_ADDRESS_REDIRECTS = asTerminalHome(
  oldAddressRedirects({ condition: ON_APP_HOST[0]!, origin: SITE_ORIGIN }).filter((row) => !takenByTerminal(row)),
);

/* The terminal's own rows while it is the home page: `/market` → `/`, a coin's `/c/<mint>` → its screen, `/launches` →
   Launch. None with the switch closed. */
export const TERMINAL_HOME_REDIRECTS = terminalHomeRedirects();

/* The Vercel hosts that answer beside ryntra.io — the project's default
   domain, the team alias and every preview deployment. They stay reachable
   for review and rollback and are told, per response, that they are not the
   site. Next anchors a `has` value as `^…$`, so this is one regex for all of
   `*.vercel.app`. */
const DEPLOYMENT_HOSTS = ["(?<deployment>[a-z0-9-]+)\\.vercel\\.app"];

/* Security headers (defense-in-depth for a wallet-signing dapp). CSP notes:
   - 'unsafe-inline' scripts are required by Next's hydration payload + our tiny lang/theme
     boot scripts; the win here is blocking EXTERNAL script/frame/object sources, not inline.
   - dev needs 'unsafe-eval' (React Refresh); production build does not.
   - connect-src lists the only client-side upstreams: Arcus WS (demo terminal) and the
     Robinhood Chain RPC (balance reads + tx submit from the browser). Everything else goes
     through our own /api proxies ('self'). An origin no page the site shows reaches from the
     browser is not listed: a header that allows less is the safer one. */
const isDev = process.env.NODE_ENV === "development";
const SEEKER_RELAY = seekerRelayCspSources(process.env.NEXT_PUBLIC_SEEKER_RELAY_DOMAIN);
const CSP = [
  "default-src 'self'",
  /* `oauth.telegram.org` is Telegram Login: its library is loaded only when
     the Telegram door is open and the sheet shows the button, it opens the
     authorization in a popup on its own origin, and inside Telegram's in-app
     browser it fetches the result from that origin instead of a popup — hence
     the same host under connect-src. No frame, no other Telegram host.
     `'wasm-unsafe-eval'` lets the city compile WebAssembly and nothing else (no
     JavaScript eval): the skyline's Meshopt decoder and the guardian's model
     need it. */
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://oauth.telegram.org${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  /* `i.ytimg.com` is the embedded player's own poster host. It is requested
     only after a visitor presses play — measured: a fresh load of the video
     page makes zero off-origin requests — but CSP is document-wide, so without it the
     embed logs a blocked-image violation on a public page. An image CDN is a
     far narrower grant than the frame it belongs to. */
  "img-src 'self' data: blob: https://branding.arcus.xyz https://i.ytimg.com",
  /* `blob:` (here and in img-src) is the city's own moment of a trade (`city/lib/trade/moment.ts`): the clip and its
     still are recorded in this page and shown back from an object URL the page made itself. Without media-src the
     player falls back to `default-src 'self'`, refuses the blob, and the done card shows an empty dark box. A blob
     can only be made by a script this policy already runs; no remote media is allowed. */
  "media-src 'self' blob:",
  "font-src 'self' data:",
  /* `SEEKER_RELAY` is the Nostr relays Seeker Connect may carry its wallet session over: ciphertext only, end
     to end between this page and the phone's wallet. Primal's public relay (the default) and Solana Mobile's
     `relay.solanamobile.com` (the target, used once `NEXT_PUBLIC_SEEKER_RELAY_DOMAIN` names it), plus any other host
     the variable names (`lib/solana/seeker-connect.ts`), WebSocket only.
     `api.geckoterminal.com` is the chart's own source read from the person's browser, and only as a spare way
     (the lead's word of 19.11): the engine reads it from the platform's shared addresses and the source
     refused after about five calls a minute, so when the engine answers 429 with no bars held the page reads the same
     pool's bars itself — the pool's address and the interval, no cookie, no referrer (`city/lib/chart/direct.ts`).
     `api.jup.ag` is the «Predictions» shelf's one call from the person's browser: Jupiter builds a
     prediction order only for the asker's own region, so the person's browser asks for the unsigned bytes and hands
     them to the server, which checks and simulates them before any wallet sees them (`lib/predictions/shelf/**`). No
     key travels: the browser's call is keyless. */
  `connect-src 'self' https://api.arcus.xyz wss://api.arcus.xyz https://rpc.mainnet.chain.robinhood.com https://oauth.telegram.org https://api.geckoterminal.com https://api.jup.ag ${SEEKER_RELAY}${isDev ? " ws:" : ""}`,
  /* The only third-party frame this site embeds: a product film.
     `youtube-nocookie` rather than `youtube`, and the page renders a local
     poster with a play control instead of the iframe — so nothing is requested
     from Google until a visitor asks for the video. Without this directive the
     embed falls back to `default-src 'self'` and is blocked outright. */
  "frame-src https://www.youtube-nocookie.com",
  /* The city's score keeps its beat in a worker that Tone.js builds from a blob of its own code, so a
     background tab does not drift the music. A blob can only be made by a script this policy already runs; no
     remote worker is allowed. Without it the browser refuses the worker and logs the refusal on every home visit. */
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/* The AGG product lab is the one route
   that talks to the prediction-market aggregator from the browser: its SDK
   reads `api.agg.market`, its live orderbooks come over `ws.agg.market`, its
   event images are served from `assets.agg.market`, and its stylesheet pulls
   the Inter face and the uicons glyph font from two CDNs. None of that belongs
   in the site-wide policy — the lab is internal, gated behind the admin
   session and linked from nowhere — so the route carries its own policy, with
   the AGG origins added and nothing else widened. `lib/security-headers.test.mjs`
   pins both policies. */
const AGG_LAB_CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn-uicons.flaticon.com",
  "img-src 'self' data: blob: https://assets.agg.market",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn-uicons.flaticon.com",
  `connect-src 'self' https://api.agg.market wss://ws.agg.market${isDev ? " ws:" : ""}`,
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/* Predictions
   reads the aggregator through Ryntra's own routes — the browser never calls
   `api.agg.market` and never holds a provider token — but two things are the
   browser's by nature: the live order-book and trade feed over
   `ws.agg.market` (public data, the app id in the URL, no token) and the
   venues' event covers served from `assets.agg.market`. The customer route
   therefore carries the site policy with exactly those two origins added and
   nothing else widened; the REST origin stays out of every customer policy.
   One more origin, Cloudflare's `challenges.cloudflare.com`, for its script
   and its frame: when many people sign in at once the aggregator asks for its
   bot check (Turnstile) before a sign-in starts, and the check is Cloudflare's
   own box. The script is loaded only when that check is asked for.
   `lib/security-headers.test.mjs` pins it. */
const TURNSTILE = "https://challenges.cloudflare.com";
const PREDICTIONS_CSP = CSP.replace("img-src 'self' data:", "img-src 'self' data: https://assets.agg.market").replace("connect-src 'self'", "connect-src 'self' wss://ws.agg.market").replace("script-src 'self'", `script-src 'self' ${TURNSTILE}`).replace("frame-src", `frame-src ${TURNSTILE}`);

/* The landing (`/` and `/uk`) takes the site's policy: its market tape is
   Ryntra's own (`app/(home)/market-tape.tsx`, the core's
   sparkline on Solana's prices), so no third-party script, frame or image host
   is added for it. `lib/security-headers.test.mjs` pins it. */

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // no-referrer keeps token-bearing URLs (e.g. /beta?t=…) out of outbound Referer headers
  { key: "Referrer-Policy", value: "no-referrer" },
  /* The microphone is Ryntra's own (`self`) and no frame's: the question field's voice input — the
     browser's recognition and the recording heard on the server — is refused by the browser under `microphone=()`. */
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

/* predict.ryntra.io, an address of the Solana cabinet's Predictions section (`lib/predictions/predict-host.ts`). */
const PREDICT_HOST = onPredictHost();

const nextConfig: NextConfig = {
  devIndicators: false,
  reactStrictMode: true,
  /*
   * A clean production log: on the server `bigint-buffer` (under `@solana/spl-token`) resolves to its
   * pure-JavaScript entry, the code functions already ran, without the «Failed to load bindings» line it printed on
   * every cold start. Why this way and not another — `lib/build/bigint-buffer.ts`.
   */
  webpack: (config, { isServer }) => withBundleMap(withPureBigintBuffer(config, isServer), isServer),
  /*
   * Where the build lands, overridable for verification builds.
   *
   * A production build overwrites `.next`, and a dev server pointed at the same
   * directory answers 500 for everything afterwards until it is stopped, the
   * directory removed and dev started again. That has happened more than once,
   * and it costs more when two builds share the checkout: one of them runs
   * `npm run build` and the other's server dies without either knowing why.
   *
   * `RYNTRA_DIST_DIR=.next-verify npm run build` proves the build compiles
   * without touching the directory a running dev server is serving from.
   * Unset — which is every deploy — this is exactly the default.
   */
  distDir: process.env.RYNTRA_DIST_DIR || ".next",
  /*
   * Ryntra Private on mainnet (`lib/privacy/network.ts`): the private balance opens on mainnet only when the
   * build also holds the mainnet relay's Helius key. Pages are told the key's presence — "1" or "" — never its value;
   * the relay reads the key itself on the server at each call.
   */
  env: { RYNTRA_PRIVATE_MAINNET_KEY_SEEN: process.env.HELIUS_PRIVACY_MAINNET_API_KEY?.trim() ? "1" : "" },
  /*
   * A dev stand that reads a public chain node keeps its compiled routes:
   * by default the dev server drops all but a few, and a dropped route's
   * server modules load again with their caches empty — every view then
   * reads the chain cold and the node answers a burst with 429.
   * `RYNTRA_DEV_KEEP_ROUTES=1` (the Launch stand sets it) keeps them for an
   * hour. Only `next dev` reads this; a build and every deploy ignore it.
   */
  ...(process.env.RYNTRA_DEV_KEEP_ROUTES === "1" ? { onDemandEntries: { maxInactiveAge: 60 * 60 * 1000, pagesBufferLength: 100 } } : {}),
  /*
   * Every page's metadata in its `<head>`, for every reader — Next's own switch for turning its
   * streamed metadata off.
   *
   * Next streams the title, the description, the canonical and the
   * `hreflang` pair into the `<body>` for everyone but the crawlers it names
   * as unable to run a page. Measured on 2026-09-27: every page of ryntra.io
   * served them twenty kilobytes into the `<body>` — to Googlebot, which is
   * not on that list, and to a browser — and Lighthouse, which reads a
   * description and a canonical only from the `<head>` and no longer names
   * itself in its user agent, scored `/` and `/app` 92 for «no meta
   * description». Google, too, takes a canonical and an `hreflang` from the
   * `<head>`. The price is small: a page's metadata is read from a cookie or
   * the catalogue the server keeps warm, so the first byte waits milliseconds.
   */
  htmlLimitedBots: /.*/,
  /*
   * The type check `next build` runs after compiling, skipped only where a
   * separate step already ran it on the same tree. CI's `verify` job runs
   * `tsc --noEmit` and the whole lint; its `runtime-smoke` job builds the
   * same commit to serve it, on a runner of about 7 GB, and Next's type-check
   * worker inherits the build's 6 GB heap — two such processes there stopped
   * the build from outside (exit 143) or lost the runner. That job sets
   * `RYNTRA_BUILD_TYPES_CHECKED=1`; every other build, Vercel's among them,
   * checks the types as before. The compiled output is the same either way.
   */
  typescript: { ignoreBuildErrors: process.env.RYNTRA_BUILD_TYPES_CHECKED === "1" },
  /* The Solana Pay request of a private invoice builds the ring's deposit on the server with the very SDK
     bundle the page loads (`lib/privacy/sdk.server.ts`): it is read from the deployment's files, so the route carries it. */
  outputFileTracingIncludes: { "/api/v1/privacy/pay": ["./public/privacy/spr-0.9.0-alpha.mjs"] },
  /* The icon set is imported through its barrel in most client components, which
     pulls far more of the package into a route than the handful of glyphs it
     actually renders. Rewriting every import to a deep path would work too, but
     it is a rule nobody remembers on the next component; this makes the barrel
     import compile to the same thing. */
  experimental: {
    optimizePackageImports: ["@phosphor-icons/react"],
    /* Where webpack's compilers run, for CI's `runtime-smoke` only (`RYNTRA_BUILD_WORKER=1`). A custom `webpack` function
       above makes Next run the server, edge and client compilers one after another inside the build's own process, so
       the heap of each stays while the next one grows: on CI's runner of about 7 GB the build paged up to 3.6 GB to
       swap and spent minutes waiting on the disk. With the worker each compiler runs in a process of its own that
       exits when it is done; the function above is applied there the same way and the compiled output is the same.
       Every other build, Vercel's among them, keeps Next's default. */
    ...(process.env.RYNTRA_BUILD_WORKER === "1" ? { webpackBuildWorker: true } : {}),
    /* How the build merges stylesheets into files. The default («loose») merges a page's styles with other
       pages' to save requests, guessing their order: the terminal's pages carried 14–18 files and 76–98 KB (gzip) of
       styles before their first frame, much of it other screens' — and any new split of the code regrouped the whole
       site (a pool's ticket coming later made the grid's first frame wait for the ticket's styles). «strict» keeps the
       order styles are imported in and adds another page's styles only to a file under 30 KB: a terminal page's first
       frame waits for 53–83 KB, a few more files over the one connection. The city's view takes ≈7 KB more. */
    cssChunking: "strict",
  },
  async headers() {
    return [
      /* Every path of every host. */
      { source: "/:path*", headers: SECURITY_HEADERS },
      /* The lab's own policy, declared after the site-wide one so that for this
         route the later Content-Security-Policy value replaces the earlier;
         every other security header above stays as it is. */
      { source: "/preview/agg-lab", headers: [{ key: "Content-Security-Policy", value: AGG_LAB_CSP }] },
      { source: "/preview/agg-lab/:path*", headers: [{ key: "Content-Security-Policy", value: AGG_LAB_CSP }] },
      /* The customer Predictions surface: the site policy plus the live feed
         and the event covers, for this route and its markets only. */
      ...atBothAddresses("/app/predictions", [{ key: "Content-Security-Policy", value: PREDICTIONS_CSP }]),
      ...atBothAddresses("/app/predictions/:path*", [{ key: "Content-Security-Policy", value: PREDICTIONS_CSP }]),
      /* The old interface's addresses only redirect now; a crawler that still holds one drops it. */
      ...OLD_PREFIXES.flatMap((prefix) => [prefix, `${prefix}/:path*`]).map((source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] })),
      /* The site's public pages still drawn in the old interface, until the city takes each over at its own address: reachable, out of the sitemap, and out of the index (`city/lib/open/site-map.ts`). */
      ...awaitingSources().map((source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] })),
      /* predict.ryntra.io only leads into the section: nothing on it is
         a page to index. */
      { source: "/:path*", has: PREDICT_HOST, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      /* The deployment hosts answer the same pages as ryntra.io; a crawler
         that finds one of them must not index a second copy of the site.
         The canonical tag already points home — this is the same answer in
         a header, for the files the tag cannot carry. */
      ...DEPLOYMENT_HOSTS.map((value) => ({
        source: "/:path*",
        has: [{ type: "host" as const, value }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      })),
    ];
  },
  async redirects() {
    // Locale variants go directly to an active public locale. Hidden locales
    // return to English until their copy and browser QA are approved again.
    const previous = [
      /* One host. `www.ryntra.io` served the whole site as a second origin —
         a duplicate for search engines and a second cache key for link
         previews — with only the canonical tag saying which one is real.
         The redirect keeps the path and the query. */
      {
        source: "/:path*",
        has: [{ type: "host" as const, value: "www\\.ryntra\\.io" }],
        destination: "https://ryntra.io/:path*",
        permanent: true,
      },

      /* The public documentation consolidation.

         `/methodology`, `/status` and `/security` were three public documents
         restating one set of boundaries, plus a `Resources` menu pointing at
         all three. They became sections of the Handbook. The routes are kept
         as permanent redirects rather than deleted, because every one of them
         has been sent to a reviewer in a link that has to keep working.

         An older developer shortcut is the same story.

         `/security` is no longer among them. It went back to being a page on
         2026-08-19: there is now enough wallet, venue, agent, AI, cross-chain
         and money-path surface that a boundary statement cannot be a chapter
         inside something else. Reversing a 308 does not un-cache it — every
         browser that already followed this one keeps following it until its own
         cache expires — so `/docs#security` stays and points at the page rather
         than disappearing, and the cached redirect lands somewhere true.

         The route files stay in source until a later task removes them; a
         redirect declared here is matched before routing, so they are already
         unreachable and cannot drift back into the navigation by accident. */
      /* Repointed 2026-08-19, when `/docs` became a hub and its chapters became
         pages. These four used to land on an anchor inside a 13,000-pixel
         document. A page has no fragment to miss. */
      /* Robinhood Chain became a workspace of its own on 2026-08-20.
         It lived at `/app/markets` — a folder inside Home — while every other
         ecosystem had `/<chain>/workspace`. These six keep every link that has
         already been shared working, and they are 308s because the move is
         permanent: the old paths are not coming back, and a temporary redirect
         would leave search engines and bookmarks pointed at a folder that no
         longer exists. The `:path*` forms carry `[symbol]`, `screener/add` and
         `watchlist/observe` with them. */
      /* `/app/markets/pools` is Markets' own pools view again, so it is the one path these leave alone. */
      { source: "/app/markets/:path((?!pools(?:/|$)).+)", destination: "/robinhood/workspace/:path", permanent: true },
      { source: "/app/terminal", destination: "/robinhood/workspace/terminal", permanent: true },
      { source: "/app/terminal/:path*", destination: "/robinhood/workspace/terminal/:path*", permanent: true },
      /* A path under Swap is Swap — it no longer passes through Robinhood's workspace to the landing. */
      { source: "/app/swap/:path+", destination: "/app/swap", permanent: true },

      /* The handbook chapters these once pointed at redirect to the guides
         themselves (`CUSTOMER_REDIRECTS`), so each row goes to `/docs`
         directly — one hop, not a chain of two.

         `/methodology` left this list on 2026-09-26: it is a page again — where every figure Ryntra shows
         comes from, and when. A browser that followed the old 308 keeps
         landing on `/docs` until its own cache expires, which is somewhere
         true. */
      { source: "/capabilities", destination: "/docs", permanent: true },
      { source: "/status", destination: "/docs", permanent: true },
      /* `/roadmap` left this list on 2026-10-31: it is the public
         roadmap in the city's language again. A browser that followed the old
         308 keeps landing on `/docs` until its own cache expires. `/updates`
         leads to it; a 307, because `/updates` may yet become a page of its own
         and a cached 308 could not be taken back. */
      { source: "/updates", destination: "/roadmap", permanent: false },
      /* «For investors» became «What we're building», which leads to the terminal's documentation since 21.11
         with the investor deck and its PDFs (`lib/site/retired-pages.ts`); the partner deck's PDFs go to the partner page.
         Permanent — the old decks are not coming back. */
      { source: "/decks/ryntra-partners-:rest", destination: "/partners", permanent: true },
      /* «Points and levels» merged into «Rewards» on 2026-10-26. It documented the Points V1
         programme — levels, a lifetime total, a daily cap — which the server
         counts and no screen a person can open draws, so the page described a
         balance nobody could go and find. What a person has is the rank, and
         the Rewards page explains it; the one sentence this page carried that
         Rewards did not — what points are not — moved there with it. A 308
         because it is not coming back, and the phone's deep links name the old
         slug (`apps/mobile/src/features/monitoring/deep-link.ts`). */
      { source: "/docs/api", destination: "/developers", permanent: false },
      { source: "/uk/docs/api", destination: "/developers", permanent: false },
      { source: "/docs/money/points", destination: "/docs/money/rewards", permanent: true },
      { source: "/uk/docs/money/points", destination: "/uk/docs/money/rewards", permanent: true },

      /* Public surface consolidation, 2026-08-26. Competing doors become
         permanent redirects. */
      { source: "/home", destination: "/app", permanent: true },
      /* Removed 2026-09-04 with the public header. `app/agent-control/page.tsx`
         is a finished 332-line public page and the 2026-08-26 consolidation had
         been sending it to the workspace as a competing door — so the site had
         a page about agents that nobody could reach, and the owner's header
         entry `For agents` had nowhere public to point. A marketing header that
         drops a visitor straight into the application is not a marketing
         header. `/agents` keeps its redirect: it is a bare prefix nobody was
         handed. */
      { source: "/agents", destination: "/agents/workspace", permanent: true },
      { source: "/beta", destination: "/app", permanent: true },
      /* One hop to Home: `/app` → `/app/home` was the second. */
      { source: "/app/beta", destination: "/app/home", permanent: true },
      /* `/app/agents` by its content: the treasury where an agent's money and limits live, «Боти» where this
         deployment does not serve it — never the recurring-buy rules. Not permanent: the answer follows the build. */
      {
        source: "/app/agents",
        destination: treasuryNetworkFrom(process.env.NEXT_PUBLIC_RYNTRA_TREASURY_NETWORK) ? "/app/treasury" : "/app/bots",
        permanent: false,
      },
      { source: "/demo", destination: "/app", permanent: true },
      /* Addresses already given out keep answering as they did. */
      { source: "/workspaces", destination: "/docs/current-capabilities", permanent: true },
      { source: "/solana", destination: "/solana/workspace", permanent: true },
      { source: "/robinhood", destination: "/robinhood/workspace", permanent: true },

      /* The new homepage was built and reviewed at `/v2` before it took `/`.
         The route is gone now, and anyone holding that link — a bookmark from
         the build, a preview URL — lands on the landing rather than on a 404.
         Temporary, not permanent: `/v2` was never a published address and
         does not deserve to be cached in anyone's browser forever. */
      { source: "/v2", destination: LANDING_ADDRESSES.en, permanent: false },

      /* The parked workspaces' addresses lead home from the customer table (`PARKED_WORKSPACES`). */

      /* The language addresses of the home page (`/en`, `/ua`, `/pt`…) and
         `/company` left this list on 2026-09-26 for `LANDING_REDIRECTS`
         above, each in one hop. */
    ];
    const replaced = new Set([...LANDING_REDIRECTS, ...CUSTOMER_REDIRECTS].map((row) => row.source));
    const table = [...LANDING_REDIRECTS, ...CUSTOMER_REDIRECTS, ...previous.filter((row) => !replaced.has(row.source))];
    return [
      ...LANDING_REDIRECTS,
      /* predict.ryntra.io only leads into the Solana cabinet's Predictions section; every other path there opens on
         ryntra.io. Right after the landing's language map, ahead of every other row. Only the host's own rows: the old
         product shell `/predict` on the other hosts is an old address now, and the city's table leads it to the Oracle. */
      ...predictHostRedirects().filter((row) => row.has),
      ...TERMINAL_HOME_REDIRECTS,
      /* The pages that still described the product as the 3D city lead to the terminal's documentation, whatever the
         terminal's switch (`lib/site/retired-pages.ts`). */
      ...RETIRED_PAGE_REDIRECTS,
      /* The old interface and the short addresses, ahead of every row that still names one of their pages. The rows below that answer under one of its prefixes, or at an address it answers as it is
         (`/status`, `/home`), are never reached, so they are left out: what is left leads to the city in one hop. */
      ...OLD_ADDRESS_REDIRECTS,
      /* The old handbook's chapters lead to the documentation's sections, in one hop, ahead of the rows that chained them
         from one old chapter to another. */
      ...oldChapterRedirects(),
      ...[
        /* The application's own host, and — once it is live — the old
           addresses on ryntra.io moving there with their path and query
           (`lib/product/app-address.ts`). Each row names its host, so before
           the switch ryntra.io answers exactly as below. */
        ...appHostRedirects(table),
        ...siteHostRedirects(table),
        ...table.slice(LANDING_REDIRECTS.length),
      ]
        .filter((row) => !shadowedByOldAddresses(row.source) && !shadowedByChapters(row.source) && !retiredPage(row.source))
        .map(throughChapters),
    ];
  },
  /* On app.ryntra.io the Solana pages answer at `/solana/…`, served from
     their `/app/…` routes. Every rule names that host. */
  async rewrites() {
    return {
      /* With the terminal open, `/` is the Market's page; the address stays `/`. */
      beforeFiles: [...appHostRewrites(), ...terminalHomeRewrites()],
      /* «Ryntra from A to Z» (`public/learn/`) was the city's guide: `/learn` leads to the documentation now
         (`lib/site/retired-pages.ts`), so it has no rewrite. */
      /* The device prover's proving keys from Ryntra's own address (`lib/privacy/prover-keys.ts`). */
      afterFiles: [...proverKeyRewrites()],
      fallback: [],
    };
  },
};

export default nextConfig;
