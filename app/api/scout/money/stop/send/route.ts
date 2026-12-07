import { mandateConnection } from "@/lib/mandate/service.server";
import { SCOUT_STOP_SEND_SCHEMA, scoutMoneyDoor, sendScoutStop } from "@/lib/scout/money-door.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Her signed stop: `POST {owner, policy, items, review?}` → relayed, the stop first. Never closed by the switch; never signs. */
export async function POST(request: Request) {
  const door = await scoutMoneyDoor(request, "stop-send", SCOUT_STOP_SEND_SCHEMA);
  if (door instanceof Response) return door;
  return sendScoutStop(door, { connection: mandateConnection(door.gate.network) });
}
