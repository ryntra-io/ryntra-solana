import 'server-only';

import { headers } from 'next/headers';
import { narrowGuess } from './narrow-guess.ts';

/** Whether the request comes from a phone, as the browser says of itself (`narrow-guess.ts`). */
export async function requestNarrow(): Promise<boolean> {
  const asked = await headers();
  return narrowGuess(asked.get('sec-ch-ua-mobile'), asked.get('user-agent'));
}
