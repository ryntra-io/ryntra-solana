import { mandateConnection } from "@/lib/mandate/service.server";
import { SCOUT_START_SCHEMA, scoutMoneyDoor, startScoutMoney } from "@/lib/scout/money-door.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Her start: `POST {owner, review, items?}` → her signed transactions relayed, then the server's own record into the book. Never signs. */
export async function POST(request: Request) {
  const door = await scoutMoneyDoor(request, "start", SCOUT_START_SCHEMA);
  if (door instanceof Response) return door;
  return startScoutMoney(door, { connection: mandateConnection(door.gate.network) });
}
