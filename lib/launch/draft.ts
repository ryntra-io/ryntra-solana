/**
 * Launch a coin from one sentence («Запусти токен про кота-космонавта», «Launch a token about a space cat»).
 *
 * Pure contract, prompt builder, strict JSON parser, validator (against `checkLaunchForm`: 32 UTF-8 byte name cap,
 * ASCII ticker, no borrowed brands, no offensive words, no financial promises), and deterministic safe fallback.
 * Never touches signing, fees, or launch mechanics.
 */

import { launchNameHits } from "../core/launch/moderation.ts";
import { isOffensiveName } from "../spot/offensive-names.ts";
import { checkLaunchForm, DESCRIPTION_MAX, NAME_MAX, SYMBOL_MAX } from "./form.ts";

export const DRAFT_SWITCH_ENV = "RYNTRA_LAUNCH_DRAFT";
export const DRAFT_IMAGE_SWITCH_ENV = "RYNTRA_LAUNCH_DRAFT_IMAGE";
export const DRAFT_IDEA_MAX = 140;

export type DraftLang = "en" | "uk";

export type LaunchDraftPicture = Readonly<{
  url: string;
  base64: string;
  bytes: number;
}>;

export type LaunchDraft = Readonly<{
  name: string;
  symbol: string;
  description: string;
  picture: LaunchDraftPicture | null;
}>;

export type RawLaunchDraft = Readonly<{
  name: string;
  symbol: string;
  description: string;
  imagePrompt: string;
}>;

/** Open by default when a model key is present; `RYNTRA_LAUNCH_DRAFT=closed` shuts it off without a release. */
export function launchDraftOpen(env: Readonly<Record<string, string | undefined>>): boolean {
  return (env[DRAFT_SWITCH_ENV] ?? "").trim().toLowerCase() !== "closed";
}

export function launchDraftImageOpen(env: Readonly<Record<string, string | undefined>>): boolean {
  return launchDraftOpen(env) && (env[DRAFT_IMAGE_SWITCH_ENV] ?? "").trim().toLowerCase() !== "closed";
}

const LEAD_PREPOSITION = /^(?:про|about|on|for|для|на тему|із|з|with|featuring|inspired by|based on|a|an|the)\s+/iu;
// Unicode-aware boundaries: JS `\b` is ASCII-only and would miss Ukrainian promise words.
const PROMISE_WORDS = /(?<![\p{L}\p{N}])(?:guaranteed|100x|1000x|to the moon|financial advice|risk[- ]?free|profit|гарант\p{L}*|прибут\p{L}*|без ризик\p{L}*)(?![\p{L}\p{N}])/iu;

const encoder = new TextEncoder();

/** Cuts a string cleanly at whole characters so its UTF-8 encoding never exceeds `maxBytes`. */
export function fitUtf8Bytes(value: string, maxBytes: number): string {
  const clean = value.replace(/\s+/gu, " ").trim();
  if (encoder.encode(clean).length <= maxBytes) return clean;
  let out = "";
  for (const ch of clean) {
    if (encoder.encode(out + ch).length > maxBytes) break;
    out += ch;
  }
  return out.trim();
}

const CYR_MAP: Readonly<Record<string, string>> = {
  а: "A", б: "B", в: "V", г: "H", ґ: "G", д: "D", е: "E", є: "YE", ж: "ZH", з: "Z",
  и: "Y", і: "I", ї: "YI", й: "Y", к: "K", л: "L", м: "M", н: "N", о: "O", п: "P",
  р: "R", с: "S", т: "T", у: "U", ф: "F", х: "KH", ц: "TS", ч: "CH", ш: "SH", щ: "SHCH",
  ь: "", ю: "YU", я: "YA", ы: "Y", э: "E", ё: "YO", ъ: "",
};

/** Transliterates Ukrainian/Latin words into clean uppercase ASCII letters/digits for a valid ticker. */
export function toTickerAscii(input: string): string {
  let out = "";
  for (const ch of input.toLowerCase()) {
    if (ch >= "a" && ch <= "z") out += ch.toUpperCase();
    else if (ch >= "0" && ch <= "9") out += ch;
    else if (CYR_MAP[ch] !== undefined) out += CYR_MAP[ch];
  }
  return out;
}

export function normalizeSymbol(raw: string, fallbackName: string): string {
  const cleaned = toTickerAscii(raw.replace(/^\$+/u, "")).slice(0, 6);
  if (cleaned.length >= 2 && cleaned.length <= SYMBOL_MAX) return cleaned;
  const words = fallbackName
    .split(/[\s-]+/u)
    .map((w) => toTickerAscii(w))
    .filter(Boolean);
  if (words.length >= 2) {
    const joined = (words[0]!.slice(0, 3) + words[1]!.slice(0, 3)).slice(0, 6);
    if (joined.length >= 2) return joined;
  }
  const single = (words[0] ?? "COIN").slice(0, 5);
  return single.length >= 2 ? single : "COIN";
}

