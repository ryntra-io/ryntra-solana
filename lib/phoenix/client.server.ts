/**
 * Shared Phoenix SDK client factory for server routes and background workers.
 *
 * The exchange snapshot is read by `readSafeExchangeSnapshot`: asked twice before it fails, and parsed by
 * `parseExchangeSnapshot`, which sets aside a part of one entry the SDK's schema cannot read (a spot collateral's
 * oracle, one market) instead of refusing every perpetual order, margin move and agent build with it.
 */

import "server-only";

import { createPhoenixClient, type PhoenixClient } from "@ellipsis-labs/rise";

import { PHOENIX_API_URL } from "./market-data.ts";
import { parseExchangeSnapshot } from "./snapshot.ts";

const SNAPSHOT_ATTEMPTS = 2;
const SNAPSHOT_ATTEMPT_MS = 5_000;

export async function readSafeExchangeSnapshot() {
  let last: unknown = null;
  for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(`${PHOENIX_API_URL}/v1/exchange/snapshot`, {
        headers: { accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(SNAPSHOT_ATTEMPT_MS),
      });
      if (!response.ok) throw new Error(`Phoenix snapshot HTTP ${response.status}.`);
      const { snapshot, drift } = parseExchangeSnapshot(await response.json());
      if (drift.length > 0) console.warn(`phoenix snapshot: set aside — ${drift.join("; ").slice(0, 600)}`);
      return snapshot;
    } catch (error) {
      last = error;
    }
  }
  const reason = last instanceof Error ? last.message : String(last);
  console.warn(`phoenix snapshot: not read after ${SNAPSHOT_ATTEMPTS} attempts — ${reason.slice(0, 300)}`);
  throw last instanceof Error ? last : new Error("Phoenix snapshot did not arrive.");
}

export function createSafePhoenixClient(builder: string | null = null): PhoenixClient {
  return createPhoenixClient({
    apiUrl: PHOENIX_API_URL,
    ws: false,
    ...(builder ? { flight: { builderAuthority: builder as never } } : {}),
    exchangeMetadata: {
      api: {
        api: {
          getSnapshot: readSafeExchangeSnapshot,
        },
      },
    } as never,
  });
}

/*
 * One SDK client per builder setting for the whole server, made again every ten minutes: its exchange addresses (the
 * trader index and buffer arenas) come from one API snapshot and Phoenix may add an arena. No WebSocket: a route asks
 * and answers.
 *
 * The SDK keeps a failed first snapshot for the client's whole life (`ready()` stays refused), so a client whose
 * snapshot failed is let go at once: the next ask makes a new one instead of refusing every order for ten minutes.
 */
const CLIENT_MS = 10 * 60_000;
const clients = new Map<string, { at: number; value: PhoenixClient }>();

export function sharedPhoenixClient(builder: string | null = null): PhoenixClient {
  const key = builder ?? "";
  const known = clients.get(key);
  if (known && Date.now() - known.at <= CLIENT_MS) return known.value;
  known?.value.dispose?.();
  const value = createSafePhoenixClient(builder);
  const entry = { at: Date.now(), value };
  clients.set(key, entry);
  value.exchange.ready().catch(() => {
    if (clients.get(key) !== entry) return;
    clients.delete(key);
    value.dispose?.();
  });
  return value;
}
