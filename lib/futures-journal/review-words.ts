/**
 * The rule for tomorrow as the code says it, in English and Ukrainian: the one that stands when a model's own wording of
 * it does not pass, and the meaning a model is given to word it from. A rule describes a practice — a noun phrase, never
 * an order — so it reads the same whether a person keeps it or not.
 *
 * Pure.
 */

export type RuleTopic = "stop_first_minute" | "pause_after_loss" | "list_only" | "fewer_fees" | "size_from_risk";

export const RULE_TOPICS: readonly RuleTopic[] = ["stop_first_minute", "pause_after_loss", "list_only", "fewer_fees", "size_from_risk"];

type Wording = Readonly<Record<RuleTopic, (pauseMinutes: number) => string>>;

const EN: Wording = {
  stop_first_minute: () => "A stop on every entry within its first minute.",
  pause_after_loss: (minutes) => `After a loss, no new entry on that market for ${minutes} minutes.`,
  list_only: () => "Entries only from the list for the day.",
  fewer_fees: () => "Fewer entries, so the fees take less of the result.",
  size_from_risk: () => "The size of every entry counted from the risk at its stop.",
};

const UK: Wording = {
  stop_first_minute: () => "Стоп на кожен вхід у першу хвилину.",
  pause_after_loss: (minutes) => `Після мінуса — жодного нового входу на тому ринку ${minutes} хвилин.`,
  list_only: () => "Входи лише зі списку на день.",
  fewer_fees: () => "Менше входів — менше комісій із результату.",
  size_from_risk: () => "Розмір кожного входу — від ризику до стопа.",
};

export const RULE_WORDS: Readonly<{ meaning: Readonly<Record<RuleTopic, string>>; en: Wording; uk: Wording }> = {
  /* What a model is told the rule is about: it words it in its own way, as a practice, never as an order. */
  meaning: {
    stop_first_minute: "a stop placed on every entry within its first minute",
    pause_after_loss: "after a losing trade, no new entry on the same market for the pause given",
    list_only: "entries only from the person's own list for the day",
    fewer_fees: "fewer entries, so that fees take less of the result",
    size_from_risk: "the size of each entry counted from the dollars at risk at its stop",
  },
  en: EN,
  uk: UK,
};
