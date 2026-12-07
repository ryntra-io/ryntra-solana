'use client';

import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Chip, Kick, SwitchRow } from '@/terminal/ui';
import { useWhere } from './frame';
import { PHONE_TAB_IDS, PHONE_TAB_MAX, tabOn, tabsShown, toggledTabs } from './phone-tabs';
import { usePhoneTabs } from './usePhoneTabs';
import { PHONE_TAB_WORDS, SHELL } from './words';
import s from './shell.module.css';

/**
 * «Tabs at the bottom»: the person picks the bar's five from every tab whose screen is on. Five on, a sixth
 * waits — its switch rests and one line says what to do; the last one on never goes. The choice holds on this device.
 */
export function TabsPicker() {
  const { view } = useWhere();
  const { tabs, setTabs } = usePhoneTabs();
  const names = useWords(PHONE_TAB_WORDS);
  const w = useWords(SHELL);
  const lang = useLang();
  const on = tabsShown(tabs, view);
  const full = on.length >= PHONE_TAB_MAX;
  const offered = PHONE_TAB_IDS.filter((id) => tabOn(id, view));
  return (
    <div className={s.picker} data-terminal="tabs-picker">
      <div className={s.pickerHead}>
        <Kick>{w.tabsPick}</Kick>
        <Chip>{w.tabsCount(digits(String(on.length), lang))}</Chip>
      </div>
      {full ? (
        <p className={s.pickerNote} role="status">
          {w.tabsFull}
        </p>
      ) : null}
      {offered.map((id) => {
        const chosen = on.includes(id);
        return (
          <div key={id} className={s.pickerRow} data-tab={id}>
            <SwitchRow label={names[id]} on={chosen} disabled={chosen ? on.length <= 1 : full} onChange={() => setTabs(toggledTabs(on, id))} />
          </div>
        );
      })}
    </div>
  );
}
