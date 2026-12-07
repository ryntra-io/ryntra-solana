import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The microphone's words in the agent's line, English and Ukrainian. Each state is one short line beside the field.
 * Words files import nothing but the dictionaries.
 */
export const VOICE = words(
  {
    speak: 'Say it',
    stop: 'Stop',
    starting: 'Opening the mic…',
    listening: 'Listening…',
    recording: (clock: string, credits: string) => `Listening ${clock} · ${credits}`,
    credits: (n: number) => `${n} ${n === 1 ? 'credit' : 'credits'}`,
    hearing: 'Hearing you…',
    recognized: 'Got it — check and send',
    denied: 'Microphone blocked',
    missed: "Didn't catch that — try again",
    nomic: 'No microphone found',
    noCredits: 'Not enough credits for voice',
    failed: 'Voice is off — type it',
  },
  {
    speak: 'Сказати голосом',
    stop: 'Зупинити',
    starting: 'Вмикаю мікрофон…',
    listening: 'Слухаю…',
    recording: (clock: string, credits: string) => `Слухаю ${clock} · ${credits}`,
    credits: (n: number) => {
      const tens = n % 100;
      const ones = n % 10;
      const word = tens >= 11 && tens <= 14 ? 'кредитів' : ones === 1 ? 'кредит' : ones >= 2 && ones <= 4 ? 'кредити' : 'кредитів';
      return `${n} ${word}`;
    },
    hearing: 'Розбираю слова…',
    recognized: 'Розпізнано — перевір і надішли',
    denied: 'Мікрофон заборонено',
    missed: 'Не розчув — скажи ще раз',
    nomic: 'Мікрофона не знайдено',
    noCredits: 'Бракує кредитів на голос',
    failed: 'Голос недоступний — напиши',
  },
);
