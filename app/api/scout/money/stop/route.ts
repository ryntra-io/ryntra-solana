import { mandateConnection } from "@/lib/mandate/service.server";
import { SCOUT_STOP_SCHEMA, scoutMoneyDoor, stopScoutMoney } from "@/lib/scout/money-door.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Her stop: `POST {owner, policy, review?}` → her budget frozen, then her unsigned transactions home. Never closed by the switch; never signs. */
export async function POST(request: Request) {
  const door = await scoutMoneyDoor(request, "stop", SCOUT_STOP_SCHEMA);
  if (door instanceof Response) return door;
  return stopScoutMoney(door, { connection: mandateConnection(door.gate.network) });
}
