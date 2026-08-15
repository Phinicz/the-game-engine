import { readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import { all, ASSET_DIR, charge, get, logEvent, run, uid } from "./db";
import * as P from "./providers";

/**
 * ONE registry, used for three things:
 *   1. the JSON schemas handed to the executor model (OpenAI tool format)
 *   2. the "toolbook" - plain-English training text injected into BOTH models'
 *      system prompts so the planner only plans things the staff can actually
 *      do, and the executor knows the gotchas before it burns credits
 *   3. the credit price list shown in the UI
 * Add a tool here and every one of those updates itself.
 */

export type Ctx = {
  projectId: string;
  userId: string;
  taskId: string;
  /** which desk is calling - used so the office animates the right sprite */
  role: Role;
  /** aborts every in-flight provider call when the run is stopped */
  signal?: AbortSignal;
};

export type Tool = {
  name: string;
  /** the desk that owns this tool */
  role: Role;
  /** other desks allowed to use it (the designer writes files too) */
  also?: Role[];
  credits: number;
  /** one line: what it does */
  what: string;
  /** when to reach for it, and when NOT to */
  when: string;
  /** the mistake a model makes with this tool if nobody warns it */
  gotcha: string;
  example: string;
  params: {
    type: "object";
    properties: Record<string, any>;
    required: string[];
  };
  run: (ctx: Ctx, a: any) => Promise<unknown>;
};

export type Role = "design" | "art" | "model3d" | "audio" | "code" | "any";

export const ROLE_LABEL: Record<Role, string> = {
  design: "Designer",
  art: "Pixel Artist",
  model3d: "3D Modeler",
  audio: "Sound Engineer",
  code: "Programmer",
  any: "Studio",
};

/* ------------------------------------------------------------- helpers */

function saveAsset(
  ctx: Ctx,
  kind: string,
  name: string,
  body: { file?: string; text?: string; meta?: unknown },
) {
  const id = uid("ast");
  run(
    "INSERT INTO assets (id, project_id, task_id, kind, name, file, text, meta_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    id,
    ctx.projectId,
    ctx.taskId,
    kind,
    name,
    body.file ?? null,
    body.text ?? null,
    body.meta ? JSON.stringify(body.meta) : null,
    Date.now(),
  );
  logEvent(ctx.projectId, ctx.role, "asset", `Delivered ${name}`, { assetId: id, kind });
  return id;
}

/**
 * Resolve an asset by id, by name, or by the filename it has on disk.
 *
 * The last one matters: every brief now lists the project's real FILENAMES
 * ("music_loop.mp3"), while the asset's name is the slug the desk chose
 * ("music_loop"). Without the file lookup the coder reads the manifest, asks
 * for exactly what it was shown, is told "no asset matching 'music_loop.mp3'",
 * and burns its whole step budget guessing - measured on a real run.
 */
function findAsset(ctx: Ctx, idOrName: string) {
  const q = String(idOrName).replace(/^\/+/, "");
  return (
    get<any>("SELECT * FROM assets WHERE project_id = ? AND id = ?", ctx.projectId, q) ??
    get<any>(
      "SELECT * FROM assets WHERE project_id = ? AND name = ? ORDER BY created_at DESC",
      ctx.projectId,
      q,
    ) ??
    // as it appears on disk / in the manifest, e.g. "music_loop.mp3"
    get<any>(
      "SELECT * FROM assets WHERE project_id = ? AND file LIKE ? ORDER BY created_at DESC",
      ctx.projectId,
      `%/${q}`,
    ) ??
    // the manifest name minus its extension, e.g. "music_loop.mp3" -> "music_loop"
    get<any>(
      "SELECT * FROM assets WHERE project_id = ? AND name = ? ORDER BY created_at DESC",
      ctx.projectId,
      q.replace(/\.[^./]+$/, ""),
    ) ??
    get<any>(
      "SELECT * FROM assets WHERE project_id = ? AND name LIKE ? ORDER BY created_at DESC",
      ctx.projectId,
      `%${q}%`,
    )
  );
}

/**
 * Charge up front, refund if the provider did not deliver. Nobody pays for a
 * 500 from ElevenLabs - and nobody pays for a PLACEHOLDER either. With no
 * IMAGE_API_KEY, generate_image returns ok:true with a stand-in SVG; billed as
 * a real generation that quietly cost 92 credits across one run.
 */
async function paid<T extends { ok: boolean; meta?: any }>(
  ctx: Ctx,
  credits: number,
  work: () => Promise<T>,
): Promise<T> {
  if (credits > 0 && !charge(ctx.userId, credits))
    throw new Error(
      "OUT_OF_CREDITS: the studio is broke. Call finish_task now and summarise what you managed to deliver.",
    );
  const refund = () => charge(ctx.userId, -credits); // negative charge = credit back
  let r: T;
  try {
    r = await work();
  } catch (e) {
    refund();
    throw e;
  }
  if (!r.ok || r.meta?.placeholder) refund();
  return r;
}

const S = (desc: string) => ({ type: "string", description: desc });

/* --------------------------------------------------------------- tools */

export const TOOLS: Tool[] = [
  {
    name: "generate_image",
    role: "art",
    credits: 4,
    what: "Text-to-image. Concept art, sprites, tilesets, UI, key art, textures.",
    when:
      "Any 2D visual. Also use it FIRST when you want a 3D model of something specific - an image-to-3D pass keeps the silhouette on-model far better than text-to-3D.",
    gotcha:
      "The model has no memory of your game. Repeat the art direction (style, palette, camera, background) in EVERY prompt or asset 7 will not match asset 1. For sprites always say 'on a plain flat background, centered, full body'.",
    example:
      'generate_image({name:"hero_idle", prompt:"16-bit pixel art sprite of a soot-covered clockwork knight, side view, full body, centered on flat magenta background, limited 24-colour palette, crisp pixels", size:"1024x1024"})',
    params: {
      type: "object",
      properties: {
        name: S("short slug, no spaces, e.g. hero_idle"),
        prompt: S("full standalone prompt including the art direction"),
        size: { type: "string", enum: ["1024x1024", "1536x1024", "1024x1536"] },
      },
      required: ["name", "prompt"],
    },
    run: async (ctx, a) => {
      const r = await paid(ctx, 4, () =>
        P.generateImage(ctx.projectId, a.name, a.prompt, a.size ?? "1024x1024", ctx),
      );
      if (!r.ok) return r;
      return { ...r, asset_id: saveAsset(ctx, "art", a.name, { file: r.file, meta: r.meta }) };
    },
  },
  {
    name: "generate_3d_model",
    role: "model3d",
    credits: 25,
    what: "Meshy AI text-to-3D. Returns a downloadable .glb mesh.",
    when: "Props, characters, environment pieces for a 3D game. One object per call.",
    gotcha:
      "Expensive and slow (1-3 min). Describe ONE object, never a scene ('a scene with a castle and trees' returns mush). Say the object, material, and that it should be a single closed mesh in T-pose if it is a character.",
    example:
      'generate_3d_model({name:"lantern_prop", prompt:"a rusted brass storm lantern with cracked glass, single object, game-ready low poly", art_style:"realistic"})',
    params: {
      type: "object",
      properties: {
        name: S("short slug"),
        prompt: S("ONE object, with material detail"),
        art_style: { type: "string", enum: ["realistic", "sculpture"] },
      },
      required: ["name", "prompt"],
    },
    run: async (ctx, a) => {
      const r = await paid(ctx, 25, () =>
        P.meshyTextTo3D(ctx.projectId, a.name, a.prompt, a.art_style ?? "realistic", ctx),
      );
      if (!r.ok) return r;
      return { ...r, asset_id: saveAsset(ctx, "model3d", a.name, { file: r.file, meta: r.meta }) };
    },
  },
  {
    name: "image_to_3d",
    role: "model3d",
    credits: 25,
    what: "Meshy AI image-to-3D: turns an image asset you already made into a .glb.",
    when:
      "Preferred over text-to-3D whenever the look matters. Make the concept with generate_image first, then convert it.",
    gotcha:
      "The source image must be ONE object on a plain background. Screenshots, collages or busy scenes produce garbage.",
    example: 'image_to_3d({name:"lantern_mesh", source_asset:"lantern_concept"})',
    params: {
      type: "object",
      properties: {
        name: S("short slug for the mesh"),
        source_asset: S("asset_id or name of an image asset in this project"),
      },
      required: ["name", "source_asset"],
    },
    run: async (ctx, a) => {
      const src = findAsset(ctx, a.source_asset);
      if (!src?.file) return { ok: false, reason: `no image asset matching '${a.source_asset}'` };
      const buf = readFileSync(path.join(ASSET_DIR, src.file));
      const mime = src.file.endsWith(".svg") ? "image/svg+xml" : "image/png";
      const r = await paid(ctx, 25, () =>
        P.meshyImageTo3D(ctx.projectId, a.name, `data:${mime};base64,${buf.toString("base64")}`, ctx),
      );
      if (!r.ok) return r;
      return { ...r, asset_id: saveAsset(ctx, "model3d", a.name, { file: r.file, meta: r.meta }) };
    },
  },
  {
    name: "generate_music",
    role: "audio",
    credits: 12,
    what: "ElevenLabs music. Full instrumental tracks.",
    when: "Menu themes, level loops, boss music, credits.",
    gotcha:
      "Ask for a loopable arrangement explicitly or you get a track that ends. Name the instruments, tempo and mood - genre alone is too vague. 10-300s.",
    example:
      'generate_music({name:"theme_menu", prompt:"loopable 90s JRPG main menu theme, warm analog synth pads, soft harp arpeggio, 80bpm, hopeful and slightly melancholy, no drums", seconds:45})',
    params: {
      type: "object",
      properties: {
        name: S("short slug"),
        prompt: S("instruments + tempo + mood + 'loopable'"),
        seconds: { type: "number", description: "10-300" },
      },
      required: ["name", "prompt"],
    },
    run: async (ctx, a) => {
      const r = await paid(ctx, 12, () =>
        P.generateMusic(ctx.projectId, a.name, a.prompt, a.seconds ?? 40, ctx),
      );
      if (!r.ok) return r;
      return { ...r, asset_id: saveAsset(ctx, "music", a.name, { file: r.file, meta: { prompt: a.prompt } }) };
    },
  },
  {
    name: "generate_sfx",
    role: "audio",
    credits: 3,
    what: "ElevenLabs sound effects, up to 22 seconds.",
    when: "Jumps, hits, UI clicks, pickups, ambience beds, footsteps.",
    gotcha:
      "Describe the SOUND, not the event. 'player jumps' is weak; 'short springy cloth-and-boot whoosh, dry, no reverb, 0.4s' is right. Keep UI sounds under 1 second.",
    example: 'generate_sfx({name:"sfx_coin", prompt:"bright metallic coin pickup chime, two quick ascending notes, arcade, dry", seconds:1})',
    params: {
      type: "object",
      properties: {
        name: S("short slug"),
        prompt: S("describe the sound itself, its length and its space"),
        seconds: { type: "number", description: "0.5-22" },
      },
      required: ["name", "prompt"],
    },
    run: async (ctx, a) => {
      const r = await paid(ctx, 3, () =>
        P.generateSfx(ctx.projectId, a.name, a.prompt, a.seconds ?? 2, ctx),
      );
      if (!r.ok) return r;
      return { ...r, asset_id: saveAsset(ctx, "sfx", a.name, { file: r.file, meta: { prompt: a.prompt } }) };
    },
  },
  {
    name: "generate_voice",
    role: "audio",
    credits: 5,
    what: "ElevenLabs text-to-speech for voice acting a written line.",
    when: "Barks, narration, intro monologue, tutorial VO.",
    gotcha:
      "Delivery comes from punctuation and the words themselves - stage directions like '(angrily)' get read out loud. Use ellipses and commas for pacing. One line per call, and reuse the same voice_id for the same character.",
    example:
      'generate_voice({name:"vo_intro_01", character:"Narrator", line:"The clock towers stopped a hundred years ago... and nobody has slept since."})',
    params: {
      type: "object",
      properties: {
        name: S("short slug"),
        character: S("who is speaking"),
        line: S("the exact words to speak, no stage directions"),
        voice_id: S("optional ElevenLabs voice id, keep it stable per character"),
      },
      required: ["name", "character", "line"],
    },
    run: async (ctx, a) => {
      const r = await paid(ctx, 5, () =>
        P.generateVoice(ctx.projectId, a.name, a.line, a.voice_id, ctx),
      );
      if (!r.ok) return r;
      return {
        ...r,
        asset_id: saveAsset(ctx, "voice", a.name, {
          file: r.file,
          meta: { character: a.character, line: a.line },
        }),
      };
    },
  },
  {
    name: "write_file",
    role: "code",
    also: ["design"], // the designer writes the GDD, level data and dialogue
    credits: 1,
    what: "Write a text file into the project: source code, design docs, JSON data.",
    when:
      "Game code, the design doc, level/dialogue data, README. Overwrites the same path silently.",
    gotcha:
      "Write COMPLETE files - no '// rest unchanged' placeholders, nobody is coming to fill them in. The project folder IS the game's web root: index.html must be at the top level, and every image/audio file the studio generated already sits beside it under the EXACT filename listed in your task. Use those names verbatim - do not invent an extension, do not prefix a folder. A .svg is not a .png. The game runs in a sandboxed frame: localStorage, sessionStorage and cookies all THROW, so keep state in a plain variable or wrap any use in try/catch, and never call out to a CDN or an external URL - only your own files exist.",
    example: 'write_file({path:"src/player.js", contents:"export class Player { ... }"})',
    params: {
      type: "object",
      properties: {
        path: S("repo-relative path, e.g. src/main.js or docs/gdd.md"),
        contents: S("the complete file contents"),
      },
      required: ["path", "contents"],
    },
    run: async (ctx, a) =>
      paid(ctx, 1, async () => {
        // text lands on disk next to the generated art and audio so the folder
        // is directly playable/packageable, and in the DB so read_asset works
        const file = P.storeText(ctx.projectId, a.path, String(a.contents));
        return {
          ok: true as const,
          asset_id: saveAsset(ctx, a.path.endsWith(".md") ? "doc" : "code", a.path, {
            text: a.contents,
            file,
          }),
          lines: String(a.contents).split("\n").length,
        };
      }),
  },
  {
    name: "list_files",
    role: "any",
    credits: 0,
    what: "List the project folder as it really is on disk: every path, with its size in bytes.",
    when:
      "Before writing or editing code, and any time you need the EXACT filename of a sprite or sound. This is the ground truth - list_assets shows what the studio recorded, this shows what actually exists.",
    gotcha:
      "Free, so there is no reason to guess a filename. The paths here are exactly what the game must reference: they are relative to the web root, where index.html lives. A 0-byte file is a broken one.",
    example: "list_files({})",
    params: { type: "object", properties: {}, required: [] },
    run: async (ctx) => ({
      files: P.listProjectFiles(ctx.projectId),
      root: "the game's web root - these paths are what index.html must reference",
    }),
  },
  {
    name: "edit_file",
    role: "code",
    also: ["design"],
    credits: 1,
    what: "Change one part of a file that already exists, leaving the rest untouched.",
    when:
      "Fixing a bug, changing a constant, correcting an asset filename. ALWAYS prefer this to rewriting a file you only need to change a little - rewriting a long file wastes your output budget and usually truncates.",
    gotcha:
      "`find` must appear EXACTLY ONCE in the file, copied verbatim including indentation and punctuation. If it appears twice, or not at all, nothing is changed and you are told so - read the file first and include enough surrounding lines to be unique.",
    example:
      'edit_file({path:"game.js", find:"const SPEED = 2;", replace:"const SPEED = 4;"})',
    params: {
      type: "object",
      properties: {
        path: S("the file to change, e.g. game.js"),
        find: S("the exact text to replace, unique in the file"),
        replace: S("what to put there instead"),
      },
      required: ["path", "find", "replace"],
    },
    run: async (ctx, a) =>
      paid(ctx, 1, async () => {
        const rel = String(a.path).replace(/\\/g, "/").replace(/^\/+/, "");
        const root = path.resolve(ASSET_DIR, ctx.projectId);
        const abs = path.resolve(root, rel);
        if (!abs.startsWith(root + path.sep))
          return { ok: false as const, reason: `'${rel}' is outside the project` };
        let text: string;
        try {
          text = readFileSync(abs, "utf8");
        } catch {
          return { ok: false as const, reason: `'${rel}' does not exist - call list_files, or write_file to create it` };
        }
        const hits = text.split(a.find).length - 1;
        if (hits === 0)
          return { ok: false as const, reason: `that exact text is not in '${rel}'. Read it again and copy the line verbatim.` };
        if (hits > 1)
          return { ok: false as const, reason: `that text appears ${hits} times in '${rel}'. Include more surrounding lines so it is unique.` };
        const next = text.replace(a.find, a.replace);
        P.storeText(ctx.projectId, rel, next);
        // keep the DB copy in step, or read_asset serves the stale version
        run("UPDATE assets SET text = ? WHERE project_id = ? AND name = ?", next, ctx.projectId, rel);
        logEvent(ctx.projectId, ctx.role, "asset", `Edited ${rel}`, { path: rel });
        return { ok: true as const, path: rel, lines: next.split("\n").length };
      }),
  },
  {
    name: "list_assets",
    role: "any",
    credits: 0,
    what: "List everything the studio has produced for this project so far.",
    when: "Before generating anything, to avoid duplicating a teammate's work.",
    gotcha: "Free. There is no excuse for not calling it first.",
    example: "list_assets({})",
    params: { type: "object", properties: {}, required: [] },
    run: async (ctx) => ({
      assets: all<any>(
        "SELECT id, kind, name FROM assets WHERE project_id = ? ORDER BY created_at",
        ctx.projectId,
      ),
    }),
  },
  {
    name: "read_asset",
    role: "any",
    credits: 0,
    what: "Read back a text asset (code or design doc) or the metadata of a binary one.",
    when: "Before editing a file someone else wrote, or to follow the design doc.",
    gotcha: "Binary assets return metadata only - you cannot see images or hear audio.",
    example: 'read_asset({asset:"docs/gdd.md"})',
    params: {
      type: "object",
      properties: { asset: S("asset_id or name/path") },
      required: ["asset"],
    },
    run: async (ctx, a) => {
      const r = findAsset(ctx, a.asset);
      if (!r) return { ok: false, reason: `no asset matching '${a.asset}'` };
      return { ok: true, kind: r.kind, name: r.name, text: r.text, file: r.file, meta: r.meta_json };
    },
  },
  {
    name: "finish_task",
    role: "any",
    credits: 0,
    what: "Hand the task back to the producer. ALWAYS the last call you make.",
    when: "The moment the task's deliverables exist. Also call it if you are blocked.",
    gotcha:
      "Do not call it before actually producing something, and do not keep working after it.",
    example: 'finish_task({summary:"3 enemy sprites + hit sfx", blocked:false})',
    params: {
      type: "object",
      properties: {
        summary: S("one sentence, what you delivered"),
        blocked: { type: "boolean", description: "true if you could not finish" },
      },
      required: ["summary"],
    },
    run: async () => ({ ok: true, done: true }),
  },
];

export const byName = (n: string) => TOOLS.find((t) => t.name === n);

/**
 * The ONLY way anything should call a tool. Validates existence, desk
 * permission and required arguments, and turns every failure into a structured
 * reason the model can act on.
 *
 * This lives here rather than in the runner because a tool body must be safe
 * from any caller: a truncated tool call once reached write_file as {} and blew
 * up on `undefined.endsWith`, which the model saw as an opaque TypeError.
 */
export async function invokeTool(
  ctx: Ctx,
  name: string,
  args: any,
  role: Role,
): Promise<{ ok: boolean; reason?: string } | unknown> {
  const tool = byName(name);
  if (!tool) return { ok: false, reason: `no such tool '${name}'` };
  if (!canUse(tool, role))
    return { ok: false, reason: `${name} belongs to the ${ROLE_LABEL[tool.role]} desk, not yours` };

  const missing = tool.params.required.filter(
    (k) => args?.[k] === undefined || args?.[k] === null || args?.[k] === "",
  );
  if (missing.length)
    return { ok: false, reason: `missing required argument(s): ${missing.join(", ")}` };

  try {
    return await tool.run(ctx, args);
  } catch (e) {
    // OUT_OF_CREDITS is control flow for the runner, not a tool failure
    if (e instanceof Error && e.message.startsWith("OUT_OF_CREDITS")) throw e;
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export const canUse = (t: Tool, role: Role) =>
  t.role === role || t.role === "any" || !!t.also?.includes(role);

export const toolsFor = (role: Role) => TOOLS.filter((t) => canUse(t, role));

/** OpenAI-style function schemas (DeepSeek is OpenAI-compatible). */
export const openaiSchemas = (role: Role) =>
  toolsFor(role).map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: `${t.what} ${t.when}`, parameters: t.params },
  }));

/**
 * The teaching material. Both models get this - the planner so it only plans
 * work the staff can physically do at a price it knows, the executor so it
 * uses each tool correctly the first time.
 */
export function toolbook(scope: Role | "all" = "all"): string {
  const list = scope === "all" ? TOOLS : toolsFor(scope);
  return list
    .map(
      (t) =>
        `### ${t.name}  (${ROLE_LABEL[t.role]}, ${t.credits} credits)\n` +
        `- does: ${t.what}\n- use when: ${t.when}\n- WATCH OUT: ${t.gotcha}\n- example: ${t.example}`,
    )
    .join("\n\n");
}

export const priceList = () =>
  TOOLS.filter((t) => t.credits > 0).map((t) => ({
    name: t.name,
    role: t.role,
    credits: t.credits,
  }));
