import { SCOUT_FREEZE_SCHEMA, freezeScoutMoney, scoutMoneyDoor } from "@/lib/scout/money-door.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Her freeze: `POST {owner, policy, frozen}` → the Scout starts no new order of hers, or works again. Never closed by the switch. */
export async function POST(request: Request) {
  const door = await scoutMoneyDoor(request, "freeze", SCOUT_FREEZE_SCHEMA);
  if (door instanceof Response) return door;
  return freezeScoutMoney(door);
}
