import { submitCollateral } from "@/lib/phoenix/collateral.server";
import { collateralSubmitHandler } from "@/lib/phoenix/collateral-routes";
import { doorFor } from "@/lib/phoenix/http.server";
import { collateralSubmitLane } from "@/lib/phoenix/lanes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The wallet's signed collateral action: the bytes are held to the Review's ticket — the same message, the same
 * wallet, the signature real, the gate as it stands now — then sent once and settled from the chain's answer. A refusal
 * before the send means nothing moved.
 */
export const POST = collateralSubmitHandler({ openDoor: doorFor(collateralSubmitLane(() => process.env)), submit: submitCollateral, env: () => process.env });
