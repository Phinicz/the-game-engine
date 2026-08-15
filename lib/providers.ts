import { writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ASSET_DIR } from "./db";

/**
 * Thin fetch wrappers around the four asset providers.
 *
 * House rule: a missing API key is NOT an exception. Every provider returns
 * { ok: false, reason } so the executing model can read the failure, tell the
 * player, and keep building the rest of the game. The user shipped this
 * knowing some keys are absent.
 */

export type Gen =
  | { ok: true; file: string; bytes: number; meta?: Record<string, unknown> }
  | { ok: false; reason: string };

const env = (k: string, d = "") => process.env[k]?.trim() || d;

function store(projectId: string, name: string, data: Buffer | string): string {
  const dir = path.join(ASSET_DIR, projectId);
  mkdirSync(dir, { recursive: true });
  let safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
  // models reuse names; never let one generation silently overwrite another
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  for (let n = 2; existsSync(path.join(dir, safe)); n++) safe = `${stem}_${n}${ext}`;
  writeFileSync(path.join(dir, safe), data as any);
  return `${projectId}/${safe}`;
}

/**
 * Write a generated text file (source, GDD, level JSON) into the project
 * folder. This is what turns data/assets/<projectId>/ from a bag of loose
 * downloads into a real web root: index.html lands beside the PNGs and MP3s
 * the other desks produced, which is exactly what /api/play serves and exactly
 * the folder Capacitor wants as its webDir.
 *
 * Unlike store() this OVERWRITES - write_file is documented as idempotent on a
 * path, and a coder rewriting src/game.js must not end up with game_2.js.
 */
export function storeText(projectId: string, relPath: string, contents: string): string {
  const rel = String(relPath).replace(/\\/g, "/").replace(/^\/+/, "");
  const root = path.resolve(ASSET_DIR, projectId);
  const abs = path.resolve(root, rel);
  // the path comes from a model; ../../ must not escape the project
  if (abs !== root && !abs.startsWith(root + path.sep))
    throw new Error(`refusing to write outside the project: ${relPath}`);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, contents, "utf8");
  return `${projectId}/${rel}`;
}

/**
 * Find the file a game is asking for, allowing a different extension in the
 * same media family.
 *
 * The studio plans deliverables by name ("tile_grass.png") but what lands on
 * disk depends on which providers have keys - with no IMAGE_API_KEY the stand-in
 * is an SVG. The coder is then given a manifest saying .svg and a brief saying
 * .png, and it picks one; measured, it kept choosing .png through two rounds of
 * the producer sending it back. That is a mismatch to resolve, not a model to
 * scold: an <img> renders an SVG perfectly well as long as the bytes and the
 * content-type agree, which is why the caller types the response from the file
 * it actually found. One rule, shared by /api/play and the link check, so the
 * game that renders and the review that passes agree on what exists.
 */
const SAME_MEDIA = [
  [".png", ".svg", ".jpg", ".jpeg", ".webp", ".gif"],
  [".mp3", ".wav", ".ogg"],
];

export function resolveProjectFile(root: string, rel: string): string | null {
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  if (existsSync(abs)) return abs;
  const ext = path.extname(abs).toLowerCase();
  const family = SAME_MEDIA.find((g) => g.includes(ext));
  if (!family) return null;
  const stem = abs.slice(0, abs.length - ext.length);
  for (const alt of family) if (alt !== ext && existsSync(stem + alt)) return stem + alt;
  return null;
}

/**
 * The project folder as it really is. One walk, shared by the list_files tool,
 * the FILES panel and the exporter, so what a desk sees, what you see and what
 * you download can never disagree.
 */
export function listProjectFiles(projectId: string): { path: string; bytes: number }[] {
  const root = path.join(ASSET_DIR, projectId);
  const out: { path: string; bytes: number }[] = [];
  const walk = (dir: string, prefix = "") => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // nothing written yet
    }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel);
      else {
        let bytes = 0;
        try {
          bytes = statSync(path.join(dir, e.name)).size;
        } catch {
          /* vanished mid-walk */
        }
        out.push({ path: rel, bytes });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Served by both /api/assets and /api/play. */
export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".glb": "model/gltf-binary",
};

/**
 * Give a model-chosen name exactly one extension. The models routinely name an
 * asset "sfx_flap.mp3", and store() would then write sfx_flap.mp3.mp3 - which
 * works (the manifest tells the coder the real name) but looks broken and
 * breaks any tool that assumes name+ext. Strip a trailing copy of the target
 * extension before store() adds it.
 */
export const named = (name: string, ext: string) =>
  name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext;

/** cancellation token for the run a call belongs to */
export type Cancel = { signal?: AbortSignal };

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); rej(new Error("cancelled")); }, { once: true });
  });

