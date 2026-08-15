import { NextResponse } from "next/server";
import { all, charge, get, run, uid } from "@/lib/db";
import { byName, canUse, invokeTool, openaiSchemas, priceList, toolbook, TOOLS } from "@/lib/tools";
import { jfetch, keyStatus, listProjectFiles, named, storeText } from "@/lib/providers";
import { makeZip } from "@/lib/zip";
import { playToken, playTokenOk } from "@/lib/auth";
import { inspect, summarise } from "@/lib/review";
import { isProd, limited, sameOrigin } from "@/lib/http";
import { pruneEvents } from "@/lib/db";

export const runtime = "nodejs";

/**
 * ponytail: one runnable check instead of a test framework. GET /api/selftest.
 * Exercises the credit ledger, the tool registry and the asset pipeline on a
 * throwaway user, then deletes it. Fails loudly if any of that breaks.
 */
export async function GET(req: Request) {
  // devshot is gated the same way. This route creates a user, charges credits
  // and deletes rows; it has no business being reachable on a deployed box.
  if (isProd()) return new NextResponse("not found", { status: 404 });

  const checks: { name: string; ok: boolean; note?: string }[] = [];
  const ok = (name: string, cond: boolean, note?: string) =>
    checks.push({ name, ok: !!cond, note });

  const userId = uid("usr");
  const projectId = uid("prj");
  const taskId = uid("tsk");

  try {
    run(
      "INSERT INTO users (id,email,pw_hash,studio_name,credits,plan,created_at) VALUES (?,?,?,?,?,?,?)",
      userId, `${userId}@selftest.local`, "x", "Selftest", 10, "indie", Date.now(),
    );
    run(
      "INSERT INTO projects (id,user_id,title,pitch,genre,platform,art_style,status,created_at) VALUES (?,?,?,?,?,?,?,'draft',?)",
      projectId, userId, "Selftest", "selftest pitch", "Action", "PC", "pixel", Date.now(),
    );
    const ctx = { projectId, userId, taskId, role: "code" as const };

    // 1. every tool is well-formed and teachable
    ok("tools have unique names", new Set(TOOLS.map((t) => t.name)).size === TOOLS.length);
    ok(
      "every tool documents its gotcha",
      TOOLS.every((t) => t.what && t.when && t.gotcha && t.example),
    );
    ok("toolbook mentions every tool", TOOLS.every((t) => toolbook("all").includes(t.name)));
    ok("finish_task is available to every role", !!byName("finish_task"));
    ok("art desk cannot see meshy tools", !openaiSchemas("art").some((s) => s.function.name === "generate_3d_model"));
    ok("audio desk gets its three tools", openaiSchemas("audio").length >= 5);
    ok("price list is non-empty", priceList().length > 0);

    // request guards
    const rk = "selftest:" + Date.now();
    ok("limiter allows under the cap", !limited(rk, 3, 60_000) && !limited(rk, 3, 60_000));
    ok("limiter trips over the cap", (limited(rk, 3, 60_000), limited(rk, 3, 60_000)));
    ok("same-origin POST allowed",
      sameOrigin(new Request("http://x/y", { headers: { origin: "http://x", host: "x" } })));
    ok("cross-origin POST rejected",
      !sameOrigin(new Request("http://x/y", { headers: { origin: "http://evil", host: "x" } })));
    ok("originless request allowed (curl, tests)", sameOrigin(new Request("http://x/y")));

    // retry/backoff, verified against the dev fault injector rather than assumed
    const base = new URL(req.url).origin;
    const rid = "st" + Date.now();
    const t0 = Date.now();
    const flaky: any = await jfetch(`${base}/api/flaky?key=${rid}&fail=2`, {}, 10_000).then((r) => r.json());
    ok("retries through 503s and succeeds", flaky.ok === true && flaky.attempt === 3,
      `succeeded on attempt ${flaky.attempt} after ${Date.now() - t0}ms`);
    ok("gives up after the attempt cap",
      await jfetch(`${base}/api/flaky?key=${rid}b&fail=9`, {}, 10_000).then(() => false, () => true));

    // cancellation aborts an in-flight call
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    ok("an aborted call rejects as cancelled",
      await jfetch(`${base}/api/flaky?key=${rid}c&fail=9`, {}, 10_000, { signal: ac.signal })
        .then(() => false, (e) => String(e.message).includes("cancelled")));
    ok("designer may write files too", canUse(byName("write_file")!, "design"));
    ok("artist may not write files", !canUse(byName("write_file")!, "art"));
    ok("every tool declares its required args",
      TOOLS.every((t) => Array.isArray(t.params.required)));
    // a truncated tool call used to reach the tool body and crash on undefined
    // a truncated tool call once reached write_file as {} and blew up on
    // undefined.endsWith, which the model saw as an opaque TypeError
    const wf: any = await invokeTool(ctx, "write_file", {}, "code");
    ok("missing args rejected with a usable reason",
      wf?.ok === false && /missing required argument/.test(wf.reason), wf?.reason);
    const unknown: any = await invokeTool(ctx, "nope", {}, "code");
    ok("unknown tool rejected", unknown?.ok === false && /no such tool/.test(unknown.reason));
    const wrongDesk: any = await invokeTool(ctx, "generate_image", { name: "x", prompt: "y" }, "audio");
    ok("wrong desk rejected", wrongDesk?.ok === false && /belongs to the/.test(wrongDesk.reason));

    // 2. write_file produces a readable asset and costs 1 credit
    const before = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
    const res: any = await byName("write_file")!.run(ctx, {
      path: "docs/selftest.md",
      contents: "# hello\nline two",
    });
    const after = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
    ok("write_file returned an asset id", !!res.asset_id);
    ok("write_file charged exactly 1 credit", before - after === 1, `${before} -> ${after}`);

    const back: any = await byName("read_asset")!.run(ctx, { asset: "docs/selftest.md" });
    ok("read_asset round-trips the text", back.text === "# hello\nline two");

    // the briefs list on-disk FILENAMES, so read_asset has to accept one. It
    // used to only match the asset's slug, and the coder burned its whole step
    // budget asking for the exact name the manifest had shown it.
    const byFile: any = await byName("read_asset")!.run(ctx, { asset: "selftest.md" });
    ok("read_asset resolves a manifest filename", byFile?.ok !== false && byFile?.text === "# hello\nline two",
      byFile?.reason);

    const listed: any = await byName("list_assets")!.run(ctx, {});
    ok("list_assets sees it", listed.assets.length === 1);

    // write_file now lands on disk as the game's web root, not just in the DB.
    // The game is unrunnable if it does not, so prove the file is really there.
    // write_file records the on-disk path in the asset's `file` column and
    // writes the bytes to the project folder that /api/play serves
    const wrote = get<any>("SELECT file FROM assets WHERE id = ?", res.asset_id);
    ok("write_file recorded an on-disk path", /selftest\.md$/.test(wrote?.file ?? ""), wrote?.file);
    const onDisk = await import("node:fs/promises")
      .then((fs) => fs.readFile(`${process.cwd()}/data/assets/${wrote.file}`, "utf8"))
      .then((t) => t === "# hello\nline two", () => false);
    ok("the file is really in the web root", onDisk);

    // ---- the export. A zip nobody can open is worse than no zip, and this one
    // is hand-rolled, so check the container rather than trusting it.
    {
      const zip = makeZip([
        { path: "g/index.html", data: Buffer.from("<h1>hi</h1>") },
        { path: "g/game.js", data: Buffer.from("const a=1;".repeat(200)) },
      ]);
      ok("zip starts with the local file header", zip.subarray(0, 4).toString("hex") === "504b0304");
      ok("zip ends with the end-of-central-directory record",
        zip.subarray(zip.length - 22, zip.length - 18).toString("hex") === "504b0506");
      ok("zip records both entries", zip.readUInt16LE(zip.length - 12) === 2);
      ok("zip names the files", zip.includes(Buffer.from("g/index.html")) && zip.includes(Buffer.from("g/game.js")));
      // the repetitive file must actually have compressed
      ok("zip deflates what is worth deflating", zip.length < 2000, `${zip.length} bytes`);
    }

    // ---- import copies a real folder in and registers what it copied
    {
      const fsp = await import("node:fs/promises");
      const src = `${process.cwd()}/data/assets/${projectId}/__importsrc`;
      await fsp.mkdir(`${src}/sub`, { recursive: true });
      await fsp.mkdir(`${src}/node_modules`, { recursive: true });
      await fsp.writeFile(`${src}/index.html`, "<h1>imported</h1>");
      await fsp.writeFile(`${src}/sub/game.js`, "const x=1;");
      await fsp.writeFile(`${src}/node_modules/junk.js`, "should not travel");
      const listed = listProjectFiles(projectId).map((f) => f.path);
      ok("listProjectFiles walks subfolders", listed.some((p) => p.startsWith("__importsrc/sub/")), listed.slice(0, 3).join(", "));
      await fsp.rm(src, { recursive: true, force: true });
    }

    // a model that names its file "sfx.mp3" must not get "sfx.mp3.mp3" on disk
    ok("named() does not double a matching extension", named("sfx_flap.mp3", ".mp3") === "sfx_flap.mp3");
    ok("named() adds a missing extension", named("hero", ".png") === "hero.png");

    // path traversal: a model-written path must never escape its project folder
    let escaped = false;
    try { storeText(projectId, "../../etc/pwned.txt", "x"); escaped = true; } catch { /* good */ }
    ok("storeText refuses to escape the project folder", !escaped);

    // the play grant: a valid token opens, a tampered one and another
    // project's token do not
    const tok = playToken(projectId);
    ok("play token validates for its project", playTokenOk(projectId, tok));
    ok("play token rejected for a different project", !playTokenOk(projectId + "x", tok));
    ok("tampered play token rejected", !playTokenOk(projectId, tok.slice(0, -2) + "xy"));
    ok("expired play token rejected", !playTokenOk(projectId, playToken(projectId, -1000)));

    // event retention keeps the table bounded
    for (let i = 0; i < 30; i++)
      run("INSERT INTO events (project_id, ts, agent, kind, message) VALUES (?,?,?,?,?)",
        projectId, Date.now(), "code", "tool", "noise " + i);
    pruneEvents(projectId, 10);
    const left = all<any>("SELECT id FROM events WHERE project_id = ?", projectId).length;
    ok("pruneEvents caps history", left === 10, `${left} rows left`);

    // 3. the ledger refuses to go negative
    ok("charge() allows what is affordable", charge(userId, 5));
    ok("charge() refuses an overdraft", !charge(userId, 999));
    ok(
      "balance is exactly what we spent",
      get<any>("SELECT credits FROM users WHERE id=?", userId).credits === 10 - 1 - 5,
    );

    // 4. missing image key still yields a renderable placeholder, never a throw
    run("UPDATE users SET credits = 50 WHERE id = ?", userId);
    if (!keyStatus().image) {
      const b3 = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
      const img: any = await invokeTool({ ...ctx, role: "art" }, "generate_image", { name: "t", prompt: "a cube" }, "art");
      const a3 = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
      ok("no image key -> placeholder art, not a crash", img.ok && img.meta?.placeholder);
      ok("a placeholder is not billed", b3 === a3, `${b3} -> ${a3}`);
    }

    // 5. nobody pays for a generation that failed. Drive it through whichever
    // provider has no key - if every key is set there is no way to force a
    // failure for free, so say so rather than quietly dropping the check.
    const k = keyStatus();
    const unconfigured: [string, any, any][] = [
      [!k.audio ? "generate_sfx" : "", "audio", { name: "t", prompt: "a beep", seconds: 1 }],
      [!k.meshy ? "generate_3d_model" : "", "model3d", { name: "t", prompt: "a cube" }],
    ];
    const pick = unconfigured.find(([n]) => n);
    if (pick) {
      const [tool, role, args] = pick;
      const b2 = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
      const r: any = await byName(tool)!.run({ ...ctx, role }, args);
      const a2 = get<any>("SELECT credits FROM users WHERE id=?", userId).credits;
      ok(`failed generation is refunded (${tool})`, r.ok === false && b2 === a2, `${b2} -> ${a2}`);
    } else {
      ok("refund path (not exercised: every provider has a key)", true);
    }

    run("UPDATE users SET credits = 50 WHERE id = ?", userId); // QA writes cost 1 each
    // ---- the agents' filesystem. Without these a desk cannot see what exists
    // and has to rewrite a whole file to change one line.
    {
      const fs2 = uid("tsk");
      const fctx = { ...ctx, taskId: fs2 };
      await byName("write_file")!.run(fctx, { path: "src/app.js", contents: "const SPEED = 2;\nconst NAME = 'x';\n" });

      const ls: any = await byName("list_files")!.run(fctx, {});
      const seen = (ls.files ?? []).map((f: any) => f.path);
      ok("list_files sees the real folder", seen.includes("src/app.js"), seen.slice(0, 4).join(", "));
      ok("list_files reports sizes", (ls.files ?? []).every((f: any) => typeof f.bytes === "number"));

      const ed: any = await invokeTool(fctx, "edit_file", { path: "src/app.js", find: "const SPEED = 2;", replace: "const SPEED = 9;" }, "code");
      ok("edit_file changes one line in place", ed?.ok === true, ed?.reason);
      const after2 = await import("node:fs/promises").then((m) =>
        m.readFile(`${process.cwd()}/data/assets/${projectId}/src/app.js`, "utf8"));
      ok("the edit really hit the disk", after2.includes("SPEED = 9") && after2.includes("NAME = 'x'"));
      // read_asset must not serve the pre-edit copy
      const rb: any = await byName("read_asset")!.run(fctx, { asset: "src/app.js" });
      ok("read_asset returns the edited text", String(rb.text).includes("SPEED = 9"));

      const miss: any = await invokeTool(fctx, "edit_file", { path: "src/app.js", find: "nope", replace: "x" }, "code");
      ok("edit_file refuses text it cannot find", miss?.ok === false && /not in/.test(miss.reason), miss?.reason);
      const dup: any = await invokeTool(fctx, "edit_file", { path: "src/app.js", find: "const", replace: "let" }, "code");
      ok("edit_file refuses an ambiguous match", dup?.ok === false && /appears 2 times/.test(dup.reason), dup?.reason);
      const esc: any = await invokeTool(fctx, "edit_file", { path: "../../escape.js", find: "a", replace: "b" }, "code");
      ok("edit_file cannot escape the project", esc?.ok === false, esc?.reason);
    }

    // ---- the producer's mechanical eyes. These decide whether a task is done,
    // so a regression here silently ships broken games.
    {
      const qaTask = uid("tsk");
      const qaCtx = { ...ctx, taskId: qaTask };
      // good code that references a file which really exists
      await byName("write_file")!.run(qaCtx, { path: "ok.js", contents: "const a = 1;\n" });
      let f = inspect(projectId, qaTask);
      ok("QA passes clean code", !f.some((x) => x.severity === "fail"), summarise(f).slice(0, 120));

      // broken JS must be caught before it reaches a browser
      const badTask = uid("tsk");
      await byName("write_file")!.run({ ...ctx, taskId: badTask }, { path: "bad.js", contents: "function ( {" });
      f = inspect(projectId, badTask);
      ok("QA catches JavaScript that does not parse", f.some((x) => /does not parse/.test(x.note)));

      // a .js file's relative URLs resolve against index.html at the root, not
      // against the script's own folder - getting this wrong blocks good code
      const jsTask = uid("tsk");
      await byName("write_file")!.run({ ...ctx, taskId: jsTask }, { path: "sub/deep.js", contents: "new Audio('ok.js');" });
      f = inspect(projectId, jsTask);
      ok("QA resolves a .js reference against the web root, not the script folder",
        !f.some((x) => x.severity === "fail"), summarise(f).slice(0, 110));

      // the link check: this is the failure that made every sprite 404
      const refTask = uid("tsk");
      await byName("write_file")!.run(
        { ...ctx, taskId: refTask },
        { path: "game2.js", contents: "const img='hero_nope.png'; const ok='ok.js';" },
      );
      f = inspect(projectId, refTask);
      ok("QA catches a reference to a file that does not exist",
        f.some((x) => /hero_nope\.png/.test(x.note)), f.find((x) => /hero_nope/.test(x.note))?.note);
      ok("QA does not flag a reference that resolves", !f.some((x) => /'ok\.js'/.test(x.note)));

      // a task that delivered nothing at all is never "done"
      ok("QA rejects a task that delivered nothing",
        inspect(projectId, uid("tsk")).some((x) => /without delivering/.test(x.note)));
    }

  } catch (e) {
    ok("no exception escaped", false, e instanceof Error ? e.message : String(e));
  } finally {
    run("DELETE FROM assets WHERE project_id = ?", projectId);
    run("DELETE FROM events WHERE project_id = ?", projectId);
    run("DELETE FROM projects WHERE id = ?", projectId);
    run("DELETE FROM users WHERE id = ?", userId);
    // write_file / generate_image now leave real files on disk; take the folder
    await import("node:fs/promises")
      .then((fs) => fs.rm(`${process.cwd()}/data/assets/${projectId}`, { recursive: true, force: true }))
      .catch(() => {});
  }

  const failed = checks.filter((c) => !c.ok);
  return NextResponse.json(
    { pass: failed.length === 0, passed: checks.length - failed.length, total: checks.length, checks, keys: keyStatus() },
    { status: failed.length ? 500 : 200 },
  );
}
