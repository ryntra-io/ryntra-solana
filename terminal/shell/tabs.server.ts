import 'server-only';

import { cookies } from 'next/headers';
import { PHONE_TABS_COOKIE, parsePhoneTabs, type PhoneTabId } from './phone-tabs.ts';

/**
 * The phone's tab bar a request asks for: the person's own five, as the cookie mirrors the device's choice, or
 * the default bar. The frame paints it from the first frame, so the bar never changes as the page loads.
 */
export async function requestPhoneTabs(): Promise<PhoneTabId[]> {
  const jar = await cookies();
  return parsePhoneTabs(jar.get(PHONE_TABS_COOKIE)?.value ?? null);
}
