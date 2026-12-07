import { mandateConnection } from "@/lib/mandate/service.server";
import { SCOUT_REVIEW_SCHEMA, reviewScoutMoney, scoutMoneyDoor } from "@/lib/scout/money-door.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Her Scout budget for review: `POST {owner, perDaySol, perTradeSol, days}` → her unsigned transactions, one approval. Never signs. */
export async function POST(request: Request) {
  const door = await scoutMoneyDoor(request, "review", SCOUT_REVIEW_SCHEMA);
  if (door instanceof Response) return door;
  return reviewScoutMoney(door, { connection: mandateConnection(door.gate.network) });
}
