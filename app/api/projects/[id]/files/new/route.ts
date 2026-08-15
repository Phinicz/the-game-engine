import path from "node:path";
import { mkdirSync } from "node:fs";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { ASSET_DIR, get, run, uid } from "@/lib/db";
import { storeText } from "@/lib/providers";
import { sameOrigin } from "@/lib/http";

export const runtime = "nodejs";

/**
 * Create a file or a folder in the project.
 *
 * You could read the project and you could watch the staff write to it, but you
 * could not add a thing to it yourself - which makes it their folder, not
 * yours. A file lands on disk AND in the assets table, so the desks can read
 * and edit it exactly like something they wrote.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  try {
    const u = await requireUser();
    const { id } = await params;
    if (!get<any>("SELECT id FROM projects WHERE id = ? AND user_id = ?", id, u.id))
      return NextResponse.json({ error: "not found" }, { status: 404 });

    const b = await req.json().catch(() => ({}));
    const rel = String(b.path ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();
    if (!rel || rel.includes("..")) return NextResponse.json({ error: "Give it a name." }, { status: 400 });
    if (rel.length > 200) return NextResponse.json({ error: "That name is too long." }, { status: 400 });

    const root = path.resolve(ASSET_DIR, id);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep))
      return NextResponse.json({ error: "That path leaves the project." }, { status: 400 });

    if (b.folder) {
      mkdirSync(abs, { recursive: true });
      return NextResponse.json({ ok: true, folder: rel });
    }

    if (get<any>("SELECT id FROM assets WHERE project_id = ? AND name = ?", id, rel))
      return NextResponse.json({ error: `${rel} already exists.` }, { status: 409 });

    const contents = String(b.contents ?? "");
    const file = storeText(id, rel, contents);
    run(
      "INSERT INTO assets (id, project_id, task_id, kind, name, file, text, meta_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      uid("ast"), id, uid("tsk"),
      rel.endsWith(".md") ? "doc" : "code",
      rel, file, contents, JSON.stringify({ byHand: true }), Date.now(),
    );
    return NextResponse.json({ ok: true, path: rel });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 400 });
  }
}
