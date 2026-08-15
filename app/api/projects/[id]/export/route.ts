import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { ASSET_DIR, get } from "@/lib/db";
import { listProjectFiles } from "@/lib/providers";
import { makeZip } from "@/lib/zip";

export const runtime = "nodejs";

/** a filename someone can find again in a Downloads folder */
const slug = (s: string) =>
  (s || "game").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "game";

/**
 * Download the whole project as a .zip.
 *
 * The zip IS the game: unzip it and open index.html, or point Capacitor's
 * webDir at the folder. A capacitor.config.json goes in alongside so the phone
 * build is `npx cap add android` and nothing else - the app cannot run Xcode or
 * Android Studio for you, but it can make sure you never have to hand-write the
 * config that stands between the folder and a build.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const u = await requireUser();
    const { id } = await params;
    const p = get<any>("SELECT * FROM projects WHERE id = ? AND user_id = ?", id, u.id);
    if (!p) return new NextResponse("not found", { status: 404 });

    const files = listProjectFiles(id);
    if (!files.length) return new NextResponse("nothing to export yet", { status: 409 });

    const name = slug(p.title);
    const entries = files.map((f) => ({
      path: `${name}/${f.path}`,
      data: readFileSync(path.join(ASSET_DIR, id, f.path)),
    }));

    entries.push({
      path: `${name}/capacitor.config.json`,
      data: Buffer.from(
        JSON.stringify(
          {
            appId: `com.thegameengine.${name.replace(/-/g, "")}`,
            appName: p.title || name,
            webDir: ".",
            server: { androidScheme: "https" },
          },
          null,
          2,
        ),
      ),
    });
    entries.push({
      path: `${name}/README.txt`,
      data: Buffer.from(
        [
          p.title || name,
          "",
          (p.pitch || "").trim(),
          "",
          "PLAY IT",
          "  Open index.html in a browser. There is no build step.",
          "",
          "PUT IT ON A PHONE",
          "  npm i @capacitor/core @capacitor/cli",
          "  npx cap init --web-dir .",
          "  npx cap add android && npx cap open android",
          "  (capacitor.config.json in this folder is already filled in)",
          "",
          "Built by The Game Engine.",
        ].join("\n"),
      ),
    });

    const zip = makeZip(entries);
    return new NextResponse(new Uint8Array(zip), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${name}.zip"`,
        "content-length": String(zip.length),
      },
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : "failed";
    return new NextResponse(m, { status: m === "UNAUTHORIZED" ? 401 : 500 });
  }
}
