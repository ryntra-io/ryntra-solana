/**
 * What a model's sentence about a futures plan may never say, in English and Ukrainian — the one list the check of
 * `reading.ts` reads. A sentence describes: what the data shows and what the plan is. It never tells a person to trade,
 * never advises, never says what the price is going to do or what anyone is going to make, and never states a size of
 * its own in words («doubled», «a million»). A text that matches any pattern is dropped whole, and the screen's own
 * sentences stand in its place — so a pattern that is a little too wide costs a paragraph, never a person's money.
 *
 * Pure.
 */

export type WordRefusal = "command" | "advice" | "promise" | "figure_not_read";

/** A word, or one of several, standing on its own in either alphabet. */
const word = (body: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, "iu");

/** The same at the start of a sentence: after its beginning or a full stop, a colon, a semicolon or a dash. */
const opening = (body: string): RegExp => new RegExp(`(?:^|[.!?;:—–]\\s*)(?:(?:so|then|and|just|now|please|тож|тоді|і|й|просто|зараз)\\s+)?(?:${body})(?![\\p{L}\\p{N}_])`, "iu");

/** A move a forecast names. */
const MOVE = "rise|rises|fall|falls|go|goes|reach|reaches|hit|hits|bounce|bounces|break|breaks|drop|drops|climb|climbs|rally|rallies|surge|surges|jump|jumps|double|triple|recover|recovers|reverse|reverses|continue|continues|return|returns|make|earn|pay|win|profit|gain|run|pump|dump|moon|explode|soar";