/**
 * fetch + timeout + retry + cancellation. A single 429 or 503 used to fail a
 * task outright; the only retry logic in the system was a sentence in the
 * prompt asking the model not to. Backoff is exponential with jitter, honours
 * Retry-After, and gives up after ATTEMPTS. 4xx other than 429 are not retried
 * because they will not get better.
 */
export async function jfetch(url: string, init: RequestInit, timeoutMs = 120_000, cancel?: Cancel) {
  const ATTEMPTS = 3;
  let last = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (cancel?.signal?.aborted) throw new Error("cancelled");
    const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
    if (cancel?.signal) signals.push(cancel.signal);
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.any(signals) });
    } catch (e) {
      if (cancel?.signal?.aborted) throw new Error("cancelled");
      last = e instanceof Error ? e.message : String(e);
      if (attempt === ATTEMPTS) throw new Error(last);
      await sleep(400 * 2 ** attempt + Math.random() * 250, cancel?.signal);
      continue;
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => "");
    last = `${res.status} ${res.statusText} ${body.slice(0, 300)}`;
    if (!(res.status === 429 || res.status >= 500) || attempt === ATTEMPTS) throw new Error(last);
    const ra = Number(res.headers.get("retry-after"));
    await sleep(ra > 0 ? ra * 1000 : 400 * 2 ** attempt + Math.random() * 250, cancel?.signal);
  }
  throw new Error(last);
}

const fail = (e: unknown): Gen => ({
  ok: false,
  reason: e instanceof Error ? e.message : String(e),
});

/* ------------------------------------------------------------------ images */

export async function generateImage(
  projectId: string,
  name: string,
  prompt: string,
  size = "1024x1024",
  cancel?: Cancel,
): Promise<Gen> {
  const key = env("IMAGE_API_KEY");
  if (!key) return placeholderImage(projectId, name, prompt);
  try {
    const res = await jfetch(`${env("IMAGE_BASE_URL", "https://api.openai.com/v1")}/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: env("IMAGE_MODEL", "gpt-image-2"),
        prompt,
        size,
        n: 1,
      }),
    }, 120_000, cancel);
    const json: any = await res.json();
    const d = json?.data?.[0];
    let buf: Buffer;
    if (d?.b64_json) buf = Buffer.from(d.b64_json, "base64");
    else if (d?.url) buf = Buffer.from(await (await jfetch(d.url, {}, 120_000, cancel)).arrayBuffer());
    else throw new Error("image response had neither b64_json nor url");
    const file = store(projectId, named(name, ".png"), buf);
    return { ok: true, file, bytes: buf.length, meta: { prompt, size } };
  } catch (e) {
    return fail(e);
  }
}

/** No key? Still hand back something the gallery can render. */
function placeholderImage(projectId: string, name: string, prompt: string): Gen {
  const hue = [...prompt].reduce((a, c) => (a + c.charCodeAt(0)) % 360, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
<rect width="512" height="512" fill="hsl(${hue} 45% 18%)"/>
<rect x="16" y="16" width="480" height="480" fill="none" stroke="hsl(${hue} 60% 55%)" stroke-width="4" stroke-dasharray="12 8"/>
<text x="256" y="240" font-family="monospace" font-size="22" fill="hsl(${hue} 70% 75%)" text-anchor="middle">CONCEPT PENDING</text>
<text x="256" y="276" font-family="monospace" font-size="13" fill="hsl(${hue} 40% 62%)" text-anchor="middle">${prompt.slice(0, 46).replace(/[<&>]/g, "")}</text>
<text x="256" y="470" font-family="monospace" font-size="11" fill="hsl(${hue} 30% 50%)" text-anchor="middle">set IMAGE_API_KEY to render for real</text></svg>`;
  const file = store(projectId, named(name, ".svg"), svg);
  return {
    ok: true,
    file,
    bytes: svg.length,
    meta: { placeholder: true, prompt, note: "IMAGE_API_KEY not set - placeholder art" },
  };
}

/* ------------------------------------------------------------- meshy (3D) */

const MESHY = () => env("MESHY_BASE_URL", "https://api.meshy.ai");

async function meshyPoll(taskUrl: string, key: string, cancel?: Cancel): Promise<any> {
  // ponytail: dumb poll loop. Meshy previews land in ~1-3min; 5min ceiling.
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    if (cancel?.signal?.aborted) throw new Error("cancelled");
    const t: any = await (
      await jfetch(taskUrl, { headers: { authorization: `Bearer ${key}` } }, 30_000, cancel)
    ).json();
    const s = t.status ?? t.result?.status;
    if (s === "SUCCEEDED") return t;
    if (s === "FAILED" || s === "CANCELED")
      throw new Error(`meshy task ${s}: ${t.task_error?.message ?? ""}`);
    await sleep(6000, cancel?.signal);
  }
  throw new Error("meshy task timed out after 5 minutes");
}

async function meshyDownload(
  projectId: string,
  name: string,
  task: any,
  key: string,
  cancel?: Cancel,
): Promise<Gen> {
  const url = task.model_urls?.glb || task.model_urls?.fbx || task.model_url;
  if (!url) throw new Error("meshy task finished with no model url");
  const buf = Buffer.from(
    await (await jfetch(url, {}, 120_000, cancel)).arrayBuffer(),
  );
  const file = store(projectId, named(name, ".glb"), buf);
  return {
    ok: true,
    file,
    bytes: buf.length,
    meta: { thumbnail: task.thumbnail_url, meshyTaskId: task.id },
  };
}

export async function meshyTextTo3D(
  projectId: string,
  name: string,
  prompt: string,
  artStyle = "realistic",
  cancel?: Cancel,
): Promise<Gen> {
  const key = env("MESHY_API_KEY");
  if (!key) return { ok: false, reason: "MESHY_API_KEY not set - 3D shop is closed" };
  try {
    const create: any = await (
      await jfetch(`${MESHY()}/openapi/v2/text-to-3d`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          mode: "preview",
          prompt,
          art_style: artStyle,
          should_remesh: true,
        }),
      }, 60_000, cancel)
    ).json();
    const id = create.result ?? create.id;
    const task = await meshyPoll(`${MESHY()}/openapi/v2/text-to-3d/${id}`, key, cancel);
    return await meshyDownload(projectId, name, task, key, cancel);
  } catch (e) {
    return fail(e);
  }
}

