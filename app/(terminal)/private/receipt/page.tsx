import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { privateNetwork } from "@/lib/privacy/network";
import { ReceiptScreen } from "@/terminal/money/private/ReceiptScreen";
import { shelfOn } from "@/terminal/shell/shelves";

import { terminalMetadata } from "@/terminal/shell/metadata.server";

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Receipt", path: "/private/receipt", index: false });

/* One payment's receipt: the payment rides in the `#fragment`, which never reaches the server. With the
   private balance shut (`NEXT_PUBLIC_RYNTRA_PRIVATE`) or the Portfolio shelf (whose address «Money» is) off the address answers 404. */
export default function Page() {
  if (!privateNetwork() || !shelfOn("portfolio")) notFound();
  return <ReceiptScreen />;
}
