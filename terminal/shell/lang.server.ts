import 'server-only';

import { cookies, headers } from 'next/headers';
import { LANG_COOKIE, serverLang, type Lang } from '../../city/lib/i18n/langs.ts';

/**
 * The language a request asks the terminal in: the person's kept choice the cookie mirrors, else the
 * languages the browser names, else English (`serverLang`). The frame paints every word in it and the page's tab says its
 * name in it — from the first frame, never English first.
 */
export async function requestLang(): Promise<Lang> {
  const [jar, head] = await Promise.all([cookies(), headers()]);
  return serverLang({ cookie: jar.get(LANG_COOKIE)?.value ?? null, acceptLanguage: head.get('accept-language') });
}
