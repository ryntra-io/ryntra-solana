/**
 * The production side of the assistant in Telegram: the bot's own
 * Telegram client, the accounts store's projection for the account's
 * wallets, the web's agent dependencies for the wallet, the transcriber.
 * Server only.
 *
 * The agent's holdings read is the holdings route called in-process, as on
 * the web. A Telegram update carries no address of the person's, and the bot
 * invents none: the reads from Telegram share the route's anonymous window
 * (120 a minute an instance), while each chat is held to 12 updates a minute
 * (`takeMinute`). On the stand (`RYNTRA_AGENT_FIXTURES=1`) every account
 * proves the fixture wallet, so a chat bound there talks to the fixture world.
 *
 * The agent's line reads a task as the terminal and Ryntra's MCP
 * do: the shelves that are on, the engine's gates and the city's market list
 * (`/api/city`, one shared read a minute at the edge; a slow or failed read
 * falls back to the last list, then to the one in the repository).
 */

import { agentDepsFor, fixturesOn } from "@/app/api/v1/agent/runtime";
import { BUNDLED_CITY } from "@/city/lib/market/bundled";
import { OWNER as FIXTURE_OWNER } from "@/lib/agent/fixtures";
import { getGuardRuntime } from "@/lib/guard/runtime";
import type { Tower } from "@/lib/mcp/plan";
import { rpcResult } from "@/lib/supabase-rpc";
import { answerCallback, downloadFile, editMessage, sendMessage, sendTyping, type InlineKeyboard } from "@/lib/telegram/api";
import { engineGates } from "@/terminal/shell/engine";
import { shelfOn } from "@/terminal/shell/shelves";
import { lookupToken } from "../watch/runtime.server.ts";
import type { AssistantBotDeps, TgPort } from "./bot.ts";
import { solanaWalletsOf, type WalletsOf } from "./link.ts";
import type { AgentLine } from "./task.ts";
import { createOpenAiTranscriber, voiceDailySeconds } from "./voice.ts";

const ORIGIN = process.env.RYNTRA_PUBLIC_ORIGIN?.replace(/\/$/, "") || "https://ryntra.io";

/** How long a read market list serves the line, and how long a message waits for a fresh one, ms. */
const TOWERS_MS = 60_000;
const TOWERS_WAIT_MS = 2_500;
let towersKept: Readonly<{ at: number; towers: readonly Tower[] }> | null = null;

async function cityTowers(): Promise<readonly Tower[]> {
  const now = Date.now();
  if (towersKept && now - towersKept.at <= TOWERS_MS) return towersKept.towers;
  try {
    const answer = await fetch(`${ORIGIN}/api/city`, { signal: AbortSignal.timeout(TOWERS_WAIT_MS) });
    const towers = answer.ok ? ((await answer.json()) as { towers?: unknown } | null)?.towers : null;
    if (Array.isArray(towers) && towers.length > 0) {
      towersKept = { at: now, towers: towers as Tower[] };
      return towersKept.towers;
    }
  } catch {
    /* The line still reads SOL, USDC and the last list. */
  }
  return towersKept?.towers ?? BUNDLED_CITY.towers;
}

const LINE: AgentLine = { on: (shelf) => shelfOn(shelf), gates: engineGates(), towers: cityTowers };

const TELEGRAM: TgPort = {
  send: async (chatId, text, keyboard) => sendMessage(chatId, text, keyboard as InlineKeyboard | undefined) as Promise<{ message_id: number } | null>,
  edit: (chatId, messageId, text, keyboard) => editMessage(chatId, messageId, text, keyboard as InlineKeyboard | undefined),
  answer: (callbackId, text) => answerCallback(callbackId, text),
  typing: (chatId) => sendTyping(chatId),
  download: (fileId, maxBytes) => downloadFile(fileId, maxBytes),
};

/** The account's proven Solana wallets — the accounts store's own projection; `undefined` when it did not answer. */
const walletsOf: WalletsOf = async (accountId) => {
  if (fixturesOn()) return [FIXTURE_OWNER];
  const read = await rpcResult<unknown>("account", "beta_state_by_account", { p_account_id: accountId });
  if (!read.ok) return undefined;
  return solanaWalletsOf(read.data);
};

export function assistantBotDeps(): AssistantBotDeps {
  return {
    store: getGuardRuntime().store,
    tg: TELEGRAM,
    walletsOf,
    agentFor: (owner) => agentDepsFor(new Request(`${ORIGIN}/api/telegram`), owner),
    transcriber: createOpenAiTranscriber(process.env),
    lookupToken,
    voiceDailySeconds: voiceDailySeconds(process.env),
    origin: ORIGIN,
    now: Date.now,
    line: LINE,
  };
}
