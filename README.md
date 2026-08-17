# The Game Engine

An AI game studio you run like *Game Dev Story*. You pitch a game; a pixel-art
office of AI staff builds it — design doc, art, 3D meshes, music, SFX, voice
acting, and runnable code — while you watch the little people work.

The point of the architecture is the **split**:

| | model | job | how often it runs |
|---|---|---|---|
| **Producer** | Claude Opus 5 | plans. Writes the design brief and the task board. Never touches a tool. | **once** per project |
| **Staff** | DeepSeek flash | executes. Every image, mesh, sound and file goes through it. | once per task, ~12 steps each |

Expensive thinking happens once. Everything else runs on the cheap model.

## Run it

```bash
cp .env.example .env.local && npm install && npm run dev
```

Then open http://localhost:3000, found a studio, and pitch a game - greenlighting
it starts production straight away. Node 24+ (the database is `node:sqlite`, built in — there is no
database to install).

Self-check, with the dev server running:

```bash
npm run check
```

## API keys

Put them in `.env.local`. **Every one is optional.** A missing key does not
crash a run — that desk reports the outage in the office log, and the rest of
the game still gets built. The key strip on the lobby screen shows what is live.

| Var | Used for | Without it |
|---|---|---|
| `ANTHROPIC_API_KEY` | Opus 5 planning | falls back to a canned 5-task plan |
| `DEEPSEEK_API_KEY` | all execution | each desk runs one obvious tool from its brief |
| `IMAGE_API_KEY` | art | generates a labelled placeholder image |
| `MESHY_API_KEY` | 3D meshes | modeler reports the shop is closed |
| `ELEVENLABS_API_KEY` | music, SFX, voice | sound desk reports the booth is locked |

> The ElevenLabs key currently in `.env.local` was copied from
> `../Hatchypocket/sound.md`, where it sits in plaintext. `.env.local` is
> gitignored here; that markdown file is not. Worth rotating and moving it out
> of the repo.

Model ids are env vars, not hardcoded — set `EXEC_MODEL` to whatever the
current cheap flash model is called, `IMAGE_MODEL` to your image model, and
`EXEC_BASE_URL` to any OpenAI-compatible endpoint (DeepSeek, OpenRouter,
Together, a local gateway).

## Teaching the models their tools

[`lib/tools.ts`](lib/tools.ts) is the single source of truth. Each tool carries
not just a JSON schema but `what` / `when` / `gotcha` / `example` — written for
the specific mistake a model makes with that tool if nobody warns it:

```
### generate_image  (Pixel Artist, 4 credits)
- does: Text-to-image. Concept art, sprites, tilesets, UI, key art, textures.
- use when: Any 2D visual. Also use it FIRST when you want a 3D model of
  something specific - an image-to-3D pass keeps the silhouette on-model.
- WATCH OUT: The model has no memory of your game. Repeat the art direction in
  EVERY prompt or asset 7 will not match asset 1.
- example: generate_image({name:"hero_idle", prompt:"16-bit pixel art sprite..."})
```

That text is compiled into **both** system prompts by `toolbook()`:

- the **producer** gets the whole book, so it only plans work the staff can
  physically do, and can price the plan against your credit balance;
- each **staff desk** gets only its own section, plus the shared tools.

Add a tool to the array and the schemas, the teaching text, the price list and
the desk permissions all update themselves.

Desks are sandboxed: the artist cannot call Meshy, the sound engineer cannot
write code. The gate is `canUse()` in `lib/tools.ts`, enforced in `lib/run.ts`.

## Credits

Every tool has a price (image 4, mesh 25, music 12, SFX 3, voice 5, file 1).
Charges are taken up front and **refunded automatically if the provider
fails** — nobody pays for a 500 from ElevenLabs, and a placeholder is not billed
as art. Running out mid-task tells the model to wrap up and hand back what it
has, rather than dying.

Credits are a **spending guard, not a product**: the API bills are already
yours, and the meter only exists so a runaway plan cannot quietly empty your
account. Click FUNDS to raise it. Set `SELF_HOSTED=0` to turn top-ups off on a
deployment where you intend to bill.

## Layout

```
lib/tools.ts      the registry: schemas + teaching text + prices + permissions
lib/agents.ts     the two model clients, their prompts, and the producer's review
lib/review.ts     mechanical inspection: sizes, JS syntax, the link check
lib/run.ts        orchestrator: plan once, work the board, review every task
lib/providers.ts  fetch wrappers for image / Meshy / ElevenLabs, file helpers
lib/zip.ts        a ZIP writer in stdlib, for Download .zip
lib/db.ts         node:sqlite schema + the credit ledger
components/       the office, the work panel, the device shells, the sound player
app/api/play/     serves a project folder as the game's web root
app/api/          auth, projects, files, export, import, assets, selftest
scripts/art.mjs   green-screen JPEGs -> exact-size PNG sprites   (npm run art)
scripts/sfx.mjs   ElevenLabs -> the interface's own sound set    (npm run sfx)
public/sprites/   what the game draws
public/audio/     what the game plays
```

## The interface

Two halves. On the left a fixed **pixel stage** scaled by integer zoom: the
office, the menu, and a scrolling activity log along the bottom. On the right a
**work panel** that stays open while the studio works - four tabs, none of which
cover the office:

