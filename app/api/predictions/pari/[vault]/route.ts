import { pariOneAnswer } from "@/lib/predictions/pm-amm/bet/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** One pari by its vault's address; `?wallet=` adds that wallet's stake and what it can do. Public chain data. */
export async function GET(request: Request, context: { params: Promise<{ vault: string }> }) {
  const { vault } = await context.params;
  return pariOneAnswer(request, vault);
}
