import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Dev-only: the page rasterises itself and POSTs a PNG data URL here so the
 * render can be written to a real file. Exists because nothing in this
 * environment can screenshot a local page to disk - headless Chromium and Edge
 * refuse to launch, and the browser extension keeps its captures internal.
 * ponytail: 15 lines beats wiring a screenshot service.
 */
export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production")
    return NextResponse.json({ error: "dev only" }, { status: 404 });

  const { dataUrl, name } = await req.json();
  const b64 = String(dataUrl ?? "").split(",")[1];
  if (!b64) return NextResponse.json({ error: "no image" }, { status: 400 });

  const dir = path.join(process.cwd(), "shots");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(name ?? "live").replace(/[^a-z0-9_-]/gi, "")}.png`);
  const buf = Buffer.from(b64, "base64");
  writeFileSync(file, buf);
  return NextResponse.json({ file, bytes: buf.length });
}
