import { notFound } from "next/navigation";

import { privateNetwork } from "@/lib/privacy/network";
import { PrivateEarnStand } from "@/terminal/earn/private/PrivateEarnStand";
import { kitOpen } from "@/terminal/shell/flag";

/* «Earn» from the private balance in every state, for the eyes on a stand only:
   `NEXT_PUBLIC_RYNTRA_TERMINAL=stand` and `NEXT_PUBLIC_RYNTRA_PRIVATE=devnet`. People never see it. */
export default function Page() {
  if (!kitOpen() || !privateNetwork()) notFound();
  return <PrivateEarnStand />;
}
