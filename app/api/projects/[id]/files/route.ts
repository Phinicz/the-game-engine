import path from "node:path";
import { NextResponse } from "next/server";
import { playToken, requireUser } from "@/lib/auth";
import { ASSET_DIR, get } from "@/lib/db";
import { listProjectFiles } from "@/lib/providers";

export const runtime = "nodejs";

/**
 * What is actually in the project folder, for the FILES panel.
 *
 * Its own route rather than another field on the 1.2s poll: this walks a
 * directory, and doing that every 1.2s for a panel that is usually closed is
 * work nobody asked for.
 *
 * `dir` is the real absolute path on the machine, because the answer to "where
 * is everything?" is a path you can paste into Explorer or `code`, not a list
 * of names in a web page. `readUrl` is a play-token prefix, so the panel can
 * preview any file by appending its path - the token already grants read of
 * exactly this folder and nothing else.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const u = await requireUser();
    const { id } = await params;
    if (!get<any>("SELECT id FROM projects WHERE id = ? AND user_id = ?", id, u.id))
      return NextResponse.json({ error: "not found" }, { status: 404 });

    const files = listProjectFiles(id);
    return NextResponse.json({
      files,
      total: files.reduce((n, f) => n + f.bytes, 0),
      dir: path.join(ASSET_DIR, id),
      readUrl: `/api/play/${id}/${playToken(id)}/`,
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : "failed";
    return NextResponse.json({ error: m }, { status: m === "UNAUTHORIZED" ? 401 : 404 });
  }
}
