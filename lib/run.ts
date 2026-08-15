import { makePlan, reviewTask, runStaffTask, type Review } from "./agents";
import { all, get, logEvent, pruneEvents, run, uid } from "./db";
import { inspect, summarise } from "./review";
import { invokeTool, ROLE_LABEL, type Role } from "./tools";

/** how many times a desk may be sent back before the task is left blocked */
const MAX_ATTEMPTS = 2;

// ponytail: in-process job runner. One box, jobs die with the server, the UI
// reads progress from the events table so a refresh never loses history.
// Move to a queue (pg-boss/BullMQ) the day you run two servers.
/** projectId -> the controller that cancels its in-flight work */
const running = new Map<string, AbortController>();

/** miss this many ms of heartbeats and the run is considered dead */
const STALE = 60_000;
const BEAT = 10_000;

/**
 * Is this project actually being worked on?
 *
 * The Map is per-process, and this app does not get one process: Next dev
 * hands requests to a pool of workers, so the worker answering the poll is
 * usually not the worker running the job. Asking the Map alone reported "not
 * running" mid-run, which greyed out STOP and offered DEVELOP on a project
 * that was already building. The shared truth is the heartbeat column.
 */
export function isRunning(projectId: string) {
  if (running.has(projectId)) return true;
  const p = get<any>("SELECT status, heartbeat FROM projects WHERE id = ?", projectId);
  if (p?.status !== "running" && p?.status !== "stopping") return false;
  if ((p.heartbeat ?? 0) > Date.now() - STALE) return true;
  // Nobody has beaten in a minute: the process that owned this died. Reclaim it
  // here, when someone actually looks, rather than sweeping on boot - a boot is
  // not evidence of a crash.
  run("UPDATE projects SET status = 'failed' WHERE id = ?", projectId);
  logEvent(
    projectId,
    "producer",
    "error",
    "The run stopped without finishing - the server went away. Press DEVELOP to pick it up.",
  );
  return false;
}

export function startRun(projectId: string, userId: string) {
  if (isRunning(projectId)) return false;
  const ctrl = new AbortController();
  running.set(projectId, ctrl);
  run("UPDATE projects SET status = 'running', heartbeat = ? WHERE id = ?", Date.now(), projectId);

  // Beat while we work, and pick up a stop asked for by another worker process.
  const beat = setInterval(() => {
    run("UPDATE projects SET heartbeat = ? WHERE id = ?", Date.now(), projectId);
    if (get<any>("SELECT status FROM projects WHERE id = ?", projectId)?.status === "stopping")
      ctrl.abort();
  }, BEAT);

  void execute(projectId, userId, ctrl.signal).finally(() => {
    clearInterval(beat);
    running.delete(projectId);
  });
  return true;
}

/**
 * Stop a run. Aborting the signal tears down whatever HTTP call is in flight -
 * without this a Meshy poll holds the project hostage for up to five minutes
 * per task with no way out. If the run belongs to a different worker process we
 * cannot reach its controller, so leave the request in the row and let that
 * process' heartbeat pick it up within ten seconds.
 */
export function stopRun(projectId: string) {
  const ctrl = running.get(projectId);
  if (ctrl) {
    ctrl.abort();
    logEvent(projectId, "producer", "warn", "Production halted by the player.");
    return true;
  }
  if (!isRunning(projectId)) return false;
  run("UPDATE projects SET status = 'stopping' WHERE id = ?", projectId);
  logEvent(projectId, "producer", "warn", "Production halted by the player.");
  return true;
}

/**
 * The exact filenames already sitting in the project folder, pasted into every
 * brief. Without it the programmer guesses - the first real run wrote an asset
 * loader for 'background_sea.png' when the file on disk was 'background_sea.svg',
 * so every sprite 404'd and the game rendered nothing. Names, not adjectives.
 */
function fileManifest(projectId: string) {
  const rows = all<any>(
    "SELECT kind, name, file FROM assets WHERE project_id = ? ORDER BY created_at",
    projectId,
  );
  if (!rows.length) return "";
  const lines = rows.map((a) => `- ${a.file ? a.file.slice(projectId.length + 1) : a.name}  (${a.kind})`);
  return (
    "\n\nFILES ALREADY IN THIS PROJECT. These paths are relative to the game's web root, " +
    "where index.html goes. Use them EXACTLY as written - the extension is part of the name:\n" +
    lines.join("\n")
  );
}

/**
 * What the studio already did, handed to every desk that works after it.
 *
 * Each task is a fresh conversation - system prompt, one brief, no history. Six
 * desks with no memory of each other or of themselves, which is how you get an
 * artist redrawing a sprite a teammate delivered ten minutes ago and a coder
 * inventing a filename nobody produced. The board is already in the database;
 * this just hands it over.
 */
