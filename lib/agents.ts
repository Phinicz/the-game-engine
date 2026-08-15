import { jfetch } from "./providers";
import { openaiSchemas, toolbook, type Role } from "./tools";

/**
 * Two models, two jobs, and neither one is allowed to do the other's.
 *
 *   PRODUCER  = Claude Opus 5   -> plans. One call per project. Never executes.
 *   STAFF     = DeepSeek flash  -> executes. Every tool call in the building.
 *
 * Both are taught the SAME toolbook (lib/tools.ts) so the expensive planner
 * only ever plans work the cheap executor can actually carry out.
 */

const env = (k: string, d = "") => process.env[k]?.trim() || d;

/* ------------------------------------------------------------ producer */

export type Plan = {
  title: string;
  logline: string;
  pillars: string[];
  art_direction: string;
  audio_direction: string;
  tech: string;
  tasks: { title: string; role: Role; brief: string }[];
};

const PLAN_SCHEMA = {
    type: "object",
    properties: {
      title: { type: "string", description: "final game title" },
      logline: { type: "string", description: "one sentence pitch" },
      pillars: { type: "array", items: { type: "string" }, description: "3 design pillars" },
      art_direction: {
        type: "string",
        description:
          "the exact style sentence every image prompt must repeat: medium, palette, camera, line weight, background",
      },
      audio_direction: { type: "string", description: "instrumentation, mood, reference era" },
      tech: { type: "string", description: "engine/framework the code tasks should target" },
      tasks: {
        type: "array",
        description: "6-14 tasks in build order",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            role: { type: "string", enum: ["design", "art", "model3d", "audio", "code"] },
            brief: {
              type: "string",
              description:
                "everything the executing model needs: exact deliverables, counts, and the art/audio direction restated",
            },
          },
          required: ["title", "role", "brief"],
        },
      },
    },
  required: ["title", "logline", "pillars", "art_direction", "audio_direction", "tech", "tasks"],
};

const PLAN_DESC = "Submit the production plan for the studio to build.";

/**
 * Reasoning models bill their THINKING against max_tokens, and how much they
 * think is not something you get to know in advance - the same planning request
 * measured 1,433 reasoning tokens one minute and 3,385 the next. Add a 14-task
 * plan's worth of JSON on top and 8,000 was marginal, so projects failed
 * intermittently with `finish=length` and an empty message: no plan, no tasks,
 * an office that just sat there. This is a ceiling, not a spend - unused
 * headroom costs nothing.
 */
const PLAN_MAX_TOKENS = 32_000;

const PRODUCER_SYSTEM = (budget: number) => `You are the Producer of an AI game studio. You PLAN ONLY. You never generate art, audio, meshes or code yourself - you have staff for that. Each of them sees ONLY the one brief you write for them: not this plan, not the pitch, not each other's work. Your plan is the entire context they will ever get.

Your staff and their exact capabilities:

${toolbook("all")}

RULES OF THE HOUSE
1. Every task goes to exactly one role: design, art, model3d, audio, code.
2. The brief you write IS the executor's entire context. It cannot see this plan, the pitch, or the other tasks. Restate the art direction verbatim inside every art and model3d brief, and the audio direction inside every audio brief.
3. Give counts and names, not adjectives. "3 enemy sprites: bell_wretch, gear_hound, tick_swarm" beats "some enemies".
4. Order tasks so nothing depends on work that has not happened yet. Design doc first, art before image_to_3d, code last.
5. The studio has ~${budget} credits. Price the plan: images 4, meshes 25, music 12, sfx 3, voice 5, files 1. Leave ~15% headroom. If the pitch is too big for the budget, cut scope and say so in the logline - do not plan work that will die halfway.
6. 3D tasks are for 3D games only. A 2D game gets zero model3d tasks.
7. Always include one design task that writes docs/gdd.md first, and one code task that writes a runnable prototype last.
8. THE PROTOTYPE MUST RUN IN A BROWSER, from a plain folder, with no build step and no npm install: index.html at the root, plain JS, canvas. It is opened on a phone as often as a desktop, so the code brief must ask for touch AND mouse/keyboard input and a canvas that scales to the viewport. Do not plan a task that targets an engine the studio cannot compile.

Call submit_plan exactly once.`;

