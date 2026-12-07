/**
 * The two routes of the «Predictions» shelf that stand between a person and a trade, as functions of their request:
 * the ticket (`/api/predictions/shelf/ticket`) and the one send (`/api/predictions/shelf/send`). Everything they reach
 * — the providers, the stop, the limiter, the seal, the chain — is passed in, so the tests run them without a network.
 *
 * Nothing here signs. The stop (`RYNTRA_PREDICTIONS=closed`) holds new risk only: it refuses a buy's ticket and a
 * buy's send, and never a sell or a claim — a person's way out stays open whatever is stopped.
 */

import { SendTransactionError } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../failure.ts";
import { sendOnce } from "./chain.server.ts";
import { bodyOf, buyAllowed, intentOf, shelfError, shelfJson } from "./http.server.ts";
import { SHELF_PROVIDERS, providerOf, shelfActionOpen } from "./providers.server.ts";
import { exactSigned, openSeal, sealTicket } from "./signed.server.ts";
import type { ShelfIntent, ShelfProvider } from "./types.ts";

type Env = Readonly<Record<string, string | undefined>>;

export type RouteDeps = Readonly<{
  env: Env;
  providers: readonly ShelfProvider[];
  /** Whether this step of a ticket may run now (`buyAllowed`). */
  allowed(request: Request, intent: ShelfIntent, simulates: boolean): boolean;
  send(wire: Uint8Array): Promise<string>;
  now(): number;
}>;

const live = (): RouteDeps => ({ env: process.env, providers: SHELF_PROVIDERS, allowed: buyAllowed, send: sendOnce, now: Date.now });

/**
 * A ticket. Two steps for a provider that builds only for the asker's own region: without `fetched` the answer is the
 * `request` the person's browser makes to the provider; with what that call answered as `fetched`, the bytes are
 * checked and simulated on mainnet without a signature, and the answer is the ticket and its seal. A provider that
 * builds on the server answers the ticket at once.
 */
export async function ticketAnswer(request: Request, given: Partial<RouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const body = (await bodyOf(request)) as { intent?: unknown; fetched?: unknown } | null;
  const intent = intentOf(body?.intent);
  if (!intent) return shelfError(failure("VALIDATION_ERROR", "intent"));
  // The stop holds a new buy only: a sell and a claim are built whatever is stopped.
  if (!shelfActionOpen(intent.action, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  const provider = providerOf(intent.provider, deps.providers);
  if (!provider) return shelfError(failure("NOT_FOUND", "provider"));

  if (body?.fetched === undefined) {
    const ask = provider.request(intent);
    if (ask && !ask.ok) return shelfError(ask);
    // Naming the call the browser makes costs nothing: it is not counted.
    if (ask) return shelfJson({ request: ask.value });
  }
  // From here the bytes run on mainnet: the one step of a ticket a buy is counted for.
  if (!deps.allowed(request, intent, true)) return shelfError(failure("RATE_LIMITED", "busy"));
  const ticket = await provider.ticket(intent, body?.fetched);
  if (!ticket.ok) return shelfError(ticket);
  const seal = sealTicket(ticket.value, deps.env);
  if (!seal) return shelfError(failure("UNAVAILABLE", "seal"));
  return shelfJson({ ticket: ticket.value, seal });
}

/**
 * What a node's refusal of a send means for the person: the node answered, so nothing reached the chain and nothing
 * moved — a signature that does not verify, bytes too old, not enough balance, a simulation that failed. Null when
 * there was no answer at all (a timeout, a broken connection): then the chain is asked by the signature, never sent to
 * again.
 */
export function sendRefusal(error: unknown): PredictionFailure | null {
  const text = error instanceof Error ? error.message : "";
  const answered = error instanceof SendTransactionError || /simulation failed|preflight|insufficient|blockhash not found|signature verification/i.test(text);
  if (!answered) return null;
  if (/signature verification/i.test(text)) return failure("ORDER_REFUSED", "signed:SIGNATURE");
  if (/blockhash not found|block height exceeded/i.test(text)) return failure("ORDER_REFUSED", "aged");
  if (/insufficient/i.test(text)) return failure("ORDER_REFUSED", "balance");
  return failure("ORDER_REFUSED", "refused");
}

/**
 * The person's signed trade, sent once. The seal is opened — the server's own, fresh, over the ticket's own bytes —
 * and the signed bytes are held to it: by the provider's own check where it has one, else to the ticket's message to
 * the byte, the person's real signature and the ticket's other signatures unchanged. Then they are sent with preflight
 * and no retries. An answer that never came back is the chain's to tell (`/status`); the same ticket is never sent
 * again.
 */
export async function sendAnswer(request: Request, given: Partial<RouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const body = (await bodyOf(request)) as { seal?: unknown; unsigned?: unknown; signed?: unknown } | null;
  if (typeof body?.seal !== "string" || typeof body.unsigned !== "string" || typeof body.signed !== "string") return shelfError(failure("VALIDATION_ERROR", "body"));
  const opened = openSeal(body.seal, body.unsigned, deps.now(), deps.env);
  if (!opened.ok) return shelfError(opened.reason === "AGED" ? failure("QUOTE_EXPIRED", "aged") : failure("ORDER_REFUSED", `signed:${opened.reason}`));
  const sealed = opened.body;
  // A buy sealed before the stop is new risk still: it is not sent. A sell and a claim always are.
  if (!shelfActionOpen(sealed.action, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  const provider = providerOf(sealed.provider, deps.providers);
  if (!provider) return shelfError(failure("NOT_FOUND", "provider"));

  let wire: Uint8Array;
  let signature: string;
  if (provider.accept) {
    const own = await provider.accept({ provider: sealed.provider, owner: sealed.owner, action: sealed.action, market: sealed.market, note: sealed.note }, body.unsigned, body.signed);
    if (!own.ok) return shelfError(own);
    ({ wire, signature } = own.value);
  } else {
    const exact = exactSigned(opened, body.signed);
    if (!exact.ok) return shelfError(failure("ORDER_REFUSED", `signed:${exact.reason}`));
    ({ wire, signature } = exact);
  }
  try {
    return shelfJson({ signature: await deps.send(wire) });
  } catch (error) {
    const refused = sendRefusal(error);
    if (refused) return shelfError(refused);
    // No clear answer: the chain is asked by the signature, never sent again.
    return shelfJson({ signature, unclear: true });
  }
}
