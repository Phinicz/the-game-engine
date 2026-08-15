# The Game Engine — review and roadmap

Written after a full pass over the 4,600 lines in `app/`, `lib/`, `components/`
and `scripts/`. Everything below is grounded in the code as it stands, with file
references. Ordered by what actually blocks "a real game dev AI app that just
works", not by what is fun to build.

---

## What is genuinely solid already

Worth stating, because the plan below is long and it is not all rewrite:

- **The planner/executor split is right.** Opus 5 plans once per project and
  never touches a tool; a cheap flash model does every tool call. That is the
  correct cost shape and it is enforced structurally, not by convention.
- **One tool registry drives everything** ([lib/tools.ts](lib/tools.ts)) —
  JSON schemas, the teaching text in both system prompts, the price list, desk
  permissions, and now the in-game staff card. Adding a tool updates all five.
- **Missing API keys are a first-class state, not a crash.** Every provider
  returns `{ok:false, reason}` and the run continues. This is why the app is
  demoable with zero keys.
- **The credit ledger refunds on failure** (`paid()` in `lib/tools.ts`). Nobody
  pays for a 500 from ElevenLabs.
- **Asset pipeline is real pixel-art tooling**, not resizing: saturation-based
  chroma key, connected-component isolation, palette quantisation, seamless
  isometric tiling, sprite atlasing.

---

## Tier 0 — Broken or unsafe  ✅ DONE

All seven fixed and verified. The self-check went from 18 assertions to **27**;
the new ones cover the guards themselves, so these cannot silently regress.

| # | Was | Now |
|---|---|---|
| 0.1 | `/api/selftest` was reachable in production, where it creates a user, charges credits and deletes rows | 404 in production, like `devshot`. **Verified:** built and started a prod server — `selftest`, `flaky` and `devshot` all 404, app root 200 |
| 0.2 | No way to stop a run; a Meshy poll holds a project for up to 5 min per task with DEVELOP greyed out | `AbortController` per run, threaded through the executor and every provider fetch. `POST {action:"stop"}`, and the menu swaps DEVELOP→**STOP** while running. **Verified:** stopped a live run — the in-flight `generate_sfx` returned `cancelled`, project went back to `draft`, button returned to DEVELOP |
| 0.3 | `isRunning()` is in-memory, so a crash left `status='running'` forever and the project could never be restarted | Boot reconciliation in [lib/db.ts](lib/db.ts) releases anything still flagged running. **Verified:** forced a project to `running`, restarted, it came back `failed` with 0 left running |
| 0.4 | Unlimited password attempts; `scrypt` made each guess expensive for *us* | Sliding-window limiter ([lib/http.ts](lib/http.ts)) on auth by **IP and account** — IP alone lets an attacker rotate, account alone lets them lock a victim out. Also caps project creation and run starts. **Verified:** 12 rapid bad logins → 8×400 then 4×429 |
| 0.5 | No origin check on state-changing routes | `sameOrigin()` on every POST; originless requests (curl, tests) still allowed since the cookie gates them. **Verified:** `Origin: http://evil.example` → 403 |
| 0.6 | A single 429 or 503 permanently failed a task. The only "retry logic" was a sentence in the system prompt | Exponential backoff with jitter, honours `Retry-After`, capped at 3 attempts; 4xx other than 429 are not retried. **Verified** against a dev fault injector ([app/api/flaky](app/api/flaky/route.ts)): succeeded on attempt 3 after 3.9s, gave up at the cap, and aborted cleanly when cancelled |
| 0.7 | Every tool call wrote an event row and nothing pruned; the poll caps at 300 so history was silently lost anyway | `pruneEvents()` after each task keeps the newest 500. **Verified:** 30 rows pruned to 10 |

**Two traps worth remembering**, both of which bit during this work:

- A route folder named `_flaky` is **invisible** — the App Router treats a
  leading underscore as a private folder and excludes it from routing. It
  returned 404 until renamed.
- Files in this repo are a **mix of CRLF and LF**. Any multi-line patch has to
  normalise line endings first or it silently fails to match.

Still deliberately not done here: the limiter is per-process memory, which is
exactly as strong as the rest of a single-box stack. It needs a shared store the
day a second instance exists (Tier 4).

---

## Tier 1 — It produces assets, not a game

This is the real product gap. Today a finished project is a pile of PNGs, MP3s
and a text file in a database. You cannot play it, run it, or hand it to anyone.