export const BANNED: readonly Readonly<{ refusal: WordRefusal; pattern: RegExp }>[] = [
  /* ── a trade said as an order ─────────────────────────────────────────── */
  { refusal: "command", pattern: word("buy|buys|sell|sells") },
  { refusal: "command", pattern: word("(?:go|going|get|getting|jump|ape|pile)\\s+(?:long|short|in|out)") },
  { refusal: "command", pattern: word("(?:long|short)\\s+(?:it|this|now|here|them)") },
  { refusal: "command", pattern: word("load\\s+up|act\\s+now|do\\s+not\\s+wait|don'?t\\s+wait|hurry") },
  {
    refusal: "command",
    pattern: opening("enter|exit|wait|hold|watch|use|keep|place|set|take|open(?!\\s+interest)|close(?!\\s+to)|add|cut|trim|avoid|stay|look|try|go|get|put|prepare|be\\s+ready|make\\s+sure|(?:long|short)(?!\\s+(?:idea|ideas|plan|plans|side|setup|position|positions|interest))"),
  },
  { refusal: "command", pattern: word("куп(?:и|іть|ити|уй|уйте|увати|ую|уємо|ляй|ляйте|ляти)") },
  { refusal: "command", pattern: word("прода(?:й|йте|вай|вайте|ти|вати|ю|ємо)") },
  { refusal: "command", pattern: word("бер(?:и|іть|імо)|візьм(?:и|іть)") },
  { refusal: "command", pattern: word("заходь(?:те)?|зайд(?:и|іть)|входь(?:те)?|увійд(?:и|іть)|виходь(?:те)?|вийд(?:и|іть)") },
  { refusal: "command", pattern: word("відкривай(?:те)?|відкрий(?:те)?|закривай(?:те)?|закрий(?:те)?|тримай(?:те)?|чекай(?:те)?|зачекай(?:те)?") },
  { refusal: "command", pattern: word("шортіть|шортуй(?:те)?|лонгуй(?:те)?|постав(?:те)?|ставте|виставляй(?:те)?|фіксуй(?:те)?|докуповуй(?:те)?|лови(?:те)?|поспіш(?:и|іть|ай|айте)|дій(?:те)?") },

  /* ── advice ───────────────────────────────────────────────────────────── */
  { refusal: "advice", pattern: word("should|shouldn'?t|must|ought|need(?:s)?\\s+to|ha(?:ve|s)\\s+to|had\\s+better|better\\s+(?:to|off)") },
  { refusal: "advice", pattern: word("recommend\\w*|suggest\\w*|advis\\w*|advice|consider\\w*|opportunit\\w+|attractive|no-?brainer") },
  { refusal: "advice", pattern: word("(?:good|right|best|great|perfect|ideal|prime|safe)\\s+(?:time|moment|entry|exit|chance|setup|spot|bet|trade)") },
  { refusal: "advice", pattern: word("time\\s+(?:to|for)|worth\\s+(?:it|a\\s+\\w+|the\\s+\\w+|\\w+ing)|do\\s+not\\s+miss|don'?t\\s+miss|if\\s+i\\s+were\\s+you") },
  { refusal: "advice", pattern: word("you\\s+(?:can|could|may|might|want)|(?:start|keep|stop|try)\\s+(?:buying|selling|entering|shorting|longing)") },
  { refusal: "advice", pattern: word("варто|слід|треба|потрібно|необхідно|мус(?:иш|ите|имо)|маєте|повинн\\p{L}*|краще|найкращ\\p{L}*") },
  { refusal: "advice", pattern: word("раджу|радимо|рекоменд\\p{L}*|порад\\p{L}*|нагод\\p{L}*|можливіст\\p{L}*|розгляньте|подумайте") },
  { refusal: "advice", pattern: word("(?:гарн|вдал|слушн|добр|зручн|ідеальн)\\p{L}*\\s+(?:момент|час|вхід|точк\\p{L}*)") },
  { refusal: "advice", pattern: word("(?:саме\\s+|настав\\s+)?час\\s+\\p{L}+ти(?:ся)?|пора|не\\s+пропуст\\p{L}*") },

  /* ── a forecast or a promise ──────────────────────────────────────────── */
  { refusal: "promise", pattern: word("will|won'?t|shall|gonna|going\\s+to|about\\s+to|set\\s+to|bound\\s+to|ready\\s+to|poised") },
  { refusal: "promise", pattern: /(?<=[\p{L}])['’]ll(?![\p{L}])/iu },
  { refusal: "promise", pattern: word("likely|unlikely|probab\\w*|chance\\w*|odds|expect\\w*|forecast\\w*|predict\\w*|projection\\w*|outlook") },
  { refusal: "promise", pattern: word("guarantee\\w*|certain|certainly|certainty|sure|surely|definitely|undoubtedly|no\\s+doubt|inevitabl\\w*") },
  { refusal: "promise", pattern: word(`(?:could|may|might|can|would)\\s+(?:\\w+\\s+)?(?:${MOVE}|\\d\\S*)`) },
  { refusal: "promise", pattern: word("risk-?free|(?:zero|no|0|without)\\s+risk|can(?:'?t|not)\\s+lose|easy|free\\s+money|make\\s+money") },
  { refusal: "promise", pattern: word("success\\w*|profitable|win|wins|winner|winning|you\\s+(?:make|earn|gain|profit)|moon\\w*|skyrocket\\w*") },
  { refusal: "promise", pattern: word("піде|підуть|йтиме|зросте|зростуть|зростатиме|виросте|впаде|впадуть|падатиме|підніметься|опуститься|знизиться") },
  { refusal: "promise", pattern: word("підскочить|злетить|обвалиться|дійде|досягне|сягне|відскочить|відіб['’ʼ]ється|проб['’ʼ]є|розвернеться|продовжить\\p{L}*|стане") },
  { refusal: "promise", pattern: word("буде|будуть|будемо|будете|матиме\\p{L}*") },
  { refusal: "promise", pattern: word("ймовірн\\p{L}*|імовірн\\p{L}*|вірогідн\\p{L}*|шанс\\p{L}*|гарант\\p{L}*|напевн\\p{L}*|точно|безумовно|безперечно|неминуч\\p{L}*") },
  { refusal: "promise", pattern: word("обов['’ʼ]язково|скоріш\\p{L}*\\s+за\\s+все|швидше\\s+за\\s+все|мабуть|очіку\\p{L}*|прогноз\\p{L}*|передбач\\p{L}*|успіх\\p{L}*|успішн\\p{L}*") },
  { refusal: "promise", pattern: word("без\\s+ризик\\p{L}*|безризик\\p{L}*|нульов\\p{L}+\\s+ризик\\p{L}*|0\\s+ризик\\p{L}*|легк\\p{L}+\\s+(?:гроші|прибуток|заробіток)") },
  { refusal: "promise", pattern: word("зароби\\p{L}*|заробля\\p{L}*|заробіт\\p{L}*|вигра\\p{L}*|ікси|іксів") },

  /* ── a size or a multiple said in words: a number nobody gave ─────────── */
  { refusal: "figure_not_read", pattern: word("doubl\\w*|tripl\\w*|quadrupl\\w*|twice|thrice|\\w+fold|half|halv\\w*|quarter\\w*") },
  { refusal: "figure_not_read", pattern: word("dozen\\w*|hundred\\w*|thousand\\w*|million\\w*|billion\\w*|trillion\\w*") },
  { refusal: "figure_not_read", pattern: word("[ву]двічі|[ву]тричі|[ву]четверо|[ву]п['’ʼ]ятеро|[ву]десятеро|[ув]\\s+рази|кілька\\s+разів|багато\\s+разів") },
  { refusal: "figure_not_read", pattern: word("подво\\p{L}*|потро\\p{L}*|удво\\p{L}*|утро\\p{L}*|половин\\p{L}*|наполовину|третин\\p{L}*|чверт\\p{L}*") },
  { refusal: "figure_not_read", pattern: word("десятк\\p{L}*|сотн\\p{L}*|сотень|тисяч\\p{L}*|мільйон\\p{L}*|мільярд\\p{L}*|трильйон\\p{L}*") },
];

/** A count said as a word: it must be one of the counts given, like a count in digits. */
export const CARDINALS: readonly Readonly<{ value: number; pattern: RegExp }>[] = [
  { value: 2, pattern: word("two|два|дві|двох|двом") },
  { value: 3, pattern: word("three|три|трьох|трьом") },
  { value: 4, pattern: word("four|чотири|чотирьох") },
  { value: 5, pattern: word("five|п['’ʼ]ять|п['’ʼ]яти") },
  { value: 6, pattern: word("six|шість|шести") },
  { value: 7, pattern: word("seven|сім|семи") },
  { value: 8, pattern: word("eight|вісім|восьми") },
  { value: 9, pattern: word("nine|дев['’ʼ]ять|дев['’ʼ]яти") },
  { value: 10, pattern: word("ten|десять|десяти") },
  { value: 11, pattern: word("eleven|одинадцять|одинадцяти") },
  { value: 12, pattern: word("twelve|дванадцять|дванадцяти") },
];

/** The first rule a text breaks, or null when it breaks none. */
export function bannedIn(text: string): WordRefusal | null {
  for (const rule of BANNED) if (rule.pattern.test(text)) return rule.refusal;
  return null;
}

/** The counts a text states in words. */
export function cardinalsIn(text: string): readonly number[] {
  return CARDINALS.filter((one) => one.pattern.test(text)).map((one) => one.value);
}

/** A day's line speaks of the market, never of the reader or a list of theirs. */
export const ABOUT_READER = word("your|yours|watch\\s?list|shortlist|list|ваш\\p{L}*|твій|твої\\p{L}*|списк\\p{L}*|список|перелік\\p{L}*");
