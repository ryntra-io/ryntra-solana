/**
 * Signed bytes handed to the network, for the three relays of «Ф'ючерси» — an order, a move of collateral and the
 * delegate's moves. A refusal for the rate (HTTP 429, «too many requests») is the endpoint saying it did not
 * take the bytes: the same bytes go again after a pause, to the next endpoint, while the deadline allows — never a
 * 40-second wait on the chain for a signature that was never sent. A preflight refusal means nothing was sent either.
 * Any other failure — a timeout, a dropped answer — may come after the send: the chain is asked, never a second send.
 * An endpoint may forward the bytes and still answer 429: before «nothing was sent» the chain is asked once for the
 * signature — seen, it is on its way or landed; unread, it is not said to be nothing either.
 *
 * Sending the very same signed bytes twice cannot move anything twice: the chain takes a signature once.
 */
import type { Connection } from "@solana/web3.js";

import { redacted } from "../liquidity/studio/actions.ts";

/** An endpoint's word that it did not take the request for its rate: HTTP 429, or the JSON-RPC's own. */
export const RATE_REFUSAL = /\b429\b|too many requests|rate.?limit/i;
/** A refusal before the network took the bytes: its preflight, or bytes whose blockhash it no longer knows. */
const PREFLIGHT = /simulation failed|preflight|blockhash not found/i;
const SEEN = /already been processed|AlreadyProcessed/i;

/** The pauses before each send again after a refusal for the rate: about three seconds in all, then the person's word. */
export const RATE_PAUSES_MS: readonly number[] = [400, 900, 1_800];

export type SendOutcome =
  /** Handed over — or a failure that may have come after the send: the chain is asked on `connection`. */
  | Readonly<{ kind: "sent"; connection: Connection }>
  /** The network refused the bytes before it took them: nothing moved. */
  | Readonly<{ kind: "refused"; code: "TICKET_EXPIRED" | "RELAY_REFUSED"; message: string }>
  /** Every try was refused for the rate and the chain does not know the signature: nothing was sent. */
  | Readonly<{ kind: "busy" }>;

export type SendDeps = Readonly<{
  connections: readonly Connection[];
  /** The bytes' own signature: the chain is asked for it before the bytes are said not to have been sent. */
  signature: string;
  /** Past this (epoch ms) no new try starts: what is left is the chain's reading of the signature. */
  deadline: number;
  callMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pauses?: readonly number[];
}>;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), Math.max(1, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The bytes sent once — and again only after a refusal for the rate, which took nothing. */
export async function sendSigned(wire: Buffer, deps: SendDeps): Promise<SendOutcome> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? pause;
  const pauses = deps.pauses ?? RATE_PAUSES_MS;
  const endpoints = deps.connections;
  if (endpoints.length === 0) return { kind: "busy" };
  /* Before «nothing was sent»: one read of the signature, on the endpoint that refused last, then the others while one
     does not answer. Seen — the caller reads where it went; not seen — nothing was taken; no answer anywhere — not
     «nothing» either: the caller reads the chain until its deadline, so a second tap never builds a second order. */
  const lastWord = async (refused: Connection): Promise<SendOutcome> => {
    for (const endpoint of [refused, ...endpoints.filter((other) => other !== refused)]) {
      const answer = await within(endpoint.getSignatureStatuses([deps.signature], { searchTransactionHistory: false }), Math.min(deps.callMs, Math.max(1, deps.deadline - now()))).catch(() => undefined);
      if (answer === undefined) continue;
      return answer.value[0] ? { kind: "sent", connection: endpoint } : { kind: "busy" };
    }
    return { kind: "sent", connection: refused };
  };
  for (let attempt = 0; ; attempt += 1) {
    const connection = endpoints[attempt % endpoints.length]!;
    try {
      await within(connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }), Math.min(deps.callMs, Math.max(1, deps.deadline - now())));
      return { kind: "sent", connection };
    } catch (error) {
      const message = redacted(error);
      if (PREFLIGHT.test(message) && !SEEN.test(message)) return { kind: "refused", code: /blockhash not found/i.test(message) ? "TICKET_EXPIRED" : "RELAY_REFUSED", message };
      if (!RATE_REFUSAL.test(message)) return { kind: "sent", connection };
      const wait = pauses[attempt];
      /* Out of pauses, or no time to send and still read the answer: nothing was taken, the person sends again. */
      if (wait === undefined || now() + wait + deps.callMs > deps.deadline) return lastWord(connection);
      await sleep(wait);
    }
  }
}