### 1.1 There is no runnable output  ✅ DONE (play; zip export still open)
`write_file` used to store text only in a DB column. Now it also writes the file
to `data/assets/<projectId>/`, which is a real web root: `index.html` at the top,
every generated sprite and sound beside it. [`app/api/play`](app/api/play) serves
that folder, authed by a signed path token (a sandboxed frame gets no cookie).
The office grows a **PLAY** button the moment an `index.html` exists and boots the
game in a sandboxed `<iframe>`, plus **OPEN IN TAB**. **Verified:** ran a real
project end to end; the generated *Paper Dash* booted with all 13 assets loading
200 and zero console errors. The folder is exactly Capacitor's `webDir` — README
has the three commands. **Still open:** a one-click **Download .zip**.

### 1.2 Nothing binds code to assets  ✅ DONE (manifest; link-check still open)
Every brief now carries a live **file manifest** — the exact on-disk filenames
the other desks produced ([`fileManifest()` in lib/run.ts](lib/run.ts)) — so the
coder references the real `hero.svg`, not a guessed `hero.png`. **Verified:** on a
real run the coder caught that art was `.svg` (placeholders) and that SFX had
landed as `.mp3.mp3`, and wrote every reference to match the disk. **Still open:**
a post-code link-check that fails the task on any unresolved reference.

> Two smaller things fixed alongside these, both of which broke real runs:
> - **The executor truncated `read_asset` at 4000 chars silently.** The coder saw
>   a cut-off design doc, said "the asset reads appear truncated", and re-read the
>   same file until it hit the step limit — `game.js` never got written. The limit
>   is 24000 now and a real truncation is labelled, so re-reading is pointless.
> - **`.mp3.mp3` double extensions.** The audio provider appended `.mp3` to names
>   the model already extensioned. `named()` in `lib/providers.ts` fixes it for
>   every provider.
> - **Dev-mode marked live runs `failed`.** The boot sweep that released orphaned
>   `running` projects fired on every Next dev worker start, flipping healthy
>   in-flight runs to `failed`. Replaced with a heartbeat column reclaimed lazily.
> - **STOP during planning didn't cancel the planner call** (up to 240s). The
>   run's abort signal is threaded into `makePlan` now; **verified** stop-mid-plan
>   settles to `draft` in ~1.3s.

### 1.3 Generated images are not game-ready
`generate_image` returns a 1024×1024 PNG with a background. A sprite needs
background removal, trimming to content, consistent sizing, and packing into an
atlas with a JSON map. **All of this machinery already exists** in
[scripts/art.mjs](scripts/art.mjs) and [scripts/isoart2.mjs](scripts/isoart2.mjs)
— chroma key, component isolation, quantisation, atlas packing. It is
build-time tooling that should be a runtime post-process on every generated
image.
**Done =** `lib/spritekit.ts` shared by the scripts and the `generate_image`
tool; every art asset lands trimmed, keyed, quantised, plus an atlas per project.

### 1.4 No iteration loop
You cannot say "redo the hero, give him a cloak". The only control is re-running
the whole project. There is no per-asset regenerate, no version history, no
approve/reject.
**Done =** per-asset **Regenerate with a note**, asset versions with rollback,
and a reject that feeds the note back into the prompt.

### 1.5 Style consistency is a prompt instruction, not a mechanism
The toolbook tells the model to repeat the art direction in every prompt. That
is the best you can do with text alone, and it is not enough — asset 7 will not
match asset 1.
**Done =** fixed seed per project, plus image-to-image conditioning on the first
approved asset as a style anchor. Meshy already supports image-to-3D; the same
idea applies to the image provider.

### 1.6 The 3D and audio outputs are dead ends
`.glb` files can only be downloaded — no preview. Audio has no waveform, no
normalisation, no loop-point handling despite the toolbook promising "loopable".
**Done =** a `<model-viewer>`/three.js preview, loudness normalisation, and a
loop check on music.

---

## Tier 2 — Agent quality

### 2.1 The producer plans once and never learns  ◐ PARTLY DONE
The producer now reviews **every task** as it finishes and can send it back once
with a written note ([`reviewTask()`](lib/agents.ts), wired in [lib/run.ts](lib/run.ts)).
The note is appended to the brief on the retry and stored on the task, so it
shows up on the board. **Still open:** re-planning the *remaining* board when
several tasks fail — the plan itself is still fixed once written.

### 2.2 No QA pass  ✅ DONE (mechanical; vision still open)
[`lib/review.ts`](lib/review.ts) inspects every asset a task delivered before the
producer sees it: files that do not exist, 0-byte or silent audio, JavaScript
that does not parse (compiled, never run), placeholder art, external URLs, and
**the link check** — every filename the code references must exist in the
project. Findings go into the producer's prompt, so the verdict is grounded in
the filesystem rather than the desk's own description.

**The retry is gated on findings, not on the verdict.** Measured: the producer
rejected six art tasks because `IMAGE_API_KEY` was missing, then accepted the
identical output on attempt two — a wasted run of every art desk. A rejection
with no `[fail]` finding is now recorded as advice and does not spend a retry,
because nothing the desk can redo would change it. Art tasks went 2 attempts → 1.

