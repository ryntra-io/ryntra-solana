import 'server-only';

import type { Metadata } from 'next';
import { buildTerminalMetadata } from '../../app/seo';
import type { Lang } from '../../city/lib/i18n/langs.ts';
import { requestLang } from './lang.server';
import { tabKeyAt, tabTitle } from './tab-title.ts';

type Section = Parameters<typeof buildTerminalMetadata>[0];

/**
 * A page's words with its tab named in the person's language: «Портфель · Ryntra» from the first frame,
 * never «Portfolio · Ryntra» until the page comes alive. The card a post shows (Open Graph, X) keeps the terminal's own
 * English line — a link preview's robot asks without a language.
 */
export function inLang(meta: Metadata, path: string, lang: Lang): Metadata {
  if (lang === 'en') return meta;
  const key = tabKeyAt(path);
  return key ? { ...meta, title: { absolute: tabTitle(key, lang) } } : meta;
}

/** `buildTerminalMetadata` in the request's language: a page's `generateMetadata`. */
export async function terminalMetadata(section?: Section): Promise<Metadata> {
  return inLang(buildTerminalMetadata(section), section?.path ?? '/', await requestLang());
}
