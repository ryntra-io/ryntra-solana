/* eslint-disable @next/next/no-img-element -- the card still is served directly from Ryntra's own versioned card route. */
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { cardOrigin } from "@/app/api/growth/cards/origin";
import { RyntraMark } from "@/app/brand/ryntra-brand";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { cardPercent, cardWords } from "@/lib/growth/card-copy";
import { readTradeCard } from "@/lib/growth/card-store";
import { heldDays, tradeCardImagePath, tradeCardPath, type TradeCard } from "@/lib/growth/trade-cards";
import { normalizeReferralCode } from "@/lib/rewards/referral";
import { normalizePublicLocale, PUBLIC_LOCALE_COOKIE } from "@/lib/site/locale";

import styles from "./card-page.module.css";

/**
 * `/r/<code>/c/<card>` — an invitation with a trade card on it (Terminal look, zero old chrome, one hop
 * straight into trading the card's coin at `/coin/<mint>?trade=buy`).
 *
 * The page itself asks nothing of whoever opens it and writes nothing: its actions go through `/r/<code>`, which
 * remembers the referral code and lands the person directly on the coin's trade ticket or Rewards.
 */

export const dynamic = "force-dynamic";

const CARD_IMAGE_SIZE = { width: 1200, height: 630 } as const;

type Params = Promise<{ code: string; card: string }>;

async function origin(): Promise<string> {
  return cardOrigin(await headers());
}

async function cardOf(params: Params): Promise<{ code: string; card: TradeCard | null }> {
  const { code, card } = await params;
  const found = await readTradeCard(getGuardRuntime().store, card).catch(() => null);
  return { code, card: found };
}

function figureOf(card: TradeCard, locale: "en" | "uk" = card.locale): string | null {
  return card.trade.kind === "SELL" && card.trade.resultBps !== null ? cardPercent(card.trade.resultBps, locale) : null;
}

/** Days the closed position was held, for a sale; nothing for a buy. */
function daysOf(card: TradeCard): number | null {
  return card.trade.kind === "SELL" ? heldDays(card.trade.openedAt, card.trade.at) : null;
}

/** The reader's own choice of language on this site, else the card's. */
async function readerLocale(card: TradeCard): Promise<"en" | "uk"> {
  const chosen = (await cookies()).get(PUBLIC_LOCALE_COOKIE)?.value;
  return chosen ? normalizePublicLocale(chosen) : card.locale;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { card } = await cardOf(params);
  if (!card) return { robots: { index: false, follow: false } };
  const word = cardWords(card.locale);
  const base = await origin();
  const title = word.tradeLine(card.token.symbol, figureOf(card), daysOf(card));
  const image = { url: `${base}${tradeCardImagePath(card)}`, ...CARD_IMAGE_SIZE, alt: word.alt(card.token.symbol, figureOf(card)) };
  return {
    title,
    description: `${word.pageLead} ${word.offerWhy}.`,
    robots: { index: false, follow: false },
    openGraph: { type: "website", url: `${base}${tradeCardPath(card)}`, title, description: `${word.pageLead} ${word.offerWhy}.`, siteName: "Ryntra", images: [image], locale: card.locale === "uk" ? "uk_UA" : "en_US" },
    twitter: { card: "summary_large_image", title, description: `${word.pageLead} ${word.offerWhy}.`, images: [image] },
  };
}

export default async function TradeCardPage({ params }: { params: Params }) {
  const { code, card } = await cardOf(params);
  /* A card that is not there is still an invitation: the plain link does what it always did. */
  if (!card) redirect(`/r/${encodeURIComponent(normalizeReferralCode(code) ?? code)}`);

  const locale = await readerLocale(card);
  const word = cardWords(locale);
  const figure = figureOf(card, locale);
  const through = (to: string) => `/r/${encodeURIComponent(card.code)}?to=${encodeURIComponent(to)}`;

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/">
          <RyntraMark size={24} />
          <span>Ryntra</span>
        </Link>
        <a className={styles.quiet} href={through(`/coin/${encodeURIComponent(card.token.mint)}?trade=buy`)}>
          {word.open(card.token.symbol)}
        </a>
      </header>
      <main id="main" className={styles.page}>
        <figure className={styles.figure}>
          <img
            className={styles.card}
            src={tradeCardImagePath(card)}
            alt={word.alt(card.token.symbol, figure)}
            width={1200}
            height={630}
          />
        </figure>
        <div className={styles.text}>
          <h1 className={styles.title}>{word.tradeLine(card.token.symbol, figure, daysOf(card))}</h1>
          <p className={styles.lead}>{word.pageLead}</p>
          <div className={styles.actions}>
            <a className={styles.primary} href={through(`/coin/${encodeURIComponent(card.token.mint)}?trade=buy`)}>
              {word.open(card.token.symbol)}
            </a>
            <a className={styles.quiet} href={through("/rewards")}>
              {word.howCashback}
            </a>
          </div>
          <p className={styles.note}>
            {card.token.stock ? word.pageRiskStock : word.pageRisk}
          </p>
        </div>
      </main>
      <footer className={styles.footer}>
        <Link href="/">{locale === "uk" ? "Ринок" : "Market"}</Link>
        <Link href="/docs">{locale === "uk" ? "Документація" : "Docs"}</Link>
        <Link href="/legal/terms">{locale === "uk" ? "Умови" : "Terms"}</Link>
      </footer>
    </div>
  );
}
