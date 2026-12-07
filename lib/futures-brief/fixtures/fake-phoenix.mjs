// Phoenix for the tests, from the recorded fixture: the path decides the answer and nothing leaves. With `bucket` it
// counts reads as Phoenix's own limit was measured to — every path in one bucket, twenty at once, one a second after —
// and answers 429 with `Retry-After` past it. The clock is the test's: `clock.now`, moved by `sleep` and by each read.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

export const SNAPSHOT = JSON.parse(gunzipSync(readFileSync(new URL("./snapshot.json.gz", import.meta.url))));

export const MARKETS = "/v1/view/exchange/markets";
export const STATS = "/v1/markets/stats/latest";

/** A clock the test moves; `sleep` is the wait a paced reader takes on it. */
export function fakeClock(at = SNAPSHOT.at) {
  const clock = { now: at };
  return { clock, now: () => clock.now, sleep: async (ms) => void (clock.now += ms) };
}

/**
 * `limited(path, asked)` — true answers 429; `retryAfter` — the header's value, null for none; `tookMs` — what a read
 * takes of the clock; `bucket` — `{ burst, perSecond }` to count reads as Phoenix does.
 */
export function fakePhoenix(t, clock, { limited = () => false, retryAfter = "2", tookMs = 0, bucket = null } = {}) {
  const asked = [];
  const state = { tokens: bucket?.burst ?? 0, at: clock.now, lowest: bucket?.burst ?? 0, refused: 0 };
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const refuse = () => new Response('{"error":"rate_limited"}', { status: 429, headers: retryAfter === null ? {} : { "retry-after": retryAfter } });
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname } = new URL(String(url));
    asked.push({ path: pathname, url: String(url), at: clock.now });
    if (bucket) {
      state.tokens = Math.min(bucket.burst, state.tokens + ((clock.now - state.at) / 1000) * bucket.perSecond);
      state.at = clock.now;
      if (state.tokens < 1) {
        state.refused += 1;
        return refuse();
      }
      state.tokens -= 1;
      state.lowest = Math.min(state.lowest, state.tokens);
    }
    clock.now += tookMs;
    if (limited(pathname, asked)) return refuse();
    if (pathname === MARKETS) return json(SNAPSHOT.config);
    if (pathname === STATS) return json(SNAPSHOT.stats);
    const [, , kind, symbol, tail] = pathname.split("/");
    const deep = SNAPSHOT.deep[decodeURIComponent(kind === "view" ? tail : symbol)];
    if (!deep) return new Response("{}", { status: 404 });
    if (kind === "candles_v2") return json(String(url).includes("timeframe=5m") ? deep.candles5m : deep.candles1h);
    if (kind === "view") return json(deep.book);
    if (kind === "funding" && deep.funding) return json(deep.funding);
    return new Response("{}", { status: 404 });
  });
  return { asked, bucket: state, paths: () => asked.map((one) => one.path) };
}

/** A store that counts what is asked of it, and fails every call while `broken.on` is true. */
export function watchedStore(base) {
  const calls = [];
  const broken = { on: false };
  const wrap = (name, rows) =>
    new Proxy(rows, {
      get(target, method) {
        const real = target[method];
        if (typeof real !== "function") return real;
        return async (...args) => {
          calls.push({ name, method, key: args[0] });
          if (broken.on) throw new Error("the store is down");
          return real.apply(target, args);
        };
      },
    });
  const store = { ...base, collection: (name) => wrap(name, base.collection(name)), versioned: (name) => wrap(name, base.versioned(name)) };
  return { store, calls, broken };
}
