import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { ASSET_DIR, run, uid } from "@/lib/db";
import { clientIp, isProd, limited, sameOrigin } from "@/lib/http";

export const runtime = "nodejs";

/** the folder's own name, sent alongside the files */
const b_title = (form: FormData) => String(form.get("title") ?? "").trim();

/** never drag these into a game project */
const SKIP_DIR = new Set([
  "node_modules", ".git", ".next", "dist", "build", "out", ".cache", "vendor", "__pycache__", ".venv",
]);
/** text we can hand to read_asset; everything else is carried as bytes */
const TEXT = new Set([
  ".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".css", ".json",
  ".md", ".txt", ".csv", ".xml", ".svg", ".yml", ".yaml",
]);

const MAX_FILES = 400;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 120 * 1024 * 1024;

/**
 * Import a folder from this machine as a project.
 *
 * The studio's whole model is "the project folder IS the game", so importing is
 * just filling that folder from somewhere else - after which every desk, the
 * FILES panel, PLAY and the exporter work on it exactly as if the studio had
 * produced it.
 *
 * ponytail: reads a path off the local disk, which is right for the desktop app
 * this is becoming and wrong for a shared host, where it would let any account
 * read the server's filesystem. Dev is open; production needs
 * ALLOW_LOCAL_IMPORT=1 set deliberately. Swap for an upload when this is hosted.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  if (isProd() && process.env.ALLOW_LOCAL_IMPORT !== "1")
    return NextResponse.json(
      { error: "Local import is off on this server. Set ALLOW_LOCAL_IMPORT=1 to enable it." },
      { status: 403 },
    );
  try {
    const u = await requireUser();
    if (limited(`import:${u.id}`, 10, 60_000) || limited(`importip:${clientIp(req)}`, 20, 60_000))
      return NextResponse.json({ error: "Slow down." }, { status: 429 });

    /* ---- a folder picked in the browser arrives as multipart, each part named
       with its path inside the folder. This is the path people actually have:
       you point at a folder, you do not recite its absolute location. ---- */
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const form = await req.formData();
      const parts: { rel: string; file: File }[] = [];
      let total = 0;
      for (const [key, value] of form.entries()) {
        if (!(value instanceof File)) continue;
        const rel = key.replace(/\\/g, "/").replace(/^\/+/, "").split("/").slice(1).join("/") || value.name;
        if (!rel || rel.includes("..")) continue;
        if (rel.split("/").some((seg) => SKIP_DIR.has(seg) || seg.startsWith("."))) continue;
        if (value.size > MAX_FILE_BYTES) continue;
        total += value.size;
        parts.push({ rel, file: value });
      }
      if (!parts.length) return NextResponse.json({ error: "That folder had no importable files." }, { status: 400 });
      if (parts.length > MAX_FILES) return NextResponse.json({ error: `Too many files (limit ${MAX_FILES}).` }, { status: 400 });
      if (total > MAX_TOTAL_BYTES)
        return NextResponse.json({ error: `Folder is too big (limit ${Math.round(MAX_TOTAL_BYTES / 1e6)}MB).` }, { status: 400 });

      const id = uid("prj");
      const title = String(b_title(form) || "Imported project").slice(0, 60);
      run(
        "INSERT INTO projects (id, user_id, title, pitch, genre, platform, art_style, status, created_at) VALUES (?,?,?,?,?,?,?, 'draft', ?)",
        id, u.id, title, `Imported folder: ${title}`, "", "Web + mobile (one browser build)", "", Date.now(),
      );
      const dest = path.join(ASSET_DIR, id);
      const taskId = uid("tsk");
      for (const p of parts) {
        const to = path.join(dest, p.rel);
        if (!path.resolve(to).startsWith(path.resolve(dest) + path.sep)) continue;
        mkdirSync(path.dirname(to), { recursive: true });
        const buf = Buffer.from(await p.file.arrayBuffer());
        writeFileSync(to, buf);
        const ext = path.extname(p.rel).toLowerCase();
        const isText = TEXT.has(ext) && buf.length < 512 * 1024;
        run(
          "INSERT INTO assets (id, project_id, task_id, kind, name, file, text, meta_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
          uid("ast"), id, taskId,
          isText ? (ext === ".md" ? "doc" : "code") : ext === ".mp3" ? "sfx" : "art",
          p.rel, `${id}/${p.rel}`, isText ? buf.toString("utf8") : null,
          JSON.stringify({ imported: true }), Date.now(),
        );
      }
      return NextResponse.json({ id, files: parts.length, bytes: total, title });
    }

    const b = await req.json().catch(() => ({}));
    const src = path.resolve(String(b.folder ?? "").trim());
    if (!src || src === path.parse(src).root)
      return NextResponse.json({ error: "Give me a folder path." }, { status: 400 });

    let st;
    try {
      st = statSync(src);
    } catch {
      return NextResponse.json({ error: `No such folder: ${src}` }, { status: 400 });
    }
    if (!st.isDirectory()) return NextResponse.json({ error: "That is a file, not a folder." }, { status: 400 });
    // importing the studio's own storage would copy a project into itself
    if (path.resolve(src).startsWith(path.resolve(ASSET_DIR)))
      return NextResponse.json({ error: "That folder is already inside the studio." }, { status: 400 });

    // ---- collect first, so a folder that is too big fails before anything is written
    const picked: { rel: string; abs: string; bytes: number }[] = [];
    let total = 0;
    const walk = (dir: string, prefix = "") => {
      if (picked.length > MAX_FILES) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (picked.length > MAX_FILES) return;
        if (e.name.startsWith(".") && e.isDirectory()) continue;
        if (e.isDirectory()) {
          if (!SKIP_DIR.has(e.name)) walk(path.join(dir, e.name), prefix ? `${prefix}/${e.name}` : e.name);
          continue;
        }
        const abs = path.join(dir, e.name);
        let bytes = 0;
        try {
          bytes = statSync(abs).size;
        } catch {
          continue;
        }
        if (bytes > MAX_FILE_BYTES) continue;
        total += bytes;
        picked.push({ rel: prefix ? `${prefix}/${e.name}` : e.name, abs, bytes });
      }
    };
    walk(src);

    if (!picked.length) return NextResponse.json({ error: "That folder has no importable files." }, { status: 400 });
    if (picked.length > MAX_FILES)
      return NextResponse.json({ error: `Too many files (limit ${MAX_FILES}).` }, { status: 400 });
    if (total > MAX_TOTAL_BYTES)
      return NextResponse.json({ error: `Folder is too big (limit ${Math.round(MAX_TOTAL_BYTES / 1e6)}MB).` }, { status: 400 });

    const id = uid("prj");
    const title = String(b.title || path.basename(src)).slice(0, 60);
    run(
      "INSERT INTO projects (id, user_id, title, pitch, genre, platform, art_style, status, created_at) VALUES (?,?,?,?,?,?,?, 'draft', ?)",
      id, u.id, title,
      String(b.pitch || `Imported from ${src}`),
      String(b.genre || "Action"), "Web", String(b.artStyle || "match the existing art"),
      Date.now(),
    );

    const dest = path.join(ASSET_DIR, id);
    const taskId = uid("tsk"); // the import itself, so the assets belong to something
    for (const f of picked) {
      const to = path.join(dest, f.rel);
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(f.abs, to);
      const ext = path.extname(f.rel).toLowerCase();
      const isText = TEXT.has(ext) && f.bytes < 512 * 1024;
      run(
        "INSERT INTO assets (id, project_id, task_id, kind, name, file, text, meta_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        uid("ast"), id, taskId,
        isText ? (ext === ".md" ? "doc" : "code") : ext === ".mp3" ? "sfx" : "art",
        f.rel, `${id}/${f.rel}`,
        isText ? readFileSync(to, "utf8") : null,
        JSON.stringify({ imported: true }), Date.now(),
      );
    }

    return NextResponse.json({ id, files: picked.length, bytes: total, title });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 400 });
  }
}