/**
 * Which model plans. Anthropic and OpenAI-compatible endpoints disagree on
 * everything - auth header, tool envelope, where the result lands - so there
 * are two paths and a config switch, not one path with holes in it.
 *
 * Defaults to the same endpoint as the executor, so setting DEEPSEEK_API_KEY
 * alone gives you a working planner. Set PLANNER_MODEL to a claude-* id with
 * ANTHROPIC_API_KEY present to put Opus back in the chair.
 */
export function plannerConfig() {
  const model = env("PLANNER_MODEL") || env("EXEC_MODEL", "deepseek-chat");
  const anthropicKey = env("ANTHROPIC_API_KEY");
  if (model.startsWith("claude") && anthropicKey)
    return { kind: "anthropic" as const, model, key: anthropicKey, baseUrl: "https://api.anthropic.com" };
  return {
    kind: "openai" as const,
    model,
    key: env("PLANNER_API_KEY") || env("DEEPSEEK_API_KEY"),
    baseUrl: env("PLANNER_BASE_URL") || env("EXEC_BASE_URL", "https://api.deepseek.com/v1"),
  };
}

export async function makePlan(
  input: {
    pitch: string;
    genre: string;
    platform: string;
    artStyle: string;
    budget: number;
  },
  signal?: AbortSignal,
): Promise<Plan> {
  const cfg = plannerConfig();
  // Only state what the player actually chose to say. An empty genre or style
  // is not a gap to fill with a default - it is the player leaving the call to
  // you, and saying so out loud beats sending "GENRE: " and hoping.
  const said = (label: string, v: string) => (v && v.trim() ? `${label}: ${v.trim()}\n` : "");
  const user =
    `PITCH: ${input.pitch}\n` +
    said("THE PLAYER ALSO SAID", input.artStyle) +
    said("GENRE", input.genre) +
    `PLATFORM: ${input.platform || "Web + mobile (one browser build)"}\n` +
    `CREDIT BUDGET: ${input.budget}\n` +
    (input.genre?.trim() && input.artStyle?.trim()
      ? ""
      : "\nThe player did not pin down the genre or the art direction. That is your call: pick whatever actually suits this pitch and commit to it in art_direction, specifically enough that every image prompt can repeat it word for word.");
  if (!cfg.key) return fallbackPlan(input);

  const plan =
    cfg.kind === "anthropic"
      ? await planAnthropic(cfg, input.budget, user, signal)
      : await planOpenAI(cfg, input.budget, user, signal);

  if (!plan?.tasks?.length) throw new Error("planner returned no tasks");
  return plan as Plan;
}

/** the planner call can take a minute or two; STOP must cut it, not wait it out */
const planSignal = (signal?: AbortSignal) =>
  signal ? AbortSignal.any([AbortSignal.timeout(240_000), signal]) : AbortSignal.timeout(240_000);

async function planAnthropic(cfg: any, budget: number, user: string, signal?: AbortSignal) {
  const res = await fetch(`${cfg.baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": cfg.key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: PLAN_MAX_TOKENS,
      system: PRODUCER_SYSTEM(budget),
      tools: [{ name: "submit_plan", description: PLAN_DESC, input_schema: PLAN_SCHEMA }],
      tool_choice: { type: "tool", name: "submit_plan" },
      messages: [{ role: "user", content: user }],
    }),
    signal: planSignal(signal),
  });
  if (!res.ok) throw new Error(`planner ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json: any = await res.json();
  return json.content?.find((c: any) => c.type === "tool_use")?.input;
}

/** pull a JSON object out of prose, fenced or not */
function digJson(text: string) {
  const s = String(text ?? "");
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s)?.[1];
  for (const cand of [fenced, s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)]) {
    if (!cand) continue;
    try {
      return JSON.parse(cand);
    } catch {
      /* try the next shape */
    }
  }
  return null;
}

