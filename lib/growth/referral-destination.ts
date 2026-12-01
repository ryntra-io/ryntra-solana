const ALLOWED_PREFIXES = ["/app", "/coin", "/swap", "/rewards", "/agent", "/launch"] as const;

function allowedPath(pathname: string): boolean {
  return ALLOWED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Where a referral link lands the person: `?to=` when it is a page of the
 * product on this same site — a token from a trade card (`/coin/<mint>?trade=buy`),
 * a launch from its creator's link, swap, agent, or legacy `/app/*` — else «Винагороди»,
 * as before. Anything else (another site, `//host`, a backslash or a control character,
 * or a path outside the product allowlist) is ignored: a referral link is never an open redirect.
 */
export function referralDestination(to: string | null, base: string): URL {
  const fallback = new URL("/app/rewards", base);
  if (!to || to.length > 512 || !to.startsWith("/") || to.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(to)) return fallback;
  let target: URL;
  try {
    target = new URL(to, base);
  } catch {
    return fallback;
  }
  if (target.origin !== fallback.origin) return fallback;
  if (!allowedPath(target.pathname)) return fallback;
  return target;
}