**Still open:** a vision model on art (needs an image key first) and loudness/RMS
analysis on audio.

> Two robustness bugs found while testing this, both fixed:
> - **The executor had no retry at all.** `runStaffTask` used bare `fetch`, so a
>   single slow completion killed a task outright — a code task died on
>   "aborted due to timeout" with the game unwritten and its credits spent. It
>   goes through `jfetch` now (backoff, Retry-After, cancellation), as does the
>   planner, where one 503 used to fail the whole project.
> - **`read_asset` could not resolve a filename from the manifest.** Briefs list
>   `music_loop.mp3`; the asset's name is `music_loop`. The coder asked for
>   exactly what it had been shown, got "no asset matching", and burned its step
>   budget guessing. `findAsset()` now resolves by id, name, on-disk filename, or
>   name-without-extension.

### 2.3 Tasks run strictly sequentially
[lib/run.ts:71](lib/run.ts) is `for (const t of todo)`. Art, audio and design are
independent; running them in series is the main reason a project takes minutes.
**Done =** a dependency field on tasks (the planner already reasons about
order), then run independent tasks concurrently with a small worker pool.

### 2.4 No real cost accounting
"Credits" are an invented unit with hardcoded prices. Nothing records tokens,
nothing records actual dollars.
**Done =** log tokens and provider cost per call; show real spend beside credits.

### 2.5 No streaming
The UI polls every 1.2s. The executor's output only appears once a whole tool
call completes.
**Done =** SSE from the runner; stream assistant text and tool calls as they
happen.

---

## Tier 3 — It is not a SaaS yet

### 3.1 Billing does not exist
Signup grants 500 credits. There is no top-up, no Stripe, no webhook, no
invoice. This is the single missing piece between "app" and "business".
**Done =** Stripe Checkout for credit packs, webhook → ledger, and the ledger as
the source of truth with idempotency keys.

### 3.2 Every user spends *your* API keys
Keys are global env vars. One user with a big pitch can drain your ElevenLabs
account. There is no per-tenant isolation and no margin model.
**Done =** either BYO-key per tenant (encrypted at rest), or metered
pass-through pricing with a hard per-user ceiling.

### 3.3 Account basics missing
No email verification, no password reset, no session revocation (the HMAC cookie
is stateless by design — rotating `AUTH_SECRET` is the only logout-everywhere).

### 3.4 The ElevenLabs key is in a plaintext markdown file
`../Hatchypocket/sound.md`, which is not gitignored. Rotate it and move it.

---

## Tier 4 — Operations

- **One box only.** SQLite + an in-process runner. Move to Postgres + a real
  queue (pg-boss / BullMQ) before a second instance exists.
- **Assets on local disk** (`data/assets/`). Swap `store()` in
  [lib/providers.ts](lib/providers.ts) for S3 on any ephemeral host.
- **No env validation.** A typo in `EXEC_MODEL` fails at the first API call,
  mid-run, as a 400. Validate at boot.
- **No test suite.** `/api/selftest` is 18 assertions and needs a running
  server. No unit tests, no e2e, no CI.
- **No error tracking or structured logs.**

---

## Tier 5 — UX

- No STOP button, no ETA, no per-task progress bar.
- Asset panel has no download-all and no filtering.
- No onboarding — a new user gets an empty office and a NEW GAME button.
- **No mobile support at all**: the stage is a fixed 512×352 scaled by integer
  zoom, which is a deliberate pixel-art choice and simply does not fit a phone.
  Needs a separate portrait layout or an explicit desktop-only message.
- The office is `<button>`-based so it is keyboard reachable, but the room
  conveys state visually only — no live region announcing what changed.

---

## Suggested order

1. ~~**Tier 0**~~ — done.
2. ~~**1.1 + 1.2**~~ — done: runnable output + asset-manifest binding. A finished
   project is now a real folder you can PLAY and wrap with Capacitor.
3. **1.3 game-ready sprites** — the remaining half of the trio. Blocked on an
   image key being set, then it is mostly moving [scripts/art.mjs](scripts/art.mjs)
   into a runtime post-process. Add the **Download .zip** and the post-code
   **link-check** here too — both small, both listed above as "still open".
4. **1.4 iteration loop** — the first thing a real user asks for after seeing
   output they half-like.
5. **2.3 parallelism + 2.5 streaming** — makes it *feel* fast, which is most of
   "works smoothly".
6. **3.1 + 3.2 billing and key isolation** — required before public signups.
7. **Tier 4** — when a second server exists.

The honest one-line summary: **the studio now produces a game you can actually
run and put on a phone.** What is still missing before it is a business is
**billing** and **per-user key isolation**; everything else on this list is
polish on a pipeline that works end to end.
