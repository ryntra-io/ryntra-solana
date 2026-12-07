/**
 * Whether Phoenix quotes a ticker — the one price Ryntra's judge reads (`../../rule/rule.ts`). One read of Phoenix's
 * markets a minute, shared by whoever asks; when Phoenix cannot be asked the answer is null, and null never refuses.
 */

const TTL_MS = 60_000;
let known: { at: number; symbols: ReadonlySet<string> } | null = null;
let flight: Promise<ReadonlySet<string> | null> | null = null;

const symbolOf = (symbol: string) => symbol.trim().toUpperCase().replace(/-PERP$/, "");

async function symbols(now: number): Promise<ReadonlySet<string> | null> {
  if (known && now - known.at < TTL_MS) return known.symbols;
  /* Read lazily: the pari's engine loads without Phoenix's client until a ticker is asked. */
  flight ??= import("../../../phoenix/read.server.ts")
    .then(({ readFuturesMarkets }) => readFuturesMarkets())
    .then((read) => {
      if (!read.ok) return null;
      const set = new Set(read.value.markets.map((m) => symbolOf(m.symbol)));
      known = { at: Date.now(), symbols: set };
      return set;
    })
    .catch(() => null)
    .finally(() => {
      flight = null;
    });
  return flight;
}

/** Whether Phoenix lists a market for `asset` (`SOL` → `SOL`/`SOL-PERP`); null — Phoenix could not be asked now. */
export async function phoenixPriced(asset: string, now = Date.now()): Promise<boolean | null> {
  const set = await symbols(now);
  return set === null ? null : set.has(symbolOf(asset));
}
