import { groupsAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The program's multi-outcome groups: each one event, its outcomes the markets that trade. */
export function GET() {
  return groupsAnswer();
}