/**
 * Three ways to get a plan out of an OpenAI-compatible model, in order of
 * preference. Reasoning models are erratic about tool calls on a long system
 * prompt, so the fallbacks are not theoretical - the tool call genuinely does
 * go missing sometimes.
 */
async function planOpenAI(cfg: any, budget: number, user: string, signal?: AbortSignal) {
  // jfetch so a single 429/503 does not fail the whole project before it starts
  const post = (body: any) =>
    jfetch(
      `${cfg.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ model: cfg.model, max_tokens: PLAN_MAX_TOKENS, ...body }),
      },
      240_000,
      { signal },
    );

  const messages = [
    { role: "system", content: PRODUCER_SYSTEM(budget) },
    { role: "user", content: user },
  ];

  // 1. tool call. NOT a forced tool_choice - deepseek's thinking models reject
  //    it outright with "Thinking mode does not support this tool_choice".
  let res = await post({
    messages,
    tools: [{ type: "function", function: { name: "submit_plan", description: PLAN_DESC, parameters: PLAN_SCHEMA } }],
    tool_choice: "auto",
  });
  if (!res.ok) throw new Error(`planner ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let json: any = await res.json();
  let msg = json?.choices?.[0]?.message;
  const args = msg?.tool_calls?.[0]?.function?.arguments;
  if (args) {
    const parsed = digJson(args) ?? (() => { try { return JSON.parse(args); } catch { return null; } })();
    if (parsed?.tasks?.length) return parsed;
  }

  // 2. it answered in prose - mine the JSON out of it
  const mined = digJson(msg?.content);
  if (mined?.tasks?.length) return mined;

  // 3. ask again in JSON mode, no tools. Slower but very reliable.
  res = await post({
    messages: [
      { role: "system", content: PRODUCER_SYSTEM(budget) + "\n\nReply with ONLY a JSON object matching: " + JSON.stringify(PLAN_SCHEMA) },
      { role: "user", content: user },
    ],
    response_format: { type: "json_object" },
  });
  if (!res.ok) throw new Error(`planner retry ${res.status}: ${(await res.text()).slice(0, 300)}`);
  json = await res.json();
  msg = json?.choices?.[0]?.message;
  const last = digJson(msg?.content);
  if (last?.tasks?.length) return last;

  // give the operator something they can actually act on
  throw new Error(
    `planner produced no usable plan (finish=${json?.choices?.[0]?.finish_reason}, ` +
      `content=${String(msg?.content ?? "").slice(0, 160).replace(/\s+/g, " ")})`,
  );
}

/**
 * Tell the producer something and have it change the board.
 *
 * The studio was a vending machine: pitch once, watch, take what came out.
 * There was no way to say "make the jump feel heavier" or "add a boss" without
 * starting a new project. This takes a sentence from the player, shows the
 * producer the plan and what the desks have already delivered, and gets back
 * new tasks to append - the same shape of task the original plan produced, so
 * the rest of the machinery does not change at all.
 */
export async function amendPlan(input: {
  plan: Plan;
  tasks: { role: string; title: string; status: string }[];
  files: string;
  message: string;
  budget: number;
  signal?: AbortSignal;
}): Promise<{ tasks: Plan["tasks"]; reply: string }> {
  const cfg = plannerConfig();
  if (!cfg.key) return { tasks: [], reply: "No planner key is configured, so I cannot re-plan." };

  const system = `You are the Producer of an AI game studio. The game is already in production and the player has just told you something.

Your staff and what they can do:

${toolbook("all")}

You are NOT re-planning the whole game. You are deciding what NEW work, if any, the player's message calls for, and writing those tasks the same way you wrote the originals: one role each, exact deliverables and counts, the art/audio direction restated inside the brief, because the desk executing it sees nothing but its own brief.

RULES
1. Only add what the message actually asks for. If it asks for nothing buildable, return an empty task list and say so in reply.
2. Never re-do work that already exists unless the player is asking for it to be changed - the delivered files are listed below.
3. Prices: images 4, meshes 25, music 12, sfx 3, voice 5, files 1. The studio has ~${input.budget} credits; stay well inside it.
4. Anything that changes how the game plays or looks on screen needs a code task, because the code is what draws it.
5. reply is one or two sentences, spoken to the player, plain and concrete.

Reply with ONLY JSON: {"reply":"...","tasks":[{"title":"...","role":"design|art|model3d|audio|code","brief":"..."}]}`;

  const user = `THE GAME: ${input.plan.title} - ${input.plan.logline}
ART DIRECTION: ${input.plan.art_direction}
AUDIO DIRECTION: ${input.plan.audio_direction}

THE BOARD SO FAR:
${input.tasks.map((t) => `- [${t.role}] ${t.title} (${t.status})`).join("\n") || "- nothing yet"}

FILES THAT EXIST:
${input.files || "- nothing yet"}

THE PLAYER SAYS:
${input.message}`;

  try {
    const res = await jfetch(
      `${cfg.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: PLAN_MAX_TOKENS,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      },
      240_000,
      { signal: input.signal },
    );
    const j: any = await res.json();
    const parsed = digJson(j?.choices?.[0]?.message?.content ?? "");
    const tasks = Array.isArray(parsed?.tasks) ? parsed.tasks.filter((t: any) => t?.title && t?.role && t?.brief) : [];
    return { tasks, reply: String(parsed?.reply ?? "").slice(0, 400) || "Noted." };
  } catch (e) {
    return { tasks: [], reply: `I could not reach the planner: ${e instanceof Error ? e.message : e}` };
  }
}

/* ------------------------------------------------------- producer review */

export type Review = { verdict: "accept" | "reject"; note: string };

/**
 * The producer signs off on a desk's work, or sends it back.
 *
 * Deliberately NOT a second opinion on taste - it has no vision model and no
 * ears, so judging "is this sprite on-model" would be theatre. It judges what
 * can actually be judged: did the brief's deliverables arrive, and do the
 * mechanical findings (missing files, unparseable JS, silent audio, broken
 * references) mean this cannot be handed to the next desk?
 *
 * A missing API key is never grounds for rejection - the desk cannot fix that
 * by trying again, and a retry loop over an absent key just burns the budget.
 */
export async function reviewTask(input: {
  task: string;
  summary: string;
  delivered: string[];
  findings: string;
  signal?: AbortSignal;
}): Promise<Review> {
  const cfg = plannerConfig();
  // no planner key: trust the mechanical layer alone rather than inventing a
  // verdict. A hard finding is still a rejection.
  if (!cfg.key)
    return input.findings.includes("[fail]")
      ? { verdict: "reject", note: "Automated checks failed:\n" + input.findings }
      : { verdict: "accept", note: "No planner key - accepted on mechanical checks alone." };

  const system = `You are the Producer of a game studio, reviewing one desk's finished task.

Accept or reject. Be strict about deliverables and correctness, and generous about taste - you cannot see images or hear audio, so never reject for artistic reasons.

REJECT when:
- a deliverable the task asked for is missing
- a mechanical check reports [fail]: a file that does not exist, JavaScript that does not parse, silent audio, or code referencing a filename that is not in the project
- the desk described work instead of doing it

ACCEPT when the deliverables exist and nothing is mechanically broken. In particular ACCEPT despite:
- a missing API key (the desk cannot fix that; note it and move on)
- [warn] placeholder art, which is expected when no image key is configured
- code that references a file by the name it REALLY HAS on disk instead of the name this task predicted. The filesystem wins over the brief: if the checks did not flag a reference as broken, it loads, and asking for it to be renamed is asking the desk to break a working game.

The mechanical checks are the only authority on whether a file reference is broken. Never reject over a filename or an extension the checks did not flag.

Your note is read by the desk that will redo the work. Be specific and imperative: name the file and the fix. Two sentences maximum.

Reply with ONLY JSON: {"verdict":"accept"|"reject","note":"..."}`;

  const user = `TASK GIVEN TO THE DESK:\n${input.task}\n\nWHAT THE DESK SAYS IT DID:\n${input.summary}\n\nASSETS ACTUALLY RECORDED (${input.delivered.length}):\n${input.delivered.map((d) => "- " + d).join("\n") || "- none"}\n\nMECHANICAL CHECKS:\n${input.findings}`;

  try {
    const body: any = {
      model: cfg.model,
      max_tokens: 1200,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };
    let raw = "";
    if (cfg.kind === "anthropic") {
      const res = await fetch(`${cfg.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: cfg.model, max_tokens: 1200, system, messages: [{ role: "user", content: user }] }),
        signal: planSignal(input.signal),
      });
      if (!res.ok) throw new Error(`review ${res.status}`);
      raw = (await res.json())?.content?.find((c: any) => c.type === "text")?.text ?? "";
    } else {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ ...body, response_format: { type: "json_object" } }),
        signal: planSignal(input.signal),
      });
      if (!res.ok) throw new Error(`review ${res.status}`);
      raw = (await res.json())?.choices?.[0]?.message?.content ?? "";
    }
    const j = digJson(raw);
    if (j?.verdict === "accept" || j?.verdict === "reject")
      return { verdict: j.verdict, note: String(j.note ?? "").slice(0, 400) };
    throw new Error("no usable verdict");
  } catch (e) {
    // The reviewer failing must not fail the task. Fall back to the mechanical
    // layer, which is the part that actually catches broken output anyway.
    const hard = input.findings.includes("[fail]");
    return {
      verdict: hard ? "reject" : "accept",
      note: hard
        ? "Automated checks failed:\n" + input.findings
        : `Reviewer unavailable (${e instanceof Error ? e.message : e}); accepted on mechanical checks.`,
    };
  }
}

