import { NextResponse } from "next/server";
import { playToken, requireUser } from "@/lib/auth";
import { all, get } from "@/lib/db";
import { isRunning, startRun, stopRun } from "@/lib/run";
import { clientIp, limited, sameOrigin } from "@/lib/http";

export const runtime = "nodejs";

type P = { params: Promise<{ id: string }> };

async function owned(id: string) {
  const u = await requireUser();
  const p = get<any>("SELECT * FROM projects WHERE id = ? AND user_id = ?", id, u.id);
  if (!p) throw new Error("not found");
  return { u, p };
}

/** Poll endpoint: everything the office needs to draw one frame. */
export async function GET(req: Request, { params }: P) {
  try {
    const { id } = await params;
    const { u, p } = await owned(id);
    const since = Number(new URL(req.url).searchParams.get("since") ?? 0);
    return NextResponse.json({
      project: { ...p, plan: p.plan_json ? JSON.parse(p.plan_json) : null, plan_json: undefined },
      running: isRunning(id),
      credits: u.credits,
      // Where the finished game is served from; the office shows PLAY once an
      // index.html exists. Re-minted on every poll so it cannot go stale.
      // Named all the way down to index.html on purpose: a trailing slash gets
      // 308'd away by the router, and the game's relative <img src> would then
      // resolve one directory up - without the token, so every asset 404s.
      playUrl: `/api/play/${id}/${playToken(id)}/index.html`,
      tasks: all("SELECT * FROM tasks WHERE project_id = ? ORDER BY seq", id),
      events: all("SELECT * FROM events WHERE project_id = ? AND id > ? ORDER BY id LIMIT 300", id, since),
      assets: all(
        "SELECT id, kind, name, file, meta_json, created_at, (text IS NOT NULL) AS has_text FROM assets WHERE project_id = ? ORDER BY created_at",
        id,
      ),
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : "failed";
    return NextResponse.json({ error: m }, { status: m === "UNAUTHORIZED" ? 401 : 404 });
  }
}

/** Start the studio working, or stop it: POST {action:"stop"}. */
export async function POST(req: Request, { params }: P) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  try {
    const { id } = await params;
    const { u } = await owned(id);
    const body = await req.json().catch(() => ({}));

    if (body?.action === "stop") return NextResponse.json({ stopped: stopRun(id) });

    if (limited(`run:${u.id}`, 10, 60_000) || limited(`runip:${clientIp(req)}`, 20, 60_000))
      return NextResponse.json({ error: "Slow down - too many runs." }, { status: 429 });
    if (u.credits <= 0)
      return NextResponse.json({ error: "Out of credits - top up to keep the lights on" }, { status: 402 });
    return NextResponse.json({ started: startRun(id, u.id) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 400 });
  }
}
