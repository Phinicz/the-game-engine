import { NextResponse } from "next/server";
import { isProd } from "@/lib/http";

export const runtime = "nodejs";

/**
 * Dev-only fault injector (NOT named _flaky: App Router treats a leading
 * underscore as a private folder and excludes it from routing entirely), so the retry/backoff in lib/providers.ts is verified
 * rather than assumed. `GET /api/flaky?key=x&fail=2` returns 503 the first two
 * times it sees `x`, then 200 with the attempt count.
 */
const seen = new Map<string, number>();

export async function GET(req: Request) {
  if (isProd()) return new NextResponse("not found", { status: 404 });

  const url = new URL(req.url);
  const key = url.searchParams.get("key") ?? "default";
  const fail = Number(url.searchParams.get("fail") ?? 1);
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);

  if (n <= fail)
    return NextResponse.json({ attempt: n, failing: true }, { status: 503 });
  return NextResponse.json({ attempt: n, ok: true });
}
