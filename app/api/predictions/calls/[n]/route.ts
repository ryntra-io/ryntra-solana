import { callOneAnswer } from "@/lib/predictions/calls/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** One call by its number, with its rule and the figures it was read from. Reads only. */
export async function GET(_request: Request, context: { params: Promise<{ n: string }> }) {
  const { n } = await context.params;
  return callOneAnswer(n);
}
