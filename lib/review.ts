import { statSync, existsSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { all, ASSET_DIR } from "./db";
import { resolveProjectFile } from "./providers";

/**
 * The producer's eyes.
 *
 * Nothing used to inspect a delivered asset: an off-model sprite, a silent mp3
 * and a correct one were indistinguishable to the system, and a task was "done"
 * the moment the desk said so. Two layers now stand between a desk and done:
 *
 *   1. inspect()  - mechanical, free, certain. File sizes, JS syntax, and the
 *      link check: does every filename the code references actually exist?
 *   2. reviewTask() in agents.ts - the producer reads the brief, the summary
 *      and these findings, then accepts or rejects with a note.
 *
 * Layer 1 exists because layer 2 cannot see. The producer has no vision model
 * and no ears; it is reviewing claims. A claim checked against the filesystem
 * is worth more than a paragraph of confident prose about it.
 */

export type Finding = { asset: string; severity: "fail" | "warn"; note: string };

/** extensions the code is allowed to reference and we can verify on disk */
const REF = /["'`]([A-Za-z0-9_\-./]+\.(?:png|jpe?g|gif|webp|svg|mp3|wav|ogg|glb|json|js|css))["'`]/g;

/** audio this small is silence or a truncated download, never a real sound */
const MIN_AUDIO = 2_000;
const MIN_IMAGE = 200;

export function inspect(projectId: string, taskId: string): Finding[] {
  const rows = all<any>(
    "SELECT name, kind, file, text, meta_json FROM assets WHERE project_id = ? AND task_id = ?",
    projectId,
    taskId,
  );
  const out: Finding[] = [];
  const root = path.resolve(ASSET_DIR, projectId);

  for (const a of rows) {
    // ---- binary deliverables: is there really bytes behind the name?
    if (a.file) {
      const abs = path.resolve(ASSET_DIR, a.file);
      let bytes = -1;
      try {
        bytes = statSync(abs).size;
      } catch {
        out.push({ asset: a.name, severity: "fail", note: "recorded as delivered but the file is not on disk" });
        continue;
      }
      const ext = path.extname(abs).toLowerCase();
      if (bytes === 0) out.push({ asset: a.name, severity: "fail", note: "file is 0 bytes" });
      else if ([".mp3", ".wav", ".ogg"].includes(ext) && bytes < MIN_AUDIO)
        out.push({ asset: a.name, severity: "fail", note: `audio is only ${bytes} bytes - silent or truncated` });
      else if ([".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif"].includes(ext) && bytes < MIN_IMAGE)
        out.push({ asset: a.name, severity: "fail", note: `image is only ${bytes} bytes` });

      const meta = a.meta_json ? safeJson(a.meta_json) : null;
      if (meta?.placeholder)
        out.push({ asset: a.name, severity: "warn", note: "placeholder stand-in, not real art (no IMAGE_API_KEY)" });
    }

    // ---- text deliverables: does it parse, and does it reference real files?
    if (typeof a.text === "string") {
      if (!a.text.trim()) {
        out.push({ asset: a.name, severity: "fail", note: "file is empty" });
        continue;
      }
      if (/\b(TODO|FIXME|rest unchanged|your code here|\.\.\.\s*$)/im.test(a.text) && a.name.endsWith(".js"))
        out.push({ asset: a.name, severity: "warn", note: "looks like it contains a placeholder instead of finished code" });

      if (a.name.endsWith(".js")) {
        try {
          // compile only - never run model-written code on the server
          new vm.Script(a.text, { filename: a.name });
        } catch (e) {
          out.push({
            asset: a.name,
            severity: "fail",
            note: `does not parse as JavaScript: ${e instanceof Error ? e.message.split("\n")[0] : e}`,
          });
        }
      }

      // the link check: every file the code names must exist beside it
      if (/\.(js|html|css|json)$/.test(a.name)) {
        const missing = new Set<string>();
        for (const m of a.text.matchAll(REF)) {
          const ref = m[1];
          if (/^(https?:)?\/\//.test(ref)) {
            out.push({ asset: a.name, severity: "warn", note: `references an external URL (${ref.slice(0, 40)}) - it will not load offline` });
            continue;
          }
          // Resolve the way a BROWSER will, which is not the same rule for
          // every file type. A relative URL inside a .js file is resolved
          // against the document that loaded it - index.html at the root - not
          // against the script's own folder. CSS url() and HTML attributes do
          // resolve against their own file. Getting this wrong fails correct
          // code: js/audio.js asking for 'theme_menu.mp3' was read as
          // js/theme_menu.mp3, and a perfectly good task got sent back.
          const base = a.name.endsWith(".js") ? root : path.resolve(root, path.dirname(a.name));
          const found = resolveProjectFile(root, path.relative(root, path.resolve(base, ref)));
          if (!found) missing.add(ref);
          else if (path.extname(found).toLowerCase() !== path.extname(ref).toLowerCase())
            out.push({
              asset: a.name,
              severity: "warn",
              note: `references '${ref}' but the file on disk is '${path.basename(found)}' - it will load, and should be renamed once real art exists`,
            });
        }
        for (const ref of [...missing].slice(0, 8))
          out.push({ asset: a.name, severity: "fail", note: `references '${ref}' which does not exist in the project` });
      }
    }
  }

  if (!rows.length) out.push({ asset: "(nothing)", severity: "fail", note: "the task finished without delivering a single asset" });
  return out;
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

/** one line per finding, for the producer's prompt and the office log */
export const summarise = (f: Finding[]) =>
  f.length ? f.map((x) => `- [${x.severity}] ${x.asset}: ${x.note}`).join("\n") : "- no mechanical problems found";