export async function meshyImageTo3D(
  projectId: string,
  name: string,
  imageUrl: string,
  cancel?: Cancel,
): Promise<Gen> {
  const key = env("MESHY_API_KEY");
  if (!key) return { ok: false, reason: "MESHY_API_KEY not set - 3D shop is closed" };
  try {
    const create: any = await (
      await jfetch(`${MESHY()}/openapi/v1/image-to-3d`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ image_url: imageUrl, enable_pbr: true, should_remesh: true }),
      }, 60_000, cancel)
    ).json();
    const id = create.result ?? create.id;
    const task = await meshyPoll(`${MESHY()}/openapi/v1/image-to-3d/${id}`, key, cancel);
    return await meshyDownload(projectId, name, task, key, cancel);
  } catch (e) {
    return fail(e);
  }
}

/* ------------------------------------------------------- elevenlabs audio */

const XI = "https://api.elevenlabs.io/v1";

async function xi(
  projectId: string,
  name: string,
  endpoint: string,
  body: unknown,
  cancel?: Cancel,
): Promise<Gen> {
  const key = env("ELEVENLABS_API_KEY");
  if (!key) return { ok: false, reason: "ELEVENLABS_API_KEY not set - audio booth is locked" };
  try {
    const res = await jfetch(`${XI}${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json", "xi-api-key": key },
      body: JSON.stringify(body),
    }, 180_000, cancel);
    const buf = Buffer.from(await res.arrayBuffer());
    const file = store(projectId, named(name, ".mp3"), buf);
    return { ok: true, file, bytes: buf.length };
  } catch (e) {
    return fail(e);
  }
}

export const generateMusic = (p: string, n: string, prompt: string, seconds = 30, cancel?: Cancel) =>
  xi(p, n, "/music", {
    prompt,
    music_length_ms: Math.min(Math.max(seconds, 10), 300) * 1000,
  }, cancel);

export const generateSfx = (p: string, n: string, prompt: string, seconds = 3, cancel?: Cancel) =>
  xi(p, n, "/sound-generation", {
    text: prompt,
    duration_seconds: Math.min(Math.max(seconds, 0.5), 22),
    prompt_influence: 0.4,
  }, cancel);

export const generateVoice = (p: string, n: string, text: string, voiceId?: string, cancel?: Cancel) =>
  xi(
    p,
    n,
    `/text-to-speech/${voiceId || env("ELEVENLABS_VOICE_ID", "21m00Tcm4TlvDq8ikWAM")}?output_format=mp3_44100_128`,
    { text, model_id: "eleven_multilingual_v2" },
    cancel,
  );

/* ------------------------------------------------------------ key status */

export const keyStatus = () => ({
  // the planner is provider-agnostic now: either an Anthropic key or the
  // OpenAI-compatible one the executor uses will do
  planner: !!(env("ANTHROPIC_API_KEY") || env("PLANNER_API_KEY") || env("DEEPSEEK_API_KEY")),
  executor: !!env("DEEPSEEK_API_KEY"),
  image: !!env("IMAGE_API_KEY"),
  meshy: !!env("MESHY_API_KEY"),
  audio: !!env("ELEVENLABS_API_KEY"),
});
