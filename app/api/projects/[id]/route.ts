import { rm } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { playToken, requireUser } from "@/lib/auth";
import { all, ASSET_DIR, get, logEvent, run, uid } from "@/lib/db";
import { amendPlan } from "@/lib/agents";
import { listProjectFiles } from "@/lib/providers";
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
      //
      // Conditional on the file being REALLY THERE. Handed out unconditionally
      // it made every caller's "is there a game?" test true, so the TV and the
      // GAME tab both booted an iframe onto a 404 page for projects the coder
      // had never got to - and "NO GAME YET" was unreachable dead code.
      playUrl: listProjectFiles(id).some((f) => f.path === "index.html")
        ? `/api/play/${id}/${playToken(id)}/index.html`
        : undefined,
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

/**
 * Delete a project and everything it made.
 *
 * Projects pile up - a studio with fifteen dead drafts is a studio you cannot
 * find anything in - and there was no way to remove one short of editing the
 * database by hand. Stops the run first: deleting the folder out from under a
 * working desk would have it writing into nothing.
 */
export async function DELETE(req: Request, { params }: P) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  try {
    const { id } = await params;
    await owned(id);
    stopRun(id);
    for (const t of ["events", "assets", "tasks"]) run(`DELETE FROM ${t} WHERE project_id = ?`, id);
    run("DELETE FROM projects WHERE id = ?", id);
    await rm(path.join(ASSET_DIR, id), { recursive: true, force: true }).catch(() => {});
    return NextResponse.json({ deleted: id });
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

    /**
     * Put one task back on the board and work it again.
     *
     * A blocked task used to be permanent: the only way to have another go was
     * to re-run the entire project, paying for every task that had already
     * succeeded. Now the producer's note is the brief for the retry.
     */
    if (body?.action === "retry" && body?.taskId) {
      const t = get<any>("SELECT id FROM tasks WHERE id = ? AND project_id = ?", String(body.taskId), id);
      if (!t) return NextResponse.json({ error: "no such task" }, { status: 404 });
      if (isRunning(id)) return NextResponse.json({ error: "The studio is already working." }, { status: 409 });
      run("UPDATE tasks SET status = 'todo', attempts = 0 WHERE id = ?", t.id);
      logEvent(id, "producer", "status", "Put a task back on the board.");
      return NextResponse.json({ retried: t.id, started: startRun(id, u.id) });
    }

    /** Say something to the producer; it answers and puts work on the board. */
    if (body?.action === "tell") {
      const msg = String(body.message ?? "").trim();
      if (msg.length < 2) return NextResponse.json({ error: "Say something first." }, { status: 400 });
      if (limited(`tell:${u.id}`, 20, 60_000)) return NextResponse.json({ error: "Slow down." }, { status: 429 });
      const p = get<any>("SELECT * FROM projects WHERE id = ?", id);
      const plan = p?.plan_json ? JSON.parse(p.plan_json) : null;
      if (!plan) return NextResponse.json({ error: "Pitch a game first - there is no plan to change." }, { status: 400 });

      logEvent(id, "you", "say", msg.slice(0, 400));
      const tasks = all<any>("SELECT role, title, status FROM tasks WHERE project_id = ? ORDER BY seq", id);
      const files = listProjectFiles(id).map((f) => `- ${f.path}`).join("\n");
      const out = await amendPlan({ plan, tasks, files, message: msg, budget: u.credits });

      const seq0 = (get<any>("SELECT MAX(seq) AS m FROM tasks WHERE project_id = ?", id)?.m ?? -1) + 1;
      out.tasks.forEach((t: any, i: number) =>
        run(
          "INSERT INTO tasks (id, project_id, seq, role, title, brief, status) VALUES (?,?,?,?,?,?, 'todo')",
          uid("tsk"), id, seq0 + i, t.role, t.title, t.brief,
        ),
      );
      logEvent(id, "producer", out.tasks.length ? "plan" : "say",
        `${out.reply}${out.tasks.length ? ` (+${out.tasks.length} task${out.tasks.length === 1 ? "" : "s"})` : ""}`);
      // put the studio to work on it straight away
      const started = out.tasks.length && !isRunning(id) ? startRun(id, u.id) : false;
      return NextResponse.json({ reply: out.reply, added: out.tasks.length, started });
    }

    if (limited(`run:${u.id}`, 10, 60_000) || limited(`runip:${clientIp(req)}`, 20, 60_000))
      return NextResponse.json({ error: "Slow down - too many runs." }, { status: 429 });
    if (u.credits <= 0)
      return NextResponse.json({ error: "Out of credits - top up to keep the lights on" }, { status: 402 });
    return NextResponse.json({ started: startRun(id, u.id) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 400 });
  }
}
