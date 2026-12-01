"use client";

import { useEffect } from "react";
import { TerminalError } from "@/terminal/shell/Boundary";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[terminal-error]", error?.digest ?? error?.name ?? "unknown");
  }, [error]);
  return <TerminalError onRetry={reset} />;
}
