import type { Metadata } from "next";

import { getAdminSession } from "@/lib/session";

import { AdminUnauthorized } from "../gate";
import { AdminShellV2 } from "../shell/admin-shell";
import { CallsPanel } from "./calls-panel";
import { PmAmmPanel } from "./pm-amm-panel";

export const metadata: Metadata = { title: "Ринки прогнозів — Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminPredictionMarketsPage() {
  const admin = await getAdminSession();
  if (!admin) return <AdminUnauthorized surface="Ринки прогнозів" />;
  return (
    <AdminShellV2 active="predictions">
      <PmAmmPanel />
      <CallsPanel />
    </AdminShellV2>
  );
}