| tab | what it is for |
|---|---|
| **GAME** | the game running at a real device size - iPhone 15 Pro, iPhone SE, Pixel 8, Galaxy S24, iPad Air, desktop - with a ROTATE toggle. Served straight from the project folder, so a file a desk just wrote is one RELOAD away. No build step. |
| **BOARD** | every task, its status, what it cost, and the producer's verdict underneath. A blocked task has a RETRY that puts just that task back. |
| **FILES** | the real folder: every path and size, the absolute directory to paste into Explorer, a preview of any file, and Download .zip. |
| **ASSETS** | everything the studio made, with image previews and audio players. |

Each desk's monitor is the studio's status light: dark when idle, green with a
marching scanline while that agent's model is mid-call, amber when it is
blocked. New games are one box - say what you want to play; the producer picks
the genre and art direction unless you tell it otherwise.

The old five-step interview (pick ONE genre, ONE platform, ONE art style) is
gone. Everything here is a browser build, which means it is a desktop game and
a phone game at the same time.

### The pixel stage

Six desks, staff seated from behind, Kairosoft point bubbles popping off
whoever just delivered (green Graphics, pink Sound, blue Fun, orange Tech),
a right-hand menu column, and a dialogue box with a portrait.

Sound is on by default with a SOUND toggle in the menu; the preference is
stored locally and the loop only starts after your first click, because
browsers refuse audio before a gesture.

### Rebuilding the art

Sources are AI-rendered pixel art on green screen at ~10x scale. `npm run art
-- "<folder>" --sheet` keys the green on *saturation* (a naive green test eats
the artist's green shirt), strips the frame/grid overlay by connected-component
labelling, cuts the six staff and six portrait cells, downsamples
nearest-neighbour to the exact sizes the CSS expects, and writes a magenta
contact sheet so you can eyeball the alpha. Prompts for regenerating any source
are in [ART.md](ART.md).

The floor tile is built from one light and one dark check laid out 2x2 rather
than cropped from the render - cropping never lands on the checker phase and
you get a seam every 32px across the whole office.

`sharp` and `@fontsource/press-start-2p` are **devDependencies**: they run in
these scripts, never at request time. The runtime still has no dependency
beyond Next and React.

## The producer signs off

A desk finishing is not a task being done. When a desk hands work back, two
things happen before the board moves on:

1. **Mechanical inspection** ([`lib/review.ts`](lib/review.ts)) — free and
   certain. Missing files, 0-byte or silent audio, JavaScript that does not
   parse, placeholder art, and the **link check**: every filename the generated
   code references must actually exist in the project.
2. **The producer reads the verdict** and accepts, or sends the task back once
   with a written note that gets appended to the brief on the retry.

The producer has no vision model and no ears, so it judges what can be judged —
did the deliverables arrive, and is anything mechanically broken — never taste.
And a retry is only spent when the inspection found something a retry could
*fix*: a rejection over a missing `IMAGE_API_KEY` is recorded as advice, because
no number of attempts will conjure a key. Verdicts appear on the board (the
whiteboard) and above the producer's head in the office.

## Playing the game

A finished project is a real folder on disk — `data/assets/<projectId>/` — with
`index.html` at the top and every generated sprite and sound beside it. That
folder is a web root:

- The office grows a **PLAY** button the moment the coder delivers an
  `index.html`. It boots the game in a sandboxed `<iframe>` (opaque origin — the
  game cannot touch the studio's session, storage or API), or **OPEN IN TAB**
  for a full window.
- Every brief now carries a **file manifest**: the exact on-disk filenames the
  other desks produced, so the coder references `hero.svg`, never a guessed
  `hero.png`. Before this, a finished game 404'd every asset.
- Served by [`app/api/play`](app/api/play), authed by a short-lived signed token
  in the URL path (a sandboxed frame gets no cookie, so the cookie cannot be the
  gate).

### Putting it on a phone (Capacitor)

Because the output is a plain static folder with no build step, wrapping it for
iOS/Android is the same three commands as Hatchypocket — point Capacitor's
`webDir` at the project folder:

```bash
npm i @capacitor/core @capacitor/cli
npx cap init "<game>" com.example.game --web-dir "data/assets/<projectId>"
npx cap add android && npx cap open android
```

The coder is told to write touch **and** mouse input and a canvas that scales to
the viewport, so the same files run on a desk and a phone. (A one-click export
that zips the folder and drops in a `capacitor.config` is the obvious next step;
not built yet.)

## License

MIT — see [LICENSE](LICENSE).

## Deliberately not built yet

- **Billing.** Accounts, per-user isolation and the credit ledger are real;
  Stripe is not wired up. Signup grants 500 credits and there is no top-up
  screen. That is the one piece a paying SaaS still needs.
- **Job queue.** Runs happen in-process (`lib/run.ts`). Liveness is a heartbeat
  column, so a crashed run is reclaimed when someone next opens the project
  rather than hanging forever — but a restart still kills the in-flight work
  (progress already written to the DB survives). Move to a real queue before
  running more than one box.
- **Local file storage.** Assets go to `data/assets/`. Swap `store()` in
  `lib/providers.ts` for S3 when you deploy somewhere with an ephemeral disk.
- **Task dependencies.** The board runs strictly in the producer's order.
