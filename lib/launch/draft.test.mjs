import assert from "node:assert/strict";
import test from "node:test";

import { checkLaunchForm } from "./form.ts";
import {
  cleanDescription,
  cleanName,
  fallbackDraftFromIdea,
  fitUtf8Bytes,
  launchDraftOpen,
  normalizeSymbol,
  parseDraftJson,
  safeEmblemPrompt,
  toTickerAscii,
} from "./draft.ts";
import { launchIdeaOf } from "../../terminal/shell/ask-live.ts";

test("launchIdeaOf detects conceptual launch prompts in UK/EN and keeps explicit named/tickered launches instant", () => {
  assert.equal(launchIdeaOf("Запусти токен про кота-космонавта"), "кота-космонавта");
  assert.equal(launchIdeaOf("Launch a token about a space cat"), "a space cat");
  assert.equal(launchIdeaOf("Створи мемкоїн про українського пса в пул о 20:00"), "українського пса");
  assert.equal(launchIdeaOf("Запусти токен про кота-космонавта і тримай мої монети вище ×2 до літа"), "кота-космонавта");
  assert.equal(launchIdeaOf("launch a token cute pixel frog drinking espresso"), "cute pixel frog drinking espresso");

  // Explicit named/tickered launches stay instant non-AI commands.
  assert.equal(launchIdeaOf("launch $MOON"), null);
  assert.equal(launchIdeaOf("запусти мені токен Neon Fox $NFOX"), null);
  assert.equal(launchIdeaOf("launch Kite"), null);
  assert.equal(launchIdeaOf("запусти мені токен Kite і тримай мої монети вище ×2 до літа"), null);
  assert.equal(launchIdeaOf("запусти токен під назвою Kite"), null);
  assert.equal(launchIdeaOf("запусти токен під назвою Космонавт Кіт Супер Зірка"), null);
  assert.equal(launchIdeaOf("запусти токен з назвою Космонавт"), null);
});

test("parseDraftJson validates through checkLaunchForm, strips leading prepositions, enforces 32 UTF-8 bytes, and rejects borrowed brands", () => {
  const valid = parseDraftJson(
    '```json\n{"name":"про Космо Кіт","symbol":"$kcat","description":"Кіт у скафандрі підкорює орбіту Solana.","imagePrompt":"Minimalist space cat helmet emblem"}\n```',
  );
  assert.ok(valid);
  assert.equal(valid.name, "Космо Кіт");
  assert.equal(valid.symbol, "KCAT");
  assert.ok(new TextEncoder().encode(valid.name).length <= 32);

  // Borrowed brand rejected.
  assert.equal(
    parseDraftJson('{"name":"Solana","symbol":"SOL","description":"Official","imagePrompt":"logo"}'),
    null,
  );
  // Financial promise stripped from description rather than leaking.
  const promised = parseDraftJson(
    '{"name":"Orbit Cat","symbol":"ORBIT","description":"Guaranteed 100x profit coin!","imagePrompt":"cat"}',
  );
  assert.ok(promised);
  assert.equal(promised.description, "");
});

test("fallbackDraftFromIdea always produces a valid Launch form even for long Ukrainian ideas", () => {
  const uk = fallbackDraftFromIdea("кота-космонавта на орбіті Марса з лазером", "uk", 0);
  assert.ok(new TextEncoder().encode(uk.name).length <= 32);
  assert.ok(!/^про\s/i.test(uk.name));
  assert.match(uk.symbol, /^[A-Z0-9]{2,10}$/);
  assert.deepEqual(
    checkLaunchForm({
      name: uk.name,
      symbol: uk.symbol,
      description: uk.description,
      x: "",
      telegram: "",
      website: "",
    }).problems,
    {},
  );

  const en = fallbackDraftFromIdea("a space cat", "en", 1);
  assert.deepEqual(
    checkLaunchForm({
      name: en.name,
      symbol: en.symbol,
      description: en.description,
      x: "",
      telegram: "",
      website: "",
    }).problems,
    {},
  );
});

test("helpers respect UTF-8 byte boundary, Cyrillic transliteration, and open-by-default kill switch", () => {
  assert.ok(new TextEncoder().encode(fitUtf8Bytes("Космонавт-Кіт-Завойовник-Галактики", 24)).length <= 24);
  assert.equal(cleanName("about a space cat"), "space cat");
  assert.equal(toTickerAscii("Кіт"), "KIT");
  assert.equal(normalizeSymbol("", "Космо Кіт"), "KOSKIT");
  assert.equal(launchDraftOpen({}), true);
  assert.equal(launchDraftOpen({ RYNTRA_LAUNCH_DRAFT: "closed" }), false);
  // Ukrainian promise words blocked with Unicode boundaries.
  assert.equal(cleanDescription("Гарантований прибуток без ризику!"), "");
  assert.equal(cleanDescription("Кіт у скафандрі летить до зірок."), "Кіт у скафандрі летить до зірок.");
  // Emblem prompt is strictly wrapped in server template & rejects borrowed brands.
  assert.match(safeEmblemPrompt("space cat helmet"), /^Minimalist centered square token emblem of space cat helmet,/);
  assert.equal(safeEmblemPrompt("Solana official logo"), "");
});
