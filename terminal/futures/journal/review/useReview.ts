'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import type { Marks } from '@/lib/futures-journal/review';

/**
 * The words of a day's review and the coach's answers, through the journal's own routes: the price is read by anyone,
 * the words only by the wallet that proved itself — the browser asks the wallet to prove itself once, on the first paid
 * tap, never on opening the screen. Nothing here signs a transaction, sends or trades.
 */

export type ReviewWords = Readonly<{ day: string; figures: string; locale: 'en' | 'uk'; worked: string; cost: string; rule: string; ruleBy: 'model' | 'code'; at: number }>;

/** Why words did not come, in the screen's own terms. */
export type ReviewWhy = 'busy' | 'noCredits' | 'notWritten' | 'failed' | 'walletNo';

export type ReviewState = Readonly<{
  /** What the day's words cost here; null — none are offered. */
  price: number | null;
  /** What one question costs here; null — none are offered. */
  ask: number | null;
  /** The words kept for the proven wallet's day; null — none yet, or not proven. */
  words: ReviewWords | null;
  status: 'reading' | 'ready' | 'writing';
  why: ReviewWhy | null;
}>;

type Key = Readonly<{ wallet: string; day: string; offset: number; locale: 'en' | 'uk' }>;

const REVIEW = '/api/solana/futures/review';
const COACH = '/api/solana/futures/coach';

const whyOf = (status: number, code: string | undefined): ReviewWhy =>
  status === 402 || code === 'AGENT_BUDGET_EXHAUSTED' ? 'noCredits' : status === 429 || code === 'AGENT_BUSY' ? 'busy' : code === 'NOT_WRITTEN' ? 'notWritten' : 'failed';

/** A call that may ask the wallet to prove itself once, when the route says it must. */
async function proven(call: () => Promise<Response>): Promise<Response | 'walletNo'> {
  let response = await call();
  if (response.status !== 401) return response;
  const connection = useWallet.getState().connection;
  if (!connection) return response;
  const proof = await proveWallet(connection);
  if (!proof.ok) return proof.state === 'declined' ? 'walletNo' : response;
  response = await call();
  return response;
}

const json = { 'content-type': 'application/json', accept: 'application/json' } as const;

export function useReview(key: Key | null): Readonly<{ state: ReviewState; write: (marks: Marks) => Promise<void> }> {
  const [state, setState] = useState<ReviewState>({ price: null, ask: null, words: null, status: 'reading', why: null });
  const current = useRef<string | null>(null);
  const id = key ? `${key.wallet}:${key.day}:${key.offset}:${key.locale}` : null;

  useEffect(() => {
    current.current = id;
    if (!key || !id) return;
    setState((was) => ({ ...was, words: null, status: 'reading', why: null }));
    const query = new URLSearchParams({ day: key.day, offset: String(key.offset), locale: key.locale });
    void (async () => {
      try {
        const answer = await fetch(`${REVIEW}?${query}`, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
        const body = answer.ok ? ((await answer.json()) as { price?: unknown; ask?: unknown; wallet?: unknown; review?: unknown }) : {};
        if (current.current !== id) return;
        const price = typeof body.price === 'number' ? body.price : null;
        const ask = typeof body.ask === 'number' ? body.ask : null;
        const words = body.wallet === key.wallet && body.review && typeof body.review === 'object' ? (body.review as ReviewWords) : null;
        setState({ price, ask, words, status: 'ready', why: null });
      } catch {
        if (current.current === id) setState((was) => ({ ...was, status: 'ready' }));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const write = useCallback(
    async (marks: Marks) => {
      if (!key || !id || state.price === null || state.status === 'writing') return;
      setState((was) => ({ ...was, status: 'writing', why: null }));
      const body = JSON.stringify({ day: key.day, offset: key.offset, locale: key.locale, acceptCredits: state.price, marks });
      try {
        const answer = await proven(() => fetch(REVIEW, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: json, body }));
        if (current.current !== id) return;
        if (answer === 'walletNo') return setState((was) => ({ ...was, status: 'ready', why: 'walletNo' }));
        const read = (await answer.json().catch(() => ({}))) as { review?: unknown; error?: { code?: string } };
        if (!answer.ok || !read.review) return setState((was) => ({ ...was, status: 'ready', why: whyOf(answer.status, read.error?.code) }));
        setState((was) => ({ ...was, status: 'ready', words: read.review as ReviewWords, why: null }));
      } catch {
        if (current.current === id) setState((was) => ({ ...was, status: 'ready', why: 'failed' }));
      }
    },
    [key, id, state.price, state.status],
  );

  return { state, write };
}

export type CoachAnswer = Readonly<{ kind: 'answer'; text: string }> | Readonly<{ kind: 'none' }> | Readonly<{ kind: 'empty' }> | Readonly<{ kind: 'refused'; why: ReviewWhy }>;

/** One question about the person's own trades, at the price shown. */
export async function askCoach(input: Readonly<{ question: string; offset: number; locale: 'en' | 'uk'; acceptCredits: number; marks: Marks }>): Promise<CoachAnswer> {
  const body = JSON.stringify(input);
  try {
    const answer = await proven(() => fetch(COACH, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: json, body }));
    if (answer === 'walletNo') return { kind: 'refused', why: 'walletNo' };
    const read = (await answer.json().catch(() => ({}))) as { answer?: unknown; empty?: unknown; error?: { code?: string } };
    if (!answer.ok) return { kind: 'refused', why: whyOf(answer.status, read.error?.code) };
    if (read.empty === true) return { kind: 'empty' };
    return typeof read.answer === 'string' && read.answer.trim() ? { kind: 'answer', text: read.answer } : { kind: 'none' };
  } catch {
    return { kind: 'refused', why: 'failed' };
  }
}
