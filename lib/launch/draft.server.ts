import "server-only";

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import sharp from "sharp";
import { z } from "zod";

import type { ResponsesParseClient } from "../agent/model.ts";
import { providerClient } from "../agent/providers.ts";
import { assistantProviderOf, modelFor, PROVIDER_KEY_ENV } from "../assistant/models.ts";
import { IMAGE_MAX_BYTES, imageTypeOf } from "./form.ts";
import { checkLaunchImage } from "./image-check.server.ts";
import {
  DRAFT_IDEA_MAX,
  draftSystemPrompt,
  fallbackDraftFromIdea,
  launchDraftImageOpen,
  launchDraftOpen,
  validateDraft,
  type DraftLang,
  type LaunchDraft,
  type LaunchDraftPicture,
  type RawLaunchDraft,
} from "./draft.ts";

/**
 * Server-side one-sentence launch drafter:
 * 1. Calls the deployment's configured assistant provider (`openai` / `anthropic` / `openrouter`) through the unified
 *    `ResponsesParseClient` + strict Zod JSON schema (`zodTextFormat`), validated through `checkLaunchForm`.
 * 2. When `allowImage` is true, `OPENAI_API_KEY` is present, and `RYNTRA_LAUNCH_DRAFT_IMAGE !== "closed"`, generates a
 *    square emblem using ONLY the sanitized server-side template prompt (`safeEmblemPrompt`), compresses via `sharp`
 *    into a 512×512 WebP <= 256 KB, checks magic bytes and moderation, and returns a ready data-URI `Picture`.
 *    Never falls back to a cheap SVG.
 */

const TEXT_TIMEOUT_MS = 10_000;
const IMAGE_TIMEOUT_MS = 18_000;
const IMAGE_SIZE_PX = 512;

const LaunchDraftModelSchema = z
  .object({
    name: z.string().min(1).max(40),
    symbol: z.string().min(2).max(12),
    description: z.string().max(180),
    imagePrompt: z.string().max(80),
  })
  .strict();

function responsesClientFor(env: Readonly<Record<string, string | undefined>>): Readonly<{ client: ResponsesParseClient; model: string }> | null {
  const provider = assistantProviderOf(env);
  const model = modelFor("intent", env, provider).name;
  if (provider === "openai") {
    const apiKey = env[PROVIDER_KEY_ENV.openai]?.trim();
    if (!apiKey) return null;
    const client = new OpenAI({ apiKey, maxRetries: 0, timeout: TEXT_TIMEOUT_MS }) as unknown as ResponsesParseClient;
    return { client, model };
  }
  const client = providerClient(provider, env);
  return client ? { client, model } : null;
}

async function draftTextWithLlm(
  idea: string,
  lang: DraftLang,
  variant: number,
  env: Readonly<Record<string, string | undefined>>,
): Promise<RawLaunchDraft | null> {
  const resolved = responsesClientFor(env);
  if (!resolved) return null;

  const userPrompt =
    variant > 0
      ? `User idea: ${idea}\nGive a fresh, distinctly different creative variation #${variant + 1} (different name and ticker than an obvious first try).`
      : `User idea: ${idea}`;

  try {
    const response = await resolved.client.responses.parse(
      {
        model: resolved.model,
        instructions: draftSystemPrompt(lang),
        input: userPrompt,
        max_output_tokens: 450,
        text: { format: zodTextFormat(LaunchDraftModelSchema, "launch_draft") },
      },
      { timeout: TEXT_TIMEOUT_MS, maxRetries: 0 },
    );
    const parsed = LaunchDraftModelSchema.safeParse(response.output_parsed);
    if (!parsed.success) return null;
    return validateDraft(parsed.data);
  } catch {
    return null;
  }
}

async function generateDraftPicture(
  imagePrompt: string,
  allowImage: boolean,
  env: Readonly<Record<string, string | undefined>>,
): Promise<LaunchDraftPicture | null> {
  if (!allowImage || !launchDraftImageOpen(env)) return null;
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey || !imagePrompt) return null;

  try {
    const openai = new OpenAI({ apiKey, maxRetries: 0, timeout: IMAGE_TIMEOUT_MS });
    const response = await openai.images.generate({
      model: env.RYNTRA_LAUNCH_DRAFT_IMAGE_MODEL?.trim() || "gpt-image-1-mini",
      prompt: imagePrompt,
      size: "1024x1024",
      quality: "low",
      output_format: "webp",
      n: 1,
    });
    const b64 = response.data?.[0]?.b64_json;
    if (!b64) return null;

    const rawBytes = Buffer.from(b64, "base64");
    const webp = await sharp(rawBytes)
      .resize(IMAGE_SIZE_PX, IMAGE_SIZE_PX, { fit: "cover" })
      .webp({ quality: 82 })
      .toBuffer();

    const contentType = imageTypeOf(webp);
    if (!contentType || webp.byteLength > IMAGE_MAX_BYTES) return null;

    const base64 = webp.toString("base64");
    const mod = await checkLaunchImage({ base64, contentType }, { env, required: false });
    if (mod.state === "REFUSED" || mod.state === "UNREADABLE") return null;

    return {
      url: `data:${contentType};base64,${base64}`,
      base64,
      bytes: webp.byteLength,
    };
  } catch {
    return null;
  }
}

/** Generates a validated Launch draft (name, ticker, description, optional AI picture) from one sentence. */
export async function generateLaunchDraft(
  input: Readonly<{ idea: string; lang: DraftLang; variant?: number; allowModel?: boolean; allowImage?: boolean }>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<LaunchDraft | null> {
  if (!launchDraftOpen(env)) return null;
  const idea = input.idea.replace(/\s+/gu, " ").trim().slice(0, DRAFT_IDEA_MAX);
  if (idea.length < 2) return null;
  const variant = Number.isInteger(input.variant) && (input.variant ?? 0) > 0 ? Math.min(input.variant!, 10) : 0;

  const allowModel = input.allowModel !== false;
  const raw = (allowModel ? await draftTextWithLlm(idea, input.lang, variant, env) : null) ?? fallbackDraftFromIdea(idea, input.lang, variant);
  const picture = allowModel && input.allowImage !== false ? await generateDraftPicture(raw.imagePrompt, true, env) : null;
  return {
    name: raw.name,
    symbol: raw.symbol,
    description: raw.description,
    picture,
  };
}