/** No planner key -> the studio still opens, on a canned but sane plan. */
function fallbackPlan(i: { pitch: string; genre: string; platform: string; artStyle: string }): Plan {
  const art = `${i.artStyle || "clean readable 2D game art"}, consistent palette, centered subject on a plain flat background${i.genre ? `, ${i.genre} game asset` : ""}`;
  return {
    title: i.pitch.split(/[.,\n]/)[0].slice(0, 40) || "Untitled Project",
    logline: i.pitch.slice(0, 160),
    pillars: ["readable at a glance", "one strong hook", "shippable slice"],
    art_direction: art,
    audio_direction: `music and sfx fitting ${i.genre || "this game"}, loopable, dry, no voice-over unless asked`,
    // always the browser: it is the only target this studio can actually run,
    // and it is the one Capacitor can wrap for a phone
    tech: "HTML5 canvas, vanilla JS, no build step, touch and mouse input",
    tasks: [
      { title: "Write the design doc", role: "design", brief: `Write docs/gdd.md for this game: ${i.pitch}. Cover core loop, controls, 3 mechanics, win/lose, asset list.${i.genre ? ` Genre ${i.genre}.` : ""} It runs in a browser on desktop and phone.` },
      { title: "Key art + hero sprite", role: "art", brief: `Produce 2 images: 'key_art' and 'hero_idle'. Art direction to repeat in every prompt: ${art}. Subject: the protagonist of "${i.pitch}".` },
      { title: "Enemy and prop art", role: "art", brief: `Produce 3 images: 'enemy_a', 'enemy_b', 'prop_pickup'. Art direction to repeat in every prompt: ${art}.` },
      { title: "Main theme + core sfx", role: "audio", brief: `One loopable main theme (40s) named 'theme_main' fitting ${i.genre || 'this game'}, then 3 sfx: 'sfx_jump', 'sfx_hit', 'sfx_pickup'. Describe the sound itself, keep sfx under 1.5s.` },
      { title: "Playable prototype", role: "code", brief: `Read docs/gdd.md, then write a runnable browser prototype: index.html at the project root plus game.js, as COMPLETE files, plain JS and canvas, no build step. Load the generated art and audio by their exact filenames as listed in your task. It must work with touch as well as mouse/keyboard, and the canvas must scale to fit the viewport. Finish with a README.md explaining how to run it.` },
    ],
  };
}

