/**
 * A task for the agent, said in Telegram: «торгуй на 1 SOL на день», «запусти мені токен
 * KITE», «buy 0.5 SOL of JUP». Read on the server by the agent's line's own rules — the same reading Ryntra's MCP
 * writes its links with (`lib/mcp/plan.ts` `planSentence`) — and answered with the link that opens the task filled in
 * Ryntra (`lib/mcp/say.ts`: `?say=…`). The person reads the screen there and signs in their own wallet.
 *
 * - A sentence the line reads as a task opens from the chat without the model: no credits, no question asked.
 * - A question, a coin's name alone, a sentence the line cannot place — not a task: the chat asks the model as before.
 * - A transfer to an address (and the rest of `money`) never opens from a link (`opensFromLink`): the person says it
 *   to the agent on ryntra.io themselves.
 *
 * Nothing here signs, sends, trades or reads a key: the answer is a link. Pure but for the market list it is handed.
 */

import { planSentence, type PlanDeps, type Tower } from "../../mcp/plan.ts";
import { cleanSentence, sayUrl } from "../../mcp/say.ts";

/** The agent's line as this deployment has it: the shelves that are on, the engine's gates, the market's coins. */
export type AgentLine = Readonly<{
  on: PlanDeps["on"];
  gates: PlanDeps["gates"];
  /** The market list the line reads coins against; a failed read is an empty list (SOL and USDC stay). */
  towers: () => Promise<readonly Tower[]>;
}>;

/**
 * The readings a plain message hands to the agent without being asked: each one is something to do. A coin's page, a
 * guide, Earn's list or the agent's instructions are not a task — a message that only names a coin is still a question
 * for the analyst.
 */
export const TASK_KINDS: ReadonlySet<string> = new Set(["buy", "sell", "order", "ladder", "launch", "autopilot", "pilot", "dollar", "hire", "instruct", "scout"]);

export type TaskReading =
  /** The line reads it in full: the link opens its screen filled. `kind` is the line's name for the reading. */
  | Readonly<{ state: "filled"; sentence: string; link: string; kind: string }>
  /** The line cannot place it: the link still carries it, and it stands in the agent's line for the person. */
  | Readonly<{ state: "said"; sentence: string; link: string }>
  /** A transfer and the like: never from a link. */
  | Readonly<{ state: "self"; sentence: string }>
  /** Empty, or more than a sentence. */
  | Readonly<{ state: "invalid" }>;

async function towersOf(line: AgentLine): Promise<readonly Tower[]> {
  try {
    return await line.towers();
  } catch {
    return [];
  }
}

/** How the agent's line reads `raw`, and the link that hands it over where a link may. */
export async function readTask(line: AgentLine, raw: unknown, origin: string): Promise<TaskReading> {
  const sentence = cleanSentence(raw);
  if (!sentence) return { state: "invalid" };
  const outcome = planSentence(sentence, origin, { on: line.on, gates: line.gates, towers: await towersOf(line) });
  if (outcome.ok) return { state: "filled", sentence: outcome.sentence, link: outcome.link, kind: outcome.plan.kind };
  if (outcome.code === "NOT_FROM_A_LINK") return { state: "self", sentence };
  const link = outcome.code === "NOT_UNDERSTOOD" ? sayUrl(origin, sentence) : null;
  return link ? { state: "said", sentence, link } : { state: "invalid" };
}

/** Whether a plain message is a task the chat hands over at once, without the model. */
export function isTask(reading: TaskReading): reading is Extract<TaskReading, { state: "filled" }> {
  return reading.state === "filled" && TASK_KINDS.has(reading.kind);
}
