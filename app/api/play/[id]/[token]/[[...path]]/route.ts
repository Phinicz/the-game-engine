import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { playTokenOk } from "@/lib/auth";
import { ASSET_DIR } from "@/lib/db";
import { MIME, resolveProjectFile } from "@/lib/providers";

export const runtime = "nodejs";

/**
 * Serves data/assets/<projectId>/ as the finished game's web root.
 *
 * This is the whole difference between "the studio produced assets" and "the
 * studio produced a game": index.html, the sprites and the mp3s are already in
 * one folder on disk, so a generated <img src="hero.png"> resolves against its
 * neighbours the way it would in any static site - and the way it will inside
 * Capacitor, which wants exactly this folder as its webDir.
 *
 *   /api/play/<id>/<token>            -> index.html
 *   /api/play/<id>/<token>/game.js    -> that file
 *
 * Auth is the signed token in the path, not the session cookie: see playToken
 * in lib/auth.ts for why the cookie cannot work here.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; token: string; path?: string[] }> },
) {
  const { id, token, path: parts } = await params;
  if (!playTokenOk(id, token))
    return new NextResponse("this play link has expired - reopen it from the studio", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });

  const root = path.resolve(ASSET_DIR, id);
  const rel = parts?.length ? parts.join("/") : "index.html";
  // resolves inside the folder, and lets hero.png find hero.svg when the art
  // desk had no image key - the file is typed from what was actually found
  const abs = resolveProjectFile(root, rel);
  if (!abs) {
    const inside = path.resolve(root, rel);
    if (inside !== root && !inside.startsWith(root + path.sep))
      return new NextResponse("nope", { status: 400 });
    return new NextResponse(`not in this project: ${rel}`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  let buf: Buffer;
  try {
    buf = await readFile(abs);
  } catch {
    // a 404 here is nearly always the coder inventing a filename, so name the
    // file it asked for instead of leaving someone to dig through a network tab
    return new NextResponse(`not in this project: ${rel}`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "content-type": MIME[path.extname(abs).toLowerCase()] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      // Isolation for this model-written JS comes from the <iframe sandbox>
      // attribute the office wraps it in (opaque origin, no access to the
      // studio's cookies, storage or API) - the standard mechanism, and one
      // that actually renders. A response-level `Content-Security-Policy:
      // sandbox` was tried and dropped: it sandboxes the TOP-LEVEL document
      // too, which buys nothing over the iframe attribute and which some
      // embedded webviews refuse outright.
      // ponytail: no top-level isolation on a raw play URL opened directly.
      // Fine while every project is its author's own code. Wrap OPEN IN TAB in
      // a sandboxed-iframe page the day projects are shared between users.
      "cache-control": "no-store",
    },
  });
}
