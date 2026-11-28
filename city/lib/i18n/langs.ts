/**
 * The languages of the city and the one rule that picks among them, with nothing of React in it: the route entry's
 * boot script, the server page and the tests read it as it is. The store and the hooks are `./lang.ts`.
 */

export const LANGS = ['en', 'uk'] as const;
export type Lang = (typeof LANGS)[number];

export const DEFAULT_LANG: Lang = 'en';
export const LANG_KEY = 'ryntra.city.lang';
/**
 * The person's kept choice, mirrored where the server reads it: the page is painted in the language from
 * its first frame, never English first and the person's language a moment later. The device keeps the choice itself
 * (`LANG_KEY`); this cookie only repeats it — the boot script writes it on every visit that has a choice, `setLang` on a
 * switch.
 */
export const LANG_COOKIE = 'ryntra_city_lang';
/** The class the boot script puts on <html> while the words wait for a language other than the server's. */
export const LANG_WAIT_CLASS = 'city-lang-wait';

/** The two letters on the switch. */
export const LANG_LABEL: Readonly<Record<Lang, string>> = { en: 'EN', uk: 'UA' };
/** The tag `Intl` formats numbers and dates with. */
export const LANG_LOCALE: Readonly<Record<Lang, string>> = { en: 'en-US', uk: 'uk-UA' };

/** A language code as a link, a browser or the storage writes it («uk», «uk-UA», «UA», «ua»), or null. */
export function langOf(code: string | null | undefined): Lang | null {
  if (typeof code !== 'string') return null;
  const head = code.trim().toLowerCase().split(/[-_]/)[0];
  if (head === 'ua') return 'uk';
  return (LANGS as readonly string[]).includes(head) ? (head as Lang) : null;
}

/**
 * The one rule: a `?lang=` link (it names the language on purpose and becomes the new choice), the kept choice, the
 * device's languages in its order, English.
 */
export function pickLang(input: Readonly<{ stored?: string | null; param?: string | null; device?: readonly string[] }>): Lang {
  const param = langOf(input.param);
  if (param) return param;
  const stored = langOf(input.stored);
  if (stored) return stored;
  for (const code of input.device ?? []) {
    const lang = langOf(code);
    if (lang) return lang;
  }
  return DEFAULT_LANG;
}

/**
 * The languages a request's `Accept-Language` names, best first (its weights, then its order): what the browser's
 * `navigator.languages` says to the page, as the server hears it.
 */
export function langsOfHeader(header: string | null | undefined): string[] {
  if (typeof header !== 'string' || !header.trim()) return [];
  return header
    .split(',')
    .map((part, at) => {
      const [code = '', ...params] = part.trim().split(';');
      const q = params.map((one) => one.trim()).find((one) => one.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return { code: code.trim(), weight: Number.isFinite(weight) ? weight : 0, at };
    })
    .filter((one) => one.code && one.code !== '*' && one.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.at - b.at)
    .map((one) => one.code);
}

/**
 * The language the server paints a page in — the same rule as the browser's, from what a request carries:
 * the kept choice the cookie mirrors (a `?lang=` link is made one by the middleware), then the languages the browser
 * names, then English. The browser keeps the last word (`hydrateLang`); where the two differ — a choice made before the
 * cookie existed — the boot script hides the words for the frame, as before.
 */
export function serverLang(input: Readonly<{ cookie?: string | null; acceptLanguage?: string | null }>): Lang {
  return pickLang({ stored: input.cookie ?? null, device: langsOfHeader(input.acceptLanguage) });
}

/** The cookie's own line: a year, the whole site, sent with a link followed from elsewhere. */
export function langCookie(lang: Lang): string {
  return `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * The boot script for the route entry, run before the first paint: it picks the language with the same rule and, when
 * it is not the one the server painted (`painted`, English for a page that knows nothing of the person), keeps the
 * city's words hidden until the browser has painted them in it (no flash of the other language). It mirrors the kept
 * choice into the cookie, so the next page comes from the server in it. `hydrateLang()` lifts the class; a page whose
 * script never runs lifts it after a second and a half anyway.
 */
export function langBootScript(painted: Lang = DEFAULT_LANG): string {
  const wait = JSON.stringify(LANG_WAIT_CLASS);
  return `(function(){try{var L=${JSON.stringify(LANGS)};function o(c){if(typeof c!=="string")return null;var h=c.trim().toLowerCase().split(/[-_]/)[0];if(h==="ua")h="uk";return L.indexOf(h)>=0?h:null}var p=null;try{p=o(new URLSearchParams(location.search).get("lang"))}catch(e){}var s=null;try{s=o(localStorage.getItem(${JSON.stringify(LANG_KEY)}))}catch(e){}var l=p||s;if(l){try{document.cookie=${JSON.stringify(`${LANG_COOKIE}=`)}+l+${JSON.stringify('; path=/; max-age=31536000; samesite=lax')}}catch(e){}}if(!l){var d=navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language];for(var i=0;i<d.length&&!l;i++)l=o(d[i])}l=l||"en";var r=document.documentElement;r.lang=l;r.dir="ltr";if(l!==${JSON.stringify(painted)}){r.classList.add(${wait});setTimeout(function(){r.classList.remove(${wait})},1500)}}catch(e){}})();`;
}

/** The boot script of a page the server paints in English. */
export const LANG_BOOT_SCRIPT = langBootScript(DEFAULT_LANG);
