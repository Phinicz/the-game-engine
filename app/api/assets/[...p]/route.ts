import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { ASSET_DIR, get } from "@/lib/db";

export const runtime = "nodejs";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary",
};

/** /api/assets/<assetId> - serves the file, or the text, for assets you own. */
export async function GET(_req: Request, { params }: { params: Promise<{ p: string[] }> }) {
  try {
    const u = await requireUser();
    const [assetId] = (await params).p;
    const a = get<any>(
      "SELECT a.*, p.user_id FROM assets a JOIN projects p ON p.id = a.project_id WHERE a.id = ?",
      assetId,
    );
    if (!a || a.user_id !== u.id) return new NextResponse("not found", { status: 404 });

    if (a.text !== null && a.text !== undefined)
      return new NextResponse(a.text, {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });

    // path traversal guard: a.file is db-controlled, but belt and braces
    const abs = path.resolve(ASSET_DIR, a.file);
    if (!abs.startsWith(path.resolve(ASSET_DIR))) return new NextResponse("nope", { status: 400 });

    const buf = await readFile(abs);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "content-type": MIME[path.extname(abs)] ?? "application/octet-stream",
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  } catch {
    return new NextResponse("not found", { status: 404 });
  }
}
