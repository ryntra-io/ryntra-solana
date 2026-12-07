import type { Metadata } from "next";

import { getAdminSessionDetail, getBotAdminBootstrap } from "@/lib/session";

import { AdminLoginPanel } from "./login-panel";

export const metadata: Metadata = { title: "Вхід — Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * The admin's own door: the operator's wallet signs, the admin opens. A bot-link
 * cookie still in this browser only lets the first wallet bind itself.
 */
export default async function AdminLoginPage() {
  const admin = await getAdminSessionDetail();
  const bot = admin ? null : await getBotAdminBootstrap();
  return <AdminLoginPanel opened={admin !== null} firstTime={bot !== null} />;
}
