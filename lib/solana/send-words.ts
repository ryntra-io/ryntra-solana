/**
 * The Ukrainian words of a transfer's «Перевірка», as the server states them (`send-check.ts`): every sentence the
 * check can say — a named risk, why a transfer is not ready, that it cannot be sent — keyed by its English, the
 * canonical text. A sentence with no Ukrainian here throws rather than mixing languages.
 */
export const SEND_CHECK_UK: Readonly<Record<string, string>> = {
  "This transfer cannot be sent.":
    "Цей переказ неможливо надіслати.",
  "This token cannot be transferred at all.":
    "Цей токен неможливо переказувати взагалі.",
  "The issuer has paused transfers of this token.":
    "Емітент призупинив перекази цього токена.",
  "Your account for this token is frozen, so nothing can leave it.":
    "Твій account для цього токена заморожено, тож із нього нічого не піде.",
  "Your account for this token could not be read.":
    "Твій account для цього токена не вдалося прочитати.",
  "The recipient's account for this token is frozen.":
    "Account отримувача для цього токена заморожено.",
  "New accounts for this token start frozen, so the recipient may not be able to spend it.":
    "Нові accounts для цього токена створюються замороженими, тож отримувач може не змогти ним скористатися.",
  "This token requires a confidential transfer, which Ryntra cannot build.":
    "Цей токен вимагає конфіденційного переказу, який Ryntra не будує.",
  "This token supports hidden balances. This transfer is a public one.":
    "Цей токен підтримує приховані баланси. Цей переказ — публічний.",
  "The issuer runs its own code on every transfer of this token.":
    "Емітент виконує власний код на кожному переказі цього токена.",
  "The issuer runs its own code on this token and it could not be resolved.":
    "Емітент виконує власний код на цьому токені, і його не вдалося розібрати.",
  "The issuer can move this token out of any account, including the recipient's.":
    "Емітент може вивести цей токен з будь-якого account, зокрема з account отримувача.",
  "The issuer can freeze this token in any account, including the recipient's.":
    "Емітент може заморозити цей токен у будь-якому account, зокрема в account отримувача.",
  "The issuer keeps a fee out of every transfer of this token.":
    "Емітент утримує комісію з кожного переказу цього токена.",
  "This token may require a memo, and that could not be read.":
    "Цей токен може вимагати memo, і це не вдалося прочитати.",
  "The recipient's account requires a memo with every transfer.":
    "Account отримувача вимагає memo при кожному переказі.",
  "This token has a feature Ryntra does not yet understand.":
    "Цей токен має властивість, якої Ryntra ще не розуміє.",
  "Sending is turned off right now.":
    "Надсилання зараз вимкнено.",
  "This transfer would fail on the network right now.":
    "Просто зараз цей переказ не пройшов би в мережі.",
  "The network fee for this transfer could not be read.":
    "Комісію мережі за цей переказ не вдалося прочитати.",
  "The cost of setting up the recipient's account could not be read.":
    "Вартість створення account отримувача не вдалося прочитати.",
  "This transfer does something Ryntra cannot explain, so it will not be sent.":
    "Цей переказ робить те, чого Ryntra не може пояснити, тож він не буде надісланий.",
  "Ryntra could not produce a signed record for this transfer.":
    "Ryntra не змогла створити підписаний запис про цей переказ.",
  "Sending is unavailable right now. Try again later.":
    "Надсилання зараз недоступне. Спробуй пізніше.",
  "The network could not check this transfer. Review it again.":
    "Мережа не змогла перевірити цей переказ. Перевір його ще раз.",
  "This transfer did not pass Ryntra's checks.":
    "Цей переказ не пройшов перевірок Ryntra.",
  "This transfer cannot succeed as built.":
    "Цей переказ у такому вигляді не може виконатися.",
  "Ryntra cannot yet explain how this token moves.":
    "Ryntra ще не може пояснити, як рухається цей токен.",
  "The network fee could not be read. Review it again.":
    "Комісію мережі не вдалося прочитати. Перевір переказ ще раз.",
  "This transfer is not ready to send.":
    "Цей переказ ще не готовий до надсилання.",
};

/** The Ukrainian of one sentence of the check; throws when it has none. */
export function sendCheckUkrainian(english: string): string {
  const text = SEND_CHECK_UK[english];
  if (text === undefined) throw new Error(`The transfer check has no Ukrainian for: ${english}`);
  return text;
}
