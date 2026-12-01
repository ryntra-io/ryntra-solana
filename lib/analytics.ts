"use client";

// Fire-and-forget CTA tracking. Never blocks navigation, never throws.
export function track(name: string, placement: string, locale: string) {
  try {
    sendEvent({
      name,
      placement,
      locale,
      path: window.location.pathname,
      ref: document.referrer || null,
    });
  } catch {
    // analytics must never break the page
  }
}

/* The one way an event reaches `/api/track`, for the CTA clicks above and for
   rows a caller has already shaped itself (Seeker Connect's count). */
export function sendEvent(event: Readonly<Record<string, string | null>>) {
  try {
    const payload = JSON.stringify(event);
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (hidden && navigator.sendBeacon?.("/api/track", new Blob([payload], { type: "application/json" }))) return;
    if (typeof fetch === "function") {
      void fetch("/api/track", {
        method: "POST",
        body: payload,
        keepalive: true,
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      }).catch(() => undefined);
      return;
    }
    navigator.sendBeacon?.("/api/track", new Blob([payload], { type: "application/json" }));
  } catch {
    // analytics must never break the page
  }
}
