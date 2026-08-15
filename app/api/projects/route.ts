import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { all, run, uid } from "@/lib/db";
import { clientIp, limited, sameOrigin } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  try {
    const u = await requireUser();
    return NextResponse.json({
      projects: all(
        "SELECT id, title, pitch, genre, platform, status, hype, created_at FROM projects WHERE user_id = ? ORDER BY created_at DESC",
        u.id,
      ),
    });
  } catch {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  try {
    const u = await requireUser();
    if (limited(`new:${u.id}`, 12, 60_000) || limited(`newip:${clientIp(req)}`, 30, 60_000))
      return NextResponse.json({ error: "Slow down - too many projects." }, { status: 429 });
    const b = await req.json();
    const pitch = String(b.pitch ?? "").trim();
    if (pitch.length < 12)
      return NextResponse.json({ error: "Pitch it properly - at least 12 characters" }, { status: 400 });
    const id = uid("prj");
    run(
      "INSERT INTO projects (id, user_id, title, pitch, genre, platform, art_style, status, created_at) VALUES (?,?,?,?,?,?,?, 'draft', ?)",
      id,
      u.id,
      String(b.title || pitch.slice(0, 40)),
      pitch,
      // Blank is a real answer: it means "producer, you decide". Defaulting a
      // silent pitch to "Action / 16-bit pixel art" put constraints on the plan
      // that nobody asked for and the player never saw.
      String(b.genre ?? "").trim(),
      // everything this studio builds runs in a browser, so it is both at once
      String(b.platform || "Web + mobile (one browser build)"),
      String(b.artStyle ?? "").trim(),
      Date.now(),
    );
    return NextResponse.json({ id });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "failed" },
      { status: 400 },
    );
  }
}