export function cleanName(raw: string): string {
  let name = raw.replace(/^["'«»“”]+|["'«»“”]+$/gu, "").replace(/\s+/gu, " ").trim();
  // Never leave a leading descriptive preposition ("про кота..." / "about a space cat").
  for (let i = 0; i < 3; i += 1) {
    const next = name.replace(LEAD_PREPOSITION, "").trim();
    if (next === name) break;
    name = next;
  }
  return fitUtf8Bytes(name, Math.min(28, NAME_MAX));
}

export function cleanDescription(raw: string): string {
  const single = raw.replace(/\s+/gu, " ").trim();
  const capped = [...single].slice(0, DESCRIPTION_MAX).join("").trim();
  if (!capped || PROMISE_WORDS.test(capped)) return "";
  return capped;
}

/** Sanitizes an emblem subject into short clean ASCII visual keywords and wraps it in a fixed server template. */
export function safeEmblemPrompt(rawSubject: string): string {
  const subject = rawSubject
    .replace(/[^A-Za-z0-9\s-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 60)
    .trim();
  if (subject.length < 3) return "";
  if (isOffensiveName(subject) || launchNameHits({ name: subject, symbol: "SAFE" }).length > 0) return "";
  return `Minimalist centered square token emblem of ${subject}, clean geometric editorial icon on deep graphite background, crisp amber rim lighting, high contrast, zero text, zero letters, zero logos.`;
}

/** Validates a proposed draft through the exact Launch form rules (`lib/launch/form.ts`). */
export function validateDraft(candidate: RawLaunchDraft): RawLaunchDraft | null {
  const name = cleanName(candidate.name);
  const symbol = normalizeSymbol(candidate.symbol, name);
  const description = cleanDescription(candidate.description);
  const imagePrompt = safeEmblemPrompt(candidate.imagePrompt);
  if (!name || !symbol) return null;
  const check = checkLaunchForm({
    name,
    symbol,
    description,
    x: "",
    telegram: "",
    website: "",
  });
  if (Object.keys(check.problems).length > 0) return null;
  return { name, symbol, description, imagePrompt };
}

/** Parses strict JSON returned by the LLM (tolerating fenced code blocks) and validates every Launch invariant. */
export function parseDraftJson(rawText: string): RawLaunchDraft | null {
  const trimmed = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const name = typeof obj.name === "string" ? obj.name : "";
  const symbol = typeof obj.symbol === "string" ? obj.symbol : "";
  const description = typeof obj.description === "string" ? obj.description : "";
  const imagePrompt = typeof obj.imagePrompt === "string" ? obj.imagePrompt : "";
  return validateDraft({ name, symbol, description, imagePrompt });
}

export function draftSystemPrompt(lang: DraftLang): string {
  const language = lang === "uk" ? "Ukrainian" : "English";
  return [
    "You draft an original Solana meme/community coin concept for a human creator who will review, edit, and sign it themselves.",
    "Return ONLY a single valid JSON object with keys: name, symbol, description, imagePrompt.",
    "- name: short catchy original coin name (1-2 words, <= 24 UTF-8 bytes, Title Case, NEVER copy leading prepositions like 'про' or 'about', NEVER imitate existing coins/brands/celebrities).",
    "- symbol: 3-6 uppercase ASCII letters/digits (no $ sign), memorable and matching the name.",
    `- description: one crisp creative sentence in ${language} (<= 130 chars). No financial promises, no price targets, no 'guaranteed' or '100x'.`,
    "- imagePrompt: 2 to 6 plain English visual nouns/adjectives describing the emblem subject only (e.g. 'space cat astronaut helmet'), no sentences, no brand names, no text.",
  ].join("\n");
}

const STOP_WORDS = new Set([
  "про", "для", "на", "тему", "із", "зі", "з", "та", "і", "й", "у", "в", "до", "від", "що", "який", "яка", "яке",
  "about", "for", "with", "of", "the", "a", "an", "and", "in", "on", "to", "from", "featuring", "based", "inspired", "by",
]);

function titleWord(word: string): string {
  if (!word) return "";
  const [first, ...rest] = [...word];
  return `${first!.toLocaleUpperCase()}${rest.join("").toLocaleLowerCase()}`;
}

/**
 * Deterministic safe fallback when no LLM is keyed or the model answer fails validation:
 * turns an idea like «кота-космонавта» / «a space cat» into a clean, valid short name, ASCII ticker, and description
 * — never copying prepositions verbatim and never exceeding 32 UTF-8 bytes.
 */
export function fallbackDraftFromIdea(idea: string, lang: DraftLang, variant = 0): RawLaunchDraft {
  const clean = idea.replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/gu, " ").trim();
  const rawWords = clean
    .split(/[\s-]+/u)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w.toLowerCase()));

  const picked = rawWords.slice(0, 2);
  const suffixes = lang === "uk" ? ["", " Клуб", " Клан", " Зірка"] : ["", " Club", " Crew", " Star"];
  const suffix = suffixes[Math.abs(variant) % suffixes.length] ?? "";

  let baseName = picked.map(titleWord).join(" ");
  if (!baseName) baseName = lang === "uk" ? "Нова Іскра" : "Nova Spark";
  const nameCandidate = fitUtf8Bytes(`${baseName}${suffix}`.trim(), 24);
  const name = cleanName(nameCandidate) || (lang === "uk" ? "Нова Іскра" : "Nova Spark");
  const symbol = normalizeSymbol(picked.map((w) => toTickerAscii(w).slice(0, 3)).join(""), name);
  const desc =
    lang === "uk"
      ? cleanDescription(`Спільнотна монета, натхненна ідеєю: ${fitUtf8Bytes(clean || name, 90)}.`)
      : cleanDescription(`A community coin inspired by ${fitUtf8Bytes(clean || name, 90)}.`);
  // Keep ASCII subjects for emblem generation; skip garbled transliteration when no LLM translated a non-ASCII idea.
  const asciiSubject = /^[A-Za-z0-9\s-]+$/u.test(baseName) ? baseName : "";
  const valid = validateDraft({ name, symbol, description: desc, imagePrompt: asciiSubject });
  if (valid) return valid;
  return {
    name: lang === "uk" ? "Нова Іскра" : "Nova Spark",
    symbol: "SPARK",
    description: lang === "uk" ? "Нова монета спільноти на Solana." : "A new community coin on Solana.",
    imagePrompt: safeEmblemPrompt("glowing amber spark"),
  };
}