/* --------------------------------------------------------------- staff */

const STAFF_SYSTEM = (role: Role, project: string, direction: string) =>
  `You are the ${role} desk at an AI game studio, working on "${project}".

You are the one who actually makes things. Talking is not delivering: a task is done when the ASSETS EXIST, not when you have described them.

YOUR TOOLS - read the WATCH OUT lines, they are the difference between an asset that fits the game and 4 credits in the bin:

${toolbook(role)}

PROJECT DIRECTION (repeat the relevant parts inside every generation prompt - the image and audio models have no memory and no access to this):
${direction}

HOW TO WORK
1. Call list_files first. It is free, and it is the ground truth: the real project folder, every filename and its size. Never remake something a teammate already delivered, and never invent a filename you have not seen there.
2. Then generate. Batch what you can - multiple tool calls in one turn are fine.
3. Every prompt must be standalone and must carry the direction above. A prompt that says "the hero" produces a stranger.
4. If a tool returns ok:false, read the reason. A missing API key will not fix itself: note it, deliver what you still can, and say so in your summary. Do not retry a missing key more than once.
5. To change a file that already exists, use edit_file - do not rewrite it. Rewriting a long file to change one line is how you run out of output budget and truncate it.
6. Call finish_task when the deliverables listed in your task exist, or if you are truly blocked. Never end your turn without either a tool call or finish_task.`;

