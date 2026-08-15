/**
 * Request guards shared by the API routes.
 *
 * ponytail: in-memory counters, not Redis. This is a single-box app (SQLite +
 * an in-process runner), so a per-process window is exactly as strong as the
 * rest of the stack. Swap for a shared store the day a second instance exists.
 */

const windows = new Map<string, number[]>();

/**
 * Sliding-window limiter. Returns true when the caller is OVER the limit.
 * Keyed by whatever you pass - use both IP and account so one attacker cannot
 * lock out a victim by hammering their email from elsewhere.
 */
export function limited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  hits.push(now);
  windows.set(key, hits);
  // opportunistic sweep so the map cannot grow without bound
  if (windows.size > 5000)
    for (const [k, v] of windows) if (!v.some((t) => now - t < windowMs)) windows.delete(k);
  return hits.length > max;
}

export const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
  req.headers.get("x-real-ip") ||
  "local";

/**
 * Reject state-changing requests that did not come from our own page.
 * The session cookie is SameSite=lax, which already blocks the classic
 * cross-site form POST, but this closes the gap for anything that does send an
 * Origin we do not own. A same-origin fetch always sends Origin on POST.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser client (curl, tests); cookie auth still gates it
  try {
    return new URL(origin).host === (req.headers.get("host") ?? "");
  } catch {
    return false;
  }
}

/** true when this build must not expose developer-only endpoints */
export const isProd = () => process.env.NODE_ENV === "production";