function studioMemory(projectId: string, currentTaskId: string) {
  const rows = all<any>(
    "SELECT role, title, status, result, review FROM tasks WHERE project_id = ? AND id != ? AND status != 'todo' ORDER BY seq",
    projectId,
    currentTaskId,
  );
  if (!rows.length) return "";
  const lines = rows.map((t) => {
    const said = (t.result ?? "").replace(/\s+/g, " ").slice(0, 180);
    const note = t.review ? ` | producer: ${String(t.review).replace(/\s+/g, " ").slice(0, 140)}` : "";
    return `- [${t.role}] ${t.title} -> ${t.status}${said ? `: ${said}` : ""}${note}`;
  });
  return `\n\nWHAT THE STUDIO HAS ALREADY DONE (you were not in the room for any of it - do not redo this work):\n${lines.join("\n")}`;
}

async function execute(projectId: string, userId: string, signal: AbortSignal) {
  const p = get<any>("SELECT * FROM projects WHERE id = ?", projectId);
  if (!p) return;

  try {
    /* ---- 1. the producer plans, once ---- */
    let plan = p.plan_json ? JSON.parse(p.plan_json) : null;
    if (!plan) {
      logEvent(projectId, "producer", "status", "Producer is reading the pitch...");
      const credits = get<any>("SELECT credits FROM users WHERE id = ?", userId)?.credits ?? 0;
      plan = await makePlan(
        {
          pitch: p.pitch,
          genre: p.genre,
          platform: p.platform,
          artStyle: p.art_style,
          budget: credits,
        },
        signal,
      );
      run(
        "UPDATE projects SET plan_json = ?, title = ? WHERE id = ?",
        JSON.stringify(plan),
        plan.title || p.title,
        projectId,
      );
      plan.tasks.forEach((t: any, i: number) =>
        run(
          "INSERT INTO tasks (id, project_id, seq, role, title, brief, status) VALUES (?,?,?,?,?,?, 'todo')",
          uid("tsk"),
          projectId,
          i,
          t.role,
          t.title,
          t.brief,
        ),
      );
      logEvent(projectId, "producer", "plan", `Green-lit "${plan.title}" - ${plan.tasks.length} tasks on the board`, plan);
    }

    const direction = [
      `Game: ${plan.title} - ${plan.logline}`,
      `Pillars: ${(plan.pillars ?? []).join(" / ")}`,
      `ART DIRECTION: ${plan.art_direction}`,
      `AUDIO DIRECTION: ${plan.audio_direction}`,
      `TECH: ${plan.tech}`,
    ].join("\n");

    /* ---- 2. staff work the board, in order ---- */
    const todo = all<any>(
      "SELECT * FROM tasks WHERE project_id = ? AND status != 'done' ORDER BY seq",
      projectId,
    );

    for (const t of todo) {
      if (signal.aborted) break;
      const role = t.role as Role;
      run("UPDATE tasks SET status = 'doing' WHERE id = ?", t.id);
      logEvent(projectId, role, "task_start", `${ROLE_LABEL[role] ?? role}: ${t.title}`, {
        taskId: t.id,
      });

      const before = get<any>("SELECT credits FROM users WHERE id = ?", userId)?.credits ?? 0;
      const ctx = { projectId, userId, taskId: t.id, role, signal };

      try {
        // The desk works, the producer signs off, and a rejected task goes back
        // ONCE with the feedback attached. Once, not until-it-passes: a desk that
        // cannot satisfy the note on its second go is usually blocked on
        // something it cannot fix, and an open-ended loop spends real money
        // discovering that.
        let out!: Awaited<ReturnType<typeof runStaffTask>>;
        let review: Review | null = null;
        let feedback = "";
        /** did the last inspection find something a retry could actually fix? */
        let fixable = false;

        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          out = await runStaffTask({
            role,
            signal,
            project: plan.title,
            direction,
            task: `${t.title}\n\n${t.brief}${studioMemory(projectId, t.id)}${fileManifest(projectId)}${feedback}`,
            onEvent: (e) => {
              if (e.type === "say") logEvent(projectId, role, "say", e.text.slice(0, 400));
              else if (e.type === "tool")
                logEvent(projectId, role, "tool", `${e.name}(${e.args?.name ?? e.args?.path ?? ""})`, e.args);
              else if (e.type === "result" && (e.result as any)?.ok === false)
                logEvent(projectId, role, "warn", `${e.name} failed: ${(e.result as any).reason}`.slice(0, 300));
            },
            callTool: (name, args) => invokeTool(ctx, name, args, role),
          });
          run("UPDATE tasks SET attempts = ? WHERE id = ?", attempt, t.id);

          // being out of money is not a quality problem; stop before spending
          // more on a review nobody can act on
          if (signal.aborted || out.summary.startsWith("Ran out of credits")) break;

          const findings = inspect(projectId, t.id);
          fixable = findings.some((f) => f.severity === "fail");
          const delivered = all<any>(
            "SELECT kind, name FROM assets WHERE project_id = ? AND task_id = ? ORDER BY created_at",
            projectId,
            t.id,
          ).map((a) => `${a.name} (${a.kind})`);

          logEvent(projectId, "producer", "status", `Producer is reviewing ${ROLE_LABEL[role] ?? role}'s work...`);
          review = await reviewTask({
            task: `${t.title}\n\n${t.brief}`,
            summary: out.summary,
            delivered,
            findings: summarise(findings),
            signal,
          });
          run("UPDATE tasks SET review = ? WHERE id = ?", review.note, t.id);
          logEvent(
            projectId,
            "producer",
            review.verdict === "accept" ? "review_ok" : "review_reject",
            `${review.verdict === "accept" ? "Signed off" : "Sent back"}: ${review.note}`.slice(0, 400),
            { taskId: t.id, verdict: review.verdict },
          );

          // Only send work back when something is mechanically broken. A clean
          // inspection means the producer is objecting to work the desk cannot
          // redo any better - in practice "the image key is missing", which no
          // number of attempts will change. Measured: it rejected six art tasks
          // for exactly that, then accepted the identical output on attempt two,
          // costing a full extra run of every art desk. The note is kept as
          // advice; the retry is not spent.
          if (review.verdict === "accept" || attempt === MAX_ATTEMPTS || !fixable) break;
          // hand the note back to the desk as part of its brief, not as chat
          feedback =
            `\n\nTHE PRODUCER REVIEWED YOUR PREVIOUS ATTEMPT AND SENT IT BACK. Fix exactly this, then finish:\n${review.note}\n\nWhat the automated checks found:\n${summarise(findings)}`;
        }

        const spent = before - (get<any>("SELECT credits FROM users WHERE id = ?", userId)?.credits ?? 0);
        // The producer's verdict closes a task rather than the desk's own word -
        // but only a rejection backed by a hard finding actually blocks it. An
        // unbacked rejection is advice, and blocking on it would mark a task
        // failed for a missing key the desk was never able to supply.
        const rejected = review?.verdict === "reject" && fixable;
        run(
          "UPDATE tasks SET status = ?, result = ?, credits_spent = ? WHERE id = ?",
          out.blocked || rejected ? "blocked" : "done",
          rejected ? `${out.summary} - REJECTED: ${review!.note}` : out.summary,
          spent,
          t.id,
        );
        logEvent(projectId, role, out.blocked || rejected ? "warn" : "task_done", out.summary, { taskId: t.id });
        if (out.summary.startsWith("Ran out of credits")) throw new Error("OUT_OF_CREDITS");
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        run("UPDATE tasks SET status = 'blocked', result = ? WHERE id = ?", msg, t.id);
        logEvent(projectId, role, "error", msg.slice(0, 300), { taskId: t.id });
        if (msg.includes("OUT_OF_CREDITS") || msg.includes("cancelled")) break;
      }
      // keep the event log bounded; every tool call writes a row
      pruneEvents(projectId);
    }

    if (signal.aborted) {
      run("UPDATE projects SET status = 'draft' WHERE id = ?", projectId);
      logEvent(projectId, "producer", "warn", "Stopped. Press DEVELOP to pick up where we left off.");
      return;
    }

    const blocked = all<any>(
      "SELECT id FROM tasks WHERE project_id = ? AND status != 'done'",
      projectId,
    ).length;
    const hype = Math.max(
      0,
      Math.min(100, all<any>("SELECT id FROM assets WHERE project_id = ?", projectId).length * 7 - blocked * 5),
    );
    run("UPDATE projects SET status = 'shipped', hype = ? WHERE id = ?", hype, projectId);
    logEvent(
      projectId,
      "producer",
      "shipped",
      blocked ? `Shipped with ${blocked} task(s) unfinished. Hype ${hype}.` : `SHIPPED! Hype ${hype}.`,
      { hype },
    );
  } catch (e) {
    // A stop during planning aborts the planner fetch, which lands here. That
    // is not a failure - leave the project resumable, same as a stop mid-board.
    if (signal.aborted) {
      run("UPDATE projects SET status = 'draft' WHERE id = ?", projectId);
      logEvent(projectId, "producer", "warn", "Stopped. Press DEVELOP to pick up where we left off.");
      return;
    }
    run("UPDATE projects SET status = 'failed' WHERE id = ?", projectId);
    logEvent(projectId, "producer", "error", e instanceof Error ? e.message : String(e));
  }
}