/** how much of one tool result the executor is allowed to see */
const TOOL_RESULT_LIMIT = 24_000;

export type StepEvent =
  | { type: "say"; text: string }
  | { type: "tool"; name: string; args: any }
  | { type: "result"; name: string; result: any }
  | { type: "done"; summary: string; blocked?: boolean };

/**
 * Runs one task to completion on the cheap model. Emits events as it goes so
 * the office can animate. Returns the closing summary.
 */
export async function runStaffTask(opts: {
  role: Role;
  project: string;
  direction: string;
  task: string;
  maxSteps?: number;
  /** stop mid-conversation when the run is cancelled */
  signal?: AbortSignal;
  onEvent: (e: StepEvent) => void;
  callTool: (name: string, args: any) => Promise<unknown>;
}): Promise<{ summary: string; blocked: boolean }> {
  const key = env("DEEPSEEK_API_KEY");
  if (!key) return dumbFallback(opts);

  const tools = openaiSchemas(opts.role);
  const messages: any[] = [
    { role: "system", content: STAFF_SYSTEM(opts.role, opts.project, opts.direction) },
    { role: "user", content: `YOUR TASK:\n${opts.task}` },
  ];

  for (let step = 0; step < (opts.maxSteps ?? 12); step++) {
    if (opts.signal?.aborted) return { summary: "Stopped by the player", blocked: true };
    // Through jfetch, not bare fetch: this call had no retry at all, so one slow
    // completion or a single 429 killed the whole task. Measured - a code task
    // died on "The operation was aborted due to timeout" with the game unwritten
    // and nothing to show for the credits already spent on it.
    const res = await jfetch(
      `${env("EXEC_BASE_URL", "https://api.deepseek.com/v1")}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: env("EXEC_MODEL", "deepseek-chat"),
          messages,
          tools,
          tool_choice: "auto",
          temperature: 0.6,
          // A design doc or a source file goes in a tool argument, so this cap is
          // the max SIZE OF A GENERATED FILE, not just chat length. 4000 truncated
          // the designer mid-document on the very first real run - and on a
          // reasoning model the thinking is billed against it too, so the file
          // gets whatever is left. Headroom is free until it is used.
          max_tokens: 24000,
        }),
      },
      // reasoning models on a long toolbook are genuinely slow; 180s was cutting
      // off completions that would have finished
      240_000,
      { signal: opts.signal },
    );
    const body: any = await res.json();
    const msg = body?.choices?.[0]?.message;
    const finish = body?.choices?.[0]?.finish_reason;
    if (!msg) throw new Error("executor returned no message");
    messages.push(msg);

    if (msg.content?.trim()) opts.onEvent({ type: "say", text: msg.content.trim() });

    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      // model went quiet without finishing - nudge once, then give up on it
      if (step >= (opts.maxSteps ?? 12) - 2) return { summary: msg.content ?? "stopped early", blocked: true };
      messages.push({
        role: "user",
        content: "Keep going: call a tool, or call finish_task if the deliverables exist.",
      });
      continue;
    }

    for (const c of calls) {
      let args: any = null;
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {
        /* handled below - do NOT fall through as {} or the tool crashes on a
           missing required field and the model never learns why */
      }
      opts.onEvent({ type: "tool", name: c.function.name, args: args ?? {} });
      let result: any;
      if (args === null) {
        // almost always the output limit cutting a long file mid-string
        result = {
          ok: false,
          reason:
            finish === "length"
              ? "your tool arguments were cut off by the output limit. Write a SHORTER file, or split it across two write_file calls."
              : "your tool arguments were not valid JSON. Send them again, complete.",
        };
      } else {
        try {
          result = await opts.callTool(c.function.name, args);
        } catch (e) {
          result = { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
      }
      opts.onEvent({ type: "result", name: c.function.name, result });

      if (c.function.name === "finish_task") {
        const out = { summary: args.summary ?? "done", blocked: !!args.blocked };
        opts.onEvent({ type: "done", ...out });
        return out;
      }
      if (result?.reason?.startsWith?.("OUT_OF_CREDITS"))
        return { summary: "Ran out of credits mid-task", blocked: true };

      // 4000 chars silently cut read_asset half way through a design doc. The
      // model could tell something was wrong, said "the asset reads appear
      // truncated", and re-read the same file fifteen times until it hit the
      // step limit with the game unwritten. Give it room, and when it really is
      // cut, SAY so - a labelled truncation is information, a silent one is a
      // trap.
      const payload = JSON.stringify(result);
      messages.push({
        role: "tool",
        tool_call_id: c.id,
        content:
          payload.length > TOOL_RESULT_LIMIT
            ? payload.slice(0, TOOL_RESULT_LIMIT) +
              `... [truncated ${payload.length - TOOL_RESULT_LIMIT} of ${payload.length} characters - this is the whole beginning of the file, re-reading it will return exactly the same thing]`
            : payload,
      });
    }
  }
  return { summary: "Hit the step limit", blocked: true };
}

/**
 * No executor key? Do the obvious thing for the role, once, straight from the
 * brief. Keeps the studio demoable with zero LLM keys.
 * ponytail: deliberately stupid. It exists so the UI is never a dead screen.
 */
async function dumbFallback(opts: {
  role: Role;
  task: string;
  direction: string;
  onEvent: (e: StepEvent) => void;
  callTool: (name: string, args: any) => Promise<unknown>;
}) {
  const plan: [string, any][] =
    opts.role === "art"
      ? [["generate_image", { name: "concept", prompt: `${opts.task}. ${opts.direction}` }]]
      : opts.role === "audio"
        ? [["generate_sfx", { name: "sfx_placeholder", prompt: opts.task, seconds: 2 }]]
        : opts.role === "model3d"
          ? [["generate_3d_model", { name: "prop", prompt: opts.task }]]
          : [["write_file", { path: opts.role === "design" ? "docs/gdd.md" : "src/NOTES.md", contents: `# ${opts.role} task\n\n${opts.task}\n\n(No DEEPSEEK_API_KEY set - this is the brief, not the work.)\n` }]];
  for (const [name, args] of plan) {
    opts.onEvent({ type: "tool", name, args });
    opts.onEvent({ type: "result", name, result: await opts.callTool(name, args) });
  }
  const summary = "Ran without an executor model (no DEEPSEEK_API_KEY) - brief only.";
  opts.onEvent({ type: "done", summary, blocked: true });
  return { summary, blocked: true };
}
