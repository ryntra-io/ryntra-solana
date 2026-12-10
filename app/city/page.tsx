import type { Metadata, Viewport } from "next";

import { CityApp } from "@/city/components/CityApp";
import { LANG_BOOT_SCRIPT } from "@/city/lib/i18n/langs";
import { BUNDLED_CITY } from "@/city/lib/market/bundled";
import { PALETTE } from "@/city/lib/palette";
import { CITY_FONTS } from "@/city/styles/fonts";
import s from "@/city/styles/city.module.css";

import { buildCityMetadata, CITY_HOME_WORDS } from "../seo";

/* `/city` — Ryntra City at its own address once the terminal is the home page: the same city
   as it always was, its scene, its Arena and its windows. Hidden from people: no menu leads here, and `/city` leads to the Market (`terminal/shell/home.ts`) — the page answers only the
   link an early launch's creator hands their people (`/city?early=<mint>`), whose window stands here. Out of
   every index. With the terminal's switch closed `/city` leads to `/`, where the city still is. */

export const metadata: Metadata = { ...buildCityMetadata("/city"), robots: { index: false, follow: false } };

export const viewport: Viewport = { themeColor: PALETTE.inkDeep, viewportFit: "cover", maximumScale: 1 };

export default function Page() {
  return (
    <main className={`${s.root} ${CITY_FONTS.className}`} style={CITY_FONTS.style}>
      <script dangerouslySetInnerHTML={{ __html: LANG_BOOT_SCRIPT }} />
      <h1 className={s.hidden}>{CITY_HOME_WORDS.title}</h1>
      <CityApp initial={BUNDLED_CITY} />
    </main>
  );
}
