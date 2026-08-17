"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DESKS, deskOf, Face, Office, POINTS, type DeskKey, type DeskView, type Pop } from "./office";
import { initSfx, isOn, play, setSfx, startTheme } from "./sfx";

type User = { id: string; email: string; studio_name: string; credits: number; plan: string };
type Ev = { id: number; ts: number; agent: string; kind: string; message: string };
type Asset = { id: string; kind: string; name: string; file?: string; has_text: number };
type Task = { id: string; seq: number; role: string; title: string; status: string; result?: string; review?: string; attempts?: number; credits_spent: number };
type State = { project: any; running: boolean; credits: number; playUrl?: string; tasks: Task[]; events: Ev[]; assets: Asset[] };


type Modal = null | "auth" | "new" | "staff" | "assets" | "games" | "review" | "card" | "plan" | "play" | "files" | "import" | "funds";

export default function App({ initialUser }: { initialUser: User | null }) {
  const [user, setUser] = useState<User | null>(initialUser);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [tools, setTools] = useState<Record<string, { name: string; credits: number; what: string }[]>>({});
  const [card, setCard] = useState<DeskKey>("producer");
  const [projects, setProjects] = useState<any[]>([]);
  const [pid, setPid] = useState<string | null>(null);
  const [st, setSt] = useState<State | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [modal, setModal] = useState<Modal>(null);
  const [toast, setToast] = useState("");
  const [sound, setSound] = useState(true);
  const [starting, setStarting] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  // The work panel: which tab, and whether it is open at all. Persistent by
  // design - the board, the files, the assets and the game are things you refer
  // to WHILE the studio works, not modals that take the screen away from it.
  const [dockDev, setDockDev] = useState<DeviceId>("iphone15");
  const [tab, setTab] = useState<Tab>("board");
  // the TV is furniture: it stays in the room, and you turn it off rather than
  // opening and closing a panel
  const [tvRot, setTvRot] = useState(true); // most pitches are phone games
  // the room camera: whole-number zoom, panned by dragging the floor
  const [cam, setCam] = useState({ z: 1, x: 0, y: 0 });
  const [tvMin, setTvMin] = useState(false);
  // deleting a project destroys its whole folder; it gets a confirmation, and
  // the confirmation names what is about to go
  const [confirmDel, setConfirmDel] = useState<any>(null);
  const [docked, setDocked] = useState(false);
  const openTab = (t: Tab) => { setTab(t); setDocked(true); };
  const since = useRef(0);
  const shipped = useRef(false);
  const sounded = useRef(0);

  // SSR renders this component too, so never touch window during render
  const [winW, setWinW] = useState(1280);
  useEffect(() => {
    const f = () => setWinW(window.innerWidth);
    f();
    addEventListener("resize", f);
    return () => removeEventListener("resize", f);
  }, []);
  const dockW = docked ? Math.max(320, Math.min(560, Math.round(winW * 0.34))) : 0;
  useStageScale(dockW);

  const loadProjects = useCallback(async () => {
    const r = await fetch("/api/projects").then((x) => x.json());
    setProjects(r.projects ?? []);
  }, []);

  useEffect(() => {
    fetch("/api/auth").then((r) => r.json()).then((r) => { setKeys(r.keys ?? {}); setTools(r.tools ?? {}); });
    setSound(initSfx());
  }, []);

  // Escape closes whatever panel is open - a game never traps you in a menu
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setModal(null);
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, []);

  // errors are announced, not permanent
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (user) loadProjects();
  }, [user, loadProjects]);

  /* poll while a project is open */
  useEffect(() => {
    if (!pid) return;
    since.current = 0;
    shipped.current = false;
    // replaying a finished project must not re-fire its whole soundtrack
    sounded.current = Infinity;
    setTimeout(() => (sounded.current = since.current), 2500);
    setEvents([]);
    let alive = true;
    const tick = async () => {
      // the first poll backfills the project's whole history; everything in it
      // already happened, so nothing in it should be announced as news
      const firstPoll = since.current === 0;
      const r = await fetch(`/api/projects/${pid}?since=${since.current}`).then((x) => x.json());
      if (!alive || r.error) return;
      if (r.events?.length) {
        // sound before state, guarded by id so a re-delivered event stays silent
        for (const e of r.events as Ev[]) {
          if (e.id <= sounded.current) continue;
          sounded.current = e.id;
          if (e.kind === "asset") play("pop", 0.35);
          else if (e.kind === "task_done" || e.kind === "review_ok") play("task", 0.45);
          else if (e.kind === "shipped") play("ship", 0.55);
          else if (e.kind === "error" || e.kind === "review_reject") play("error", 0.4);
        }
        since.current = Math.max(since.current, r.events[r.events.length - 1].id);
        // overlapping polls can re-deliver events; merge by id or the office
        // sprouts duplicate point bubbles
        setEvents((e) => {
          const seen = new Set(e.map((x) => x.id));
          return [...e, ...r.events.filter((x: Ev) => !seen.has(x.id))].slice(-400);
        });
        // Ship: celebrate, then show the scores. Only for a game that ships
        // WHILE YOU WATCH - the first poll of an already-shipped project
        // replays its whole history, and firing on that meant opening an old
        // project threw confetti and slammed RELEASE DAY over whatever panel
        // you had just opened, 2.6 seconds after every click.
        const justShipped = r.events.some((e: Ev) => e.kind === "shipped");
        if (justShipped && !shipped.current) {
          shipped.current = true;
          if (!firstPoll) {
            setCelebrating(true);
            setTimeout(() => setModal("review"), 2600);
            setTimeout(() => setCelebrating(false), 7000);
          }
        }
      }
      setSt(r);
      if (r.credits !== undefined) setUser((u) => (u ? { ...u, credits: r.credits } : u));
    };
    tick();
    const t = setInterval(tick, 1200);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [pid]);

  /* ---- derive the office from the event stream ---- */
  const views: Partial<Record<DeskKey, DeskView>> = {};
  let active: DeskKey | null = null;
  for (const e of events) {
    const d = deskOf(e.agent);
    if (e.kind === "asset") continue;
    if (e.kind === "shipped") active = null;
    else if (["task_start", "tool", "say", "status"].includes(e.kind)) active = d;
    // the bubble gets a short label; the full line goes to the dialogue box
    views[d] = { text: bubbleText(e), stuck: e.kind === "warn" || e.kind === "error" };
  }
  // "stuck" is a live state, not a permanent label. Without this every desk
  // whose last event was a warning stays frozen in the blocked pose forever
  // after a run finishes.
  if (!st?.running) for (const k of Object.keys(views) as DeskKey[]) views[k]!.stuck = false;
  {
  }
  if (st?.running && active) views[active] = { ...views[active], working: true };

  const pops: Pop[] = events
    .filter((e) => e.kind === "asset")
    .slice(-10)
    .map((e) => {
      const kind = st?.assets.find((a) => e.message.endsWith(a.name))?.kind ?? "code";
      const p = POINTS[kind] ?? POINTS.code;
      return { id: e.id, desk: deskOf(e.agent), kind: p.kind, n: p.n };
    });

  const speaker = active ?? (events.length ? deskOf(events[events.length - 1].agent) : "producer");
  const doneTasks = st?.tasks.filter((t) => t.status === "done").length ?? 0;
  const week = doneTasks + (st?.running ? 1 : 0);

  const stopRun = async () => {
    await fetch(`/api/projects/${pid}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    });
    setToast("Stopping...");
  };

  // takes the id explicitly: the greenlight path starts a project in the same
  // tick it selects it, and `pid` state is not updated yet at that point
  const startRunFor = async (id: string) => {
    setStarting(true); // the first event is ~1s away; the button must react now
    const r = await fetch(`/api/projects/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((x) => x.json());
    if (r.error) setToast(r.error);
    setTimeout(() => setStarting(false), 2500);
  };
  const startRun = async () => {
    if (pid) await startRunFor(pid);
  };

  return (
    <div className="frame">
      <div
        className="stage"
        onPointerDown={(e) => {
          startTheme(); // autoplay needs a gesture; first click anywhere starts it
          const btn = (e.target as HTMLElement).closest("button");
          if (btn && !btn.hasAttribute("disabled"))
            play(btn.classList.contains("opt") ? "select" : "click", 0.4);
        }}
      >
        {!user ? (
          <Title onIn={(u) => setUser(u)} modal={modal} setModal={setModal} keys={keys} />
        ) : (
          <>
            <TopBar user={user} week={week} onFunds={() => setModal("funds")} />
            <Office
              views={views}
              pops={pops}
              party={celebrating}
              idle={!st?.running && !celebrating}
              onDesk={(k) => { setCard(k); setModal("card"); }}
              onProp={(what) => {
                if (what === "shelf") setModal("games");
                else if (what === "board") openTab("board");
                else if (what === "sofa")
                  setToast("SENIOR DESIGNER - oh he doesn't work, he just sleeps there. Not sure if he works for us, but we don't pay him.");
                else setToast("The staff agree the producer is being unrealistic again.");
              }}
              cam={cam}
              onCam={setCam}
              board={<Easel st={st} w={128} h={80} onOpen={() => openTab("board")} />}
            >
              {/* furniture: inside the room, so it pans and zooms with it */}
              <StudioTV
                url={st?.playUrl}
                live={!!st?.running}
                device={dockDev}
                onDevice={setDockDev}
                rot={tvRot}
                onRot={() => setTvRot((v) => !v)}
                min={tvMin}
                onMin={() => setTvMin((v) => !v)}
                // 68 wide stood on its end, so the set clears the 72px margin
                // the desk block leaves at the narrowest room the stage allows
                w={120}
                h={68}
                right={2}
                bottom={26}
              />
            </Office>
            <Menu
              running={!!st?.running || starting}
              hasProject={!!pid}
              // playUrl is now only minted when index.html is really on disk,
              // so it IS the test. The old asset-row check disagreed with the
              // filesystem: a recorded "index.html" asset whose file never
              // landed lit PLAY up on a project with no game in it.
              hasGame={!!st?.playUrl}
              onTab={openTab}
              shippedProject={st?.project?.status === "shipped"}
              sound={sound}
              onSound={() => {
                setSfx(!sound);
                setSound(!sound);
              }}
              onNew={() => setModal("new")}
              onRun={startRun}
              onStop={stopRun}
              onOpen={setModal}
              title={st?.project?.title}
              points={tally(st?.assets ?? [])}
              progress={st?.tasks.length ? Math.round((doneTasks / st.tasks.length) * 100) : 0}
            />
            <Dialogue
              speaker={speaker}
              events={events}
              toast={toast}
              // the idle line is the only thing on screen before the first
              // event; telling someone to pitch a game they just pitched is
              // how a working studio reads as broken
              busy={
                starting
                  ? "Producer is reading the pitch"
                  : st?.running
                    ? `${(ROLE_TITLE[speaker] ?? "The studio")} is working`
                    : ""
              }
              onTell={
                pid
                  ? async (message) => {
                      const r = await fetch(`/api/projects/${pid}`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ action: "tell", message }),
                      }).then((x) => x.json());
                      if (r.error) setToast(r.error);
                    }
                  : undefined
              }
              idle={
                !pid
                  ? "Pick NEW GAME and pitch me something. I'll draw up the plan."
                  : st?.running || starting
                    ? "Reading your pitch - the board goes up in a moment..."
                    : "Board's ready. Press DEVELOP and I'll put the team on it."
              }
            />

            {modal === "new" && (
              <NewGame
                onClose={() => setModal(null)}
                // Greenlighting IS starting production. It used to only select
                // the project and wait for DEVELOP, so the studio sat there
                // while the producer's idle line told you to pitch a game you
                // had just pitched.
                onMade={(id) => {
                  setModal(null);
                  setPid(id);
                  loadProjects();
                  startRunFor(id);
                }}
              />
            )}
            {modal === "games" && (
              <Games
                onImport={() => setModal("import")}
                onDelete={(x) => setConfirmDel(x)}
                projects={projects}
                onPick={(id) => {
                  setModal(null);
                  setPid(id);
                }}
                onClose={() => setModal(null)}
                onOut={() =>
                  fetch("/api/auth", { method: "POST", body: JSON.stringify({ action: "logout" }) }).then(
                    () => {
                      setUser(null);
                      setPid(null);
                      setModal(null);
                    },
                  )
                }
              />
            )}
            {modal === "staff" && <Staff keys={keys} onClose={() => setModal(null)} onPick={(k) => { setCard(k); setModal("card"); }} />}
            {modal === "card" && (
              <StaffCard
                k={card}
                keys={keys}
                tools={tools[card] ?? []}
                tasks={st?.tasks ?? []}
                assets={st?.assets ?? []}
                onClose={() => setModal(null)}
              />
            )}
            {modal === "import" && (
              <Import
                onClose={() => setModal(null)}
                onMade={(id) => { setModal(null); setPid(id); loadProjects(); }}
              />
            )}
            {modal === "review" && st && <Review st={st} onClose={() => setModal(null)} />}
            {modal === "funds" && user && (
              <Panel
                title="STUDIO FUNDS"
                wide
                foot={<button className="btn" onClick={() => setModal(null)}>CLOSE</button>}
              >
                <div className="kv big">
                  <span>BALANCE</span>
                  <b>&yen;{user.credits}</b>
                </div>
                <div className="note">
                  Yugen (&yen;) is what the studio spends. You buy it once and it
                  is drawn down as the staff work - there is no subscription and
                  nothing expires.
                </div>

                <div className="hd2">TOP UP</div>
                <div className="buy">
                  {[[5, 500], [10, 1000], [25, 2750]].map(([usd, yug]) => (
                    <button
                      key={usd}
                      className="pack"
                      onClick={async () => {
                        const r = await fetch("/api/auth", {
                          method: "POST", headers: { "content-type": "application/json" },
                          body: JSON.stringify({ action: "topup", amount: yug }),
                        }).then((x) => x.json());
                        if (r.error) return setToast(r.error);
                        setUser((u) => (u ? { ...u, credits: r.credits } : u));
                        setToast(`Added ¥${yug}.`);
                      }}
                    >
                      <b>&yen;{yug}</b>
                      <span>${usd}</span>
                      {usd === 25 && <i>+10% free</i>}
                    </button>
                  ))}
                </div>

                <div className="hd2">WHAT THINGS COST</div>
                <div className="kv"><span>An image</span><b>&yen;4</b></div>
                <div className="kv"><span>A 3D mesh</span><b>&yen;25</b></div>
                <div className="kv"><span>A music track</span><b>&yen;12</b></div>
                <div className="kv"><span>A sound effect</span><b>&yen;3</b></div>
                <div className="kv"><span>A spoken line</span><b>&yen;5</b></div>
                <div className="kv"><span>A written file</span><b>&yen;1</b></div>
                <div className="note" style={{ marginTop: 6 }}>
                  A whole small game runs about &yen;60-120. Anything a provider
                  fails to deliver is refunded automatically, and a placeholder is
                  never billed as art.
                </div>
                <div className="note">
                  Self-hosted with your own API keys? Then this meter is only a
                  spending guard - top up freely, the real bills are your own.
                </div>
              </Panel>
            )}
            {confirmDel && (
              <Panel
                title="DELETE THIS GAME?"
                foot={
                  <>
                    <button className="btn grey" onClick={() => setConfirmDel(null)}>KEEP IT</button>
                    <button
                      className="btn"
                      onClick={async () => {
                        const gone = confirmDel.id;
                        setConfirmDel(null);
                        const r = await fetch(`/api/projects/${gone}`, { method: "DELETE" }).then((x) => x.json());
                        if (r.error) return setToast(r.error);
                        if (pid === gone) { setPid(null); setSt(null); setDocked(false); }
                        loadProjects();
                        setToast("Deleted.");
                      }}
                    >
                      DELETE
                    </button>
                  </>
                }
              >
                <div style={{ overflowWrap: "anywhere" }}>{confirmDel.title}</div>
                <div className="note" style={{ marginTop: 4 }}>
                  Its plan, its assets and its whole folder on disk go with it.
                  There is no undo. Export it first if you want to keep the game.
                </div>
              </Panel>
            )}
          </>
        )}
      </div>
      {/* the work panel lives beside the studio, not on top of it */}
      {docked && pid && st && (
        <WorkPanel
          width={dockW}
          tab={tab}
          onTab={setTab}
          onClose={() => setDocked(false)}
          pid={pid}
          st={st}
          device={dockDev}
          onDevice={setDockDev}
        />
      )}
    </div>
  );
}

/**
 * Scale the fixed 512x384 stage to the window.
 *
 * INTEGER STEPS ONLY. A fractional zoom puts every sprite edge and every glyph
 * stem on a half pixel, which is exactly what makes pixel art look like a
 * blurry web page instead of a game. Better to leave a black border than to
 * render at 1.8x.
 */
function useStageScale(reserved = 0) {
  useEffect(() => {
    const fit = () => {
      // the dock is real pixels off the side; the office scales into the rest
      const avail = Math.max(320, innerWidth - reserved);
      // whole-number zoom keeps pixels exact; the LOGICAL resolution then
      // stretches to whatever is left over, so the stage fills the window.
      //
      // The zoom is capped by STAGE_MIN_H, not by the old 352, because 352 was
      // a lie: the topbar (24) and the dialogue box (152) leave 176 logical
      // pixels of room, and the desk block runs to y=255. Every 16:9 window
      // therefore rendered the front row - MODELER, SOUND and CODER - entirely
      // below the floor, with only 8% of each desk on screen. Choosing z so the
      // stage is always at least STAGE_MIN_H tall is what puts them back.
      const z = Math.max(1, Math.floor(Math.min(avail / STAGE_MIN_W, innerHeight / STAGE_MIN_H)));
      const s = document.documentElement.style;
      s.setProperty("--z", String(z));
      const sw = Math.min(Math.floor(avail / z), STAGE_MAX_W);
      s.setProperty("--sw", `${sw}px`);
      // Never let the room stretch taller than it was drawn for - but never
      // shorter than its own furniture either, so the aspect clamp gets both a
      // floor and a ceiling. Without the floor a narrow-but-tall stage clamps
      // to sw/1.45 and loses the front row again; without the ceiling a wide
      // one fills the window and leaves 290px of bare floor under the desks.
      s.setProperty(
        "--sh",
        `${Math.min(
          Math.floor(innerHeight / z),
          Math.max(STAGE_MIN_H, Math.round(sw / 1.45)),
          STAGE_MAX_H,
        )}px`,
      );
    };
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [reserved]);
}

/**
 * The shortest stage the office actually fits in, in logical pixels:
 * 24 topbar + 152 dialogue + 256 of room (the desk block ends at y=255).
 * Anything less and furniture hangs off the bottom edge.
 */
const STAGE_MIN_H = 432;

/** ...and the tallest worth drawing: past this the office is bare floor. */
const STAGE_MAX_H = 480;

/**
 * The narrowest stage the office fits in: 128 of menu column plus 640 of room.
 * Scaling by 512 instead let the stage fall to 528 logical pixels with the work
 * panel open, leaving a 400px room - and the TV, placed against the right
 * margin, was then standing entirely outside it.
 *
 * 640 is the floor rather than something roomier because it is what keeps
 * 1280x720 and 1920x1080-with-the-panel-open at zoom 2 instead of dropping
 * them to 1. The props were made to fit the 87px margins a 512px room leaves
 * (see .sofa) rather than the stage being grown to fit the props.
 */
const STAGE_MIN_W = 640;

/**
 * ...and the widest worth drawing. The desk block is capped at 640, so past
 * this the room is just a long empty hall with the furniture pinned to walls
 * three hundred pixels away from anybody.
 */
const STAGE_MAX_W = 960;

/** A speech bubble is 16 characters wide. Say the verb, not the sentence. */
function bubbleText(e: Ev) {
  if (e.kind === "tool") return e.message.replace(/\(.*/, "") + "...";
  if (e.kind === "task_start") return "on it!";
  if (e.kind === "status") return "thinking...";
  if (e.kind === "warn" || e.kind === "error") return "stuck!";
  if (e.kind === "task_done") return "done!";
  if (e.kind === "review_ok") return "signed off!";
  if (e.kind === "review_reject") return "do it again";
  return e.message.split(/[.,;:]/)[0].slice(0, 16);
}

const tally = (assets: Asset[]) => {
  const t = { fun: 0, graphics: 0, sound: 0, tech: 0 };
  for (const a of assets) {
    const p = POINTS[a.kind];
    if (p) t[p.kind as keyof typeof t] += p.n;
  }
  return t;
};

/* -------------------------------------------------------------- top bar */

// the project title lives in the menu gauge, not up here - Press Start 2P is
// wide enough that four chips would run off the edge of the bar
function TopBar({ user, week, onFunds }: { user: User; week: number; onFunds: () => void }) {
  return (
    <div className="topbar">
      <span className="tb-box">{user.studio_name}</span>
      {/* funds are a button: running dry used to be a dead end with no door */}
      <button className="tb-box" onClick={onFunds} title="what credits are, and how to add more"
        style={{ color: user.credits <= 50 ? "var(--red)" : undefined }}>
        <span className="lb">FUNDS</span>
        <span className="v">&yen;{user.credits}</span>
      </button>
      <span className="grow" />
      <span className="tb-box">
        <span className="lb">Y1</span>M{Math.floor(week / 4) + 1} W{(week % 4) + 1}
      </span>
    </div>
  );
}

/* ---------------------------------------------------------- right menu */

function Menu(p: {
  running: boolean;
  hasProject: boolean;
  /** the coder delivered an index.html, so there is something to boot */
  hasGame: boolean;
  /** open the work panel on a tab */
  onTab: (t: Tab) => void;
  shippedProject: boolean;
  sound: boolean;
  onSound: () => void;
  onNew: () => void;
  onRun: () => void;
  onStop: () => void;
  onOpen: (m: Modal) => void;
  title?: string;
  points: { fun: number; graphics: number; sound: number; tech: number };
  progress: number;
}) {
  const bars: [string, number, string][] = [
    ["FUN", p.points.fun, "var(--blue)"],
    ["GRAPH", p.points.graphics, "var(--green)"],
    ["SOUND", p.points.sound, "var(--pink)"],
    ["TECH", p.points.tech, "var(--orange)"],
  ];
  return (
    <div className="menu">
      <div className="mbtns">
      <button className="mbtn go" onClick={p.onNew} disabled={p.running}>
        <span className="ic" style={{ background: "var(--red)" }} /> NEW GAME
      </button>
      {p.hasProject && !p.running && (
        <button className="mbtn go" onClick={p.onRun}>
          <span className="ic" style={{ background: "var(--green)" }} />
          {p.shippedProject ? "REMAKE" : "DEVELOP"}
        </button>
      )}
      {/* a run could previously only be waited out: a Meshy poll blocks up to
          five minutes per task with the button greyed out and no way to stop */}
      {p.hasProject && p.running && (
        <button className="mbtn stop" onClick={p.onStop}>
          <span className="ic" style={{ background: "var(--red)" }} /> STOP
        </button>
      )}
      {p.hasGame && (
        <button className="mbtn go" onClick={() => p.onTab("game")}>
          <span className="ic" style={{ background: "var(--gold)" }} /> PLAY
        </button>
      )}
      {p.hasProject && (
        <button className="mbtn" onClick={() => p.onTab("board")}>
          <span className="ic" style={{ background: "var(--navy)" }} /> BOARD
        </button>
      )}
      {p.hasProject && (
        <button className="mbtn" onClick={() => p.onTab("files")}>
          <span className="ic" style={{ background: "var(--cream-d)" }} /> FILES
        </button>
      )}
      <button className="mbtn" onClick={() => p.onOpen("staff")}>
        <span className="ic" style={{ background: "var(--blue)" }} /> STAFF
      </button>
      {p.hasProject && (
        <button className="mbtn" onClick={() => p.onTab("assets")}>
          <span className="ic" style={{ background: "var(--pink)" }} /> ASSETS
        </button>
      )}
      <button className="mbtn" onClick={() => p.onOpen("games")}>
        <span className="ic" style={{ background: "var(--orange)" }} /> GAMES
      </button>
      <button className="mbtn" onClick={p.onSound} aria-pressed={p.sound}>
        <span className="ic" style={{ background: p.sound ? "var(--green)" : "#8b8b96" }} />
        SOUND {p.sound ? "ON" : "OFF"}
      </button>
      </div>

      <div className="gauge">
        {p.title && <div className="gtitle">{p.title}</div>}
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span>BUILD</span>
          <span>{p.progress}%</span>
        </div>
        <div className="bar">
          <i style={{ width: `${p.progress}%`, background: "var(--gold)" }} />
        </div>
        {bars.map(([n, v, c]) => (
          <div key={n}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>{n}</span>
              <span>{v}</span>
            </div>
            <div className="bar">
              <i style={{ width: `${Math.min(100, v * 2)}%`, background: c }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------- dialogue box */

function Dialogue({ speaker, events, toast, idle, busy, onTell }: {
  speaker: DeskKey; events: Ev[]; toast: string; idle: string; busy?: string;
  /** talk back: null when there is no project to talk about */
  onTell?: (msg: string) => Promise<void>;
}) {
  const [say, setSay] = useState("");
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // keep real history: the box scrolls, so there is no reason to throw away
  // everything the studio just told you
  const last = events.slice(-60);
  // pin to the newest line unless the reader has scrolled up to look at history
  const pinned = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (pinned.current) box.current?.scrollTo({ top: 1e9 });
  }, [events.length]);
  return (
    <div className="dialog">
      <div className="drow">
      <div className="portrait">
        <Face k={speaker} size={32} />
      </div>
      <div className="lines" ref={box}>
        {last.length === 0 && (
          <div className="line">
            <span className="nm">PRODUCER: </span>
            <span className="tx">{idle}</span>
          </div>
        )}
        {/* the studio is never silently busy: while a model is mid-call this
            line sits under the log with a ticking ellipsis */}
        {last.map((e) => (
          <div className={`line ${e.kind}`} key={e.id}>
            <span className="nm">{e.agent.toUpperCase()}: </span>
            <span className="tx">{e.message}</span>
          </div>
        ))}
        {toast && <div className="line error">{toast}</div>}
        {/* not a .line - it would steal the last-of-type two-row clamp */}
        {busy && (
          <div className="line working">
            <span className="nm">{busy}</span>
            <span className="dots"><i>.</i><i>.</i><i>.</i></span>
          </div>
        )}
        <div className="caret">&#9660;</div>
      </div>
      </div>
      {/* You can answer. The producer reads it, replies, and puts whatever it
          calls for on the board - the studio was a vending machine before. */}
      {onTell && (
        <form
          className="tell"
          onSubmit={async (e) => {
            e.preventDefault();
            const m = say.trim();
            if (!m || sending) return;
            setSending(true);
            setSay("");
            await onTell(m);
            setSending(false);
          }}
        >
          <input
            className="inp"
            value={say}
            onChange={(e) => setSay(e.target.value)}
            placeholder={sending ? "the producer is thinking..." : "tell the producer something..."}
            disabled={sending}
          />
          <button className="btn" disabled={sending || !say.trim()}>SAY</button>
        </form>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- panels */

const KB = (n: number) => (n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${Math.round(n / 1024)}K` : `${(n / 1048576).toFixed(1)}M`);

/**
 * The studio's TV: the game, playing in the room.
 *
 * The screen is a fixed slot in the office; the game is laid out at a real
 * device resolution inside it and scaled down to fit, so switching device or
 * turning the set genuinely changes the viewport the game sees - it is not a
 * picture being stretched.
 */
function StudioTV({
  url, live, device, onDevice, rot, onRot, min, onMin, w, h, right, bottom,
}: {
  url: string | undefined; live?: boolean; device: DeviceId; onDevice: (d: DeviceId) => void;
  rot: boolean; onRot: () => void; min: boolean; onMin: () => void;
  /** panel size in landscape; the set is anchored by its BASE to the floor.
      Anchored from the RIGHT, not the left: the room is anywhere from 512 to
      1150 logical pixels wide depending on the window and whether the work
      panel is open, so the fixed `left: 404` put the set on top of the desks
      in a wide room and outside the wall entirely in a narrow one. */
  w: number; h: number; right: number; bottom: number;
}) {
  const [gen, setGen] = useState(0);
  const [frozen, setFrozen] = useState(url);
  useEffect(() => { if (url && !frozen) setFrozen(url); }, [url, frozen]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setGen((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [live]);

  const base = DEVICES.find((d) => d.id === device) ?? DEVICES[0];
  // DEVICES store portrait dimensions. `rot` means the set is stood on its end,
  // so it must hand the game a PORTRAIT viewport - this was inverted, which put
  // an 852x393 landscape picture inside a portrait frame and made the whole
  // device picker look like it did nothing.
  const vw = rot ? base.w : base.h;
  const vh = rot ? base.h : base.w;

  /* The SET turns, not just the picture. A phone held upright inside a
     landscape TV is 10% scale and unreadable; a TV stood on its end is the
     whole reason the screen and the stand are separate sprites. So in portrait
     the frame sprite is rotated 90 degrees and the glass is measured off the
     rotated frame - while the game inside stays upright, exactly like a real
     screen mounted the other way round. */
  const frameW = rot ? h : w;   // the box the set occupies in the room
  const frameH = rot ? w : h;
  const insetX = rot ? 0.078 : 0.0458;
  const insetY = rot ? 0.0458 : 0.078;
  const glassW = frameW * (rot ? 0.8298 : 0.9083);
  const glassH = frameH * (rot ? 0.9083 : 0.8298);
  const scale = Math.min(glassW / vw, glassH / vh);

  /* The stand's mounting bracket is the top 22.6% of its sprite (measured:
     48px of 212). It belongs BEHIND the panel, the way a real bracket bolts to
     the back of a screen - so the pole is drawn first, lifted by that much, and
     the panel paints over it. */
  const standW = Math.round(w * 0.30);
  const standH = Math.round(standW * (212 / 70));
  const bracket = Math.round(standH * 0.226);

  return (
    <div className="tv" style={{ right, bottom, width: frameW }}>
      {!min && (
        <div style={{ position: "relative", width: frameW, height: frameH + standH - bracket }}>
          {/* pole first, bracket tucked up behind the glass */}
          <div
            className="stand"
            style={{ top: frameH - bracket, width: standW, height: standH, zIndex: 0 }}
          />
          <div
            className="set"
            style={{
              position: "absolute", zIndex: 1,
              width: w, height: h,
              left: (frameW - w) / 2, top: (frameH - h) / 2,
              transform: rot ? "rotate(90deg)" : "none",
            }}
          />
          <div
            className="glass"
            style={{ zIndex: 2, left: frameW * insetX, top: frameH * insetY, width: glassW, height: glassH }}
          >
            {frozen ? (
              <iframe
                key={`${gen}-${device}-${rot}`}
                src={`${frozen}?v=${gen}`}
                title="the game"
                width={vw}
                height={vh}
                style={{
                  width: vw, height: vh,
                  // translate is in the parent's pixels, not the element's own
                  // scaled units - dividing by the scale threw it off the glass
                  transform: `translate(${(glassW - vw * scale) / 2}px, ${(glassH - vh * scale) / 2}px) scale(${scale})`,
                  transformOrigin: "top left",
                }}
                sandbox="allow-scripts allow-pointer-lock allow-orientation-lock allow-modals"
              />
            ) : (
              <div className="off">NO GAME YET<br />the coder writes index.html last</div>
            )}
          </div>
        </div>
      )}
      {/* Controls read as a label screwed to the set, not a toolbar floating
          over the room. They sit under the base, in the room's own type. */}
      <div className="tvplate outlined" style={{ top: -11 }}>
        <button onClick={onMin} title={min ? "switch the set on" : "switch the set off"}>
          {min ? "TV OFF" : "TV"}
        </button>
        {!min && (
          <>
            <button onClick={onRot} title="stand the set on its end">{rot ? "|" : "—"}</button>
            <button onClick={() => onDevice(nextDevice(device))} title="which device the game thinks it is">
              {base.label}
            </button>
            <button onClick={() => setGen((n) => n + 1)} title="reload the game">&#8635;</button>
          </>
        )}
      </div>
    </div>
  );
}

/** step through the device list without a dropdown in the middle of the room */
function nextDevice(cur: DeviceId): DeviceId {
  const i = DEVICES.findIndex((d) => d.id === cur);
  return DEVICES[(i + 1) % DEVICES.length].id;
}

/** The plan, on the whiteboard, in the room. Sized here, placed by the wall row. */
function Easel({ st, w, h, onOpen }: { st: State | null; w: number; h: number; onOpen: () => void }) {
  const tasks = st?.tasks ?? [];
  const done = tasks.filter((t) => t.status === "done").length;
  return (
    <button className="easel hot" style={{ width: w, height: h }} onClick={onOpen} title="open the full board">
      <div className="board">
        <div className="paper">
          {!tasks.length && <div className="l">NO PLAN YET</div>}
          {!!tasks.length && (
            <>
              <div className="l hd">
                <b>{st?.project?.title ?? "THE BOARD"}</b>
                <span>{done}/{tasks.length}</span>
              </div>
              {/* the whole board, on the board - zoom in to read it */}
              {tasks.map((t) => (
                <div
                  className={`l t-${t.status}`}
                  key={t.id}
                  title={t.review ? `PRODUCER: ${t.review}` : t.title}
                >
                  <i>{t.status === "done" ? "✓" : t.status === "blocked" ? "!" : t.status === "doing" ? "▸" : "·"}</i>
                  {t.title}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </button>
  );
}

/** folders that never belong in a game project */
const SKIP = new Set(["node_modules", ".git", ".next", "dist", "build", "out", ".cache", "vendor", "__pycache__", ".venv"]);

/** who is on screen, in words, for the live "…is working" line */
const ROLE_TITLE: Record<string, string> = {
  producer: "Producer", design: "Designer", art: "Pixel Artist",
  model3d: "3D Modeler", audio: "Sound Engineer", code: "Programmer",
};

type Tab = "game" | "board" | "files" | "assets";
const TABS: { id: Tab; label: string }[] = [
  { id: "game", label: "GAME" },
  { id: "board", label: "BOARD" },
  { id: "files", label: "FILES" },
  { id: "assets", label: "ASSETS" },
];

function Import({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const pick = useRef<HTMLInputElement>(null);

  /**
   * Pick the folder. Not type its absolute path - that was the old version and
   * it is not a thing anyone can do from memory. webkitdirectory gives every
   * file with its path inside the folder, which is exactly what the studio
   * stores, so the upload maps one-to-one onto the project folder.
   */
  const send = async (files: FileList) => {
    const list = [...files].filter((f) => {
      const rel = (f as any).webkitRelativePath || f.name;
      return !rel.split("/").some((seg: string) => SKIP.has(seg) || seg.startsWith("."));
    });
    if (!list.length) return setErr("That folder has nothing importable in it.");
    const root = ((list[0] as any).webkitRelativePath || "").split("/")[0] || "Imported project";

    const fd = new FormData();
    fd.append("title", root);
    for (const f of list) fd.append((f as any).webkitRelativePath || f.name, f);

    setErr("");
    setBusy(`Copying ${list.length} file${list.length === 1 ? "" : "s"}...`);
    try {
      // a request with no ceiling is how the old dialog sat on "COPYING..."
      // for ever when anything went wrong
      const r = await fetch("/api/projects/import", {
        method: "POST",
        body: fd,
        signal: AbortSignal.timeout(120_000),
      });
      const j = await r.json().catch(() => ({ error: `server said ${r.status}` }));
      setBusy("");
      j.id ? onMade(j.id) : setErr(j.error ?? "could not import that");
    } catch (e) {
      setBusy("");
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Panel
      title="IMPORT A PROJECT"
      wide
      foot={
        <>
          <button className="btn grey" onClick={onClose}>CANCEL</button>
          <button className="btn" disabled={!!busy} onClick={() => pick.current?.click()}>
            {busy ? "COPYING..." : "CHOOSE FOLDER"}
          </button>
        </>
      }
    >
      <div style={{ marginBottom: 5 }}>PICK A GAME FOLDER</div>
      <input
        ref={pick}
        type="file"
        // @ts-expect-error - directory picking is not in the DOM types
        webkitdirectory=""
        directory=""
        multiple
        style={{ display: "none" }}
        onChange={(e) => e.target.files && send(e.target.files)}
      />
      <div className="note">
        Choose the folder your game lives in. It is copied into the studio, so
        the original is untouched. node_modules, .git and build output are left
        behind. After that the staff can read, edit and extend it like anything
        they made themselves.
      </div>
      {busy && <div className="note" style={{ marginTop: 5 }}>{busy}</div>}
      {err && <div className="warnbox">{err}</div>}
    </Panel>
  );
}
function WorkPanel(p: {
  width: number;
  tab: Tab;
  onTab: (t: Tab) => void;
  onClose: () => void;
  pid: string;
  st: State;
  device: DeviceId;
  onDevice: (d: DeviceId) => void;
}) {
  const { st } = p;
  return (
    <div className="dock" style={{ width: p.width }}>
      <div className="dhead">
        <span className="t">{st.project?.title || "PROJECT"}</span>
        <button className="dbtn" onClick={p.onClose} title="close the panel">X</button>
      </div>
      <div className="wp">
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={`tab ${p.tab === t.id ? "on" : ""}`} onClick={() => p.onTab(t.id)}>
              {t.label}
              {/* badge the ASSETS tab with the asset count. It used to hang off
                  FILES, which counts something else entirely - the folder has
                  files the studio never registered as assets, and assets whose
                  file never landed. */}
              {t.id === "assets" && st.assets?.length ? ` ${st.assets.length}` : ""}
            </button>
          ))}
        </div>
        {p.tab === "game" &&
          (st.playUrl ? (
            <GameDock url={st.playUrl} device={p.device} onDevice={p.onDevice} live={!!st.running} width={p.width} />
          ) : (
            <div className="wbody"><div className="note">No index.html yet - the coder writes it last.</div></div>
          ))}
        {p.tab === "board" && <BoardTab st={st} pid={p.pid} />}
        {p.tab === "files" && <FilesTab pid={p.pid} />}
        {p.tab === "assets" && <AssetsTab assets={st.assets ?? []} />}
      </div>
    </div>
  );
}

/** The project folder, in the panel instead of a modal. */
/** flat paths -> a tree, the way an editor shows a project */
type FNode = { name: string; path: string; bytes?: number; kids?: FNode[] };
function toTree(files: { path: string; bytes: number }[]): FNode[] {
  const root: FNode[] = [];
  for (const f of files) {
    const parts = f.path.split("/");
    let level = root;
    parts.forEach((name, i) => {
      const leaf = i === parts.length - 1;
      const here = parts.slice(0, i + 1).join("/");
      let node = level.find((n) => n.name === name && !!n.kids === !leaf);
      if (!node) {
        node = leaf ? { name, path: here, bytes: f.bytes } : { name, path: here, kids: [] };
        level.push(node);
      }
      if (!leaf) level = node.kids!;
    });
  }
  const sort = (ns: FNode[]): FNode[] =>
    ns
      .sort((a, b) => (b.kids ? 1 : 0) - (a.kids ? 1 : 0) || a.name.localeCompare(b.name))
      .map((n) => (n.kids ? { ...n, kids: sort(n.kids) } : n));
  return sort(root);
}

function FilesTab({ pid }: { pid: string }) {
  const [d, setD] = useState<{ files: { path: string; bytes: number }[]; total: number; dir: string; readUrl: string } | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [making, setMaking] = useState<null | "file" | "folder">(null);
  const [name, setName] = useState("");

  const load = useCallback(() => {
    setErr("");
    fetch(`/api/projects/${pid}/files`)
      .then(async (r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json(); })
      .then(setD)
      .catch((e) => setErr(String(e.message || e)));
  }, [pid]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!sel || !d) return;
    if (!/\.(js|html|css|json|md|txt|svg)$/i.test(sel)) return setText("");
    fetch(d.readUrl + sel).then((r) => r.text()).then((t) => setText(t.slice(0, 8000)));
  }, [sel, d]);

  const create = async () => {
    const p = name.trim();
    if (!p) return;
    const r = await fetch(`/api/projects/${pid}/files/new`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: p, folder: making === "folder" }),
    }).then((x) => x.json());
    setMaking(null); setName("");
    if (r.error) return setErr(r.error);
    load();
    if (!r.folder) setSel(p);
  };

  const row = (n: FNode, depth: number): React.ReactNode => {
    if (n.kids) {
      const closed = shut[n.path];
      return (
        <div key={n.path}>
          <button className="opt dir" style={{ paddingLeft: 6 + depth * 12 }} onClick={() => setShut((v) => ({ ...v, [n.path]: !closed }))}>
            {closed ? "\u25b8" : "\u25be"} {n.name}/
          </button>
          {!closed && n.kids.map((k) => row(k, depth + 1))}
        </div>
      );
    }
    return (
      <button
        key={n.path}
        className={`opt ${sel === n.path ? "sel" : ""}`}
        style={{ paddingLeft: 6 + depth * 12 }}
        onClick={() => setSel(n.path)}
      >
        {n.name} <span className="note">{KB(n.bytes ?? 0)}</span>
      </button>
    );
  };

  const isImg = sel && /\.(png|jpe?g|gif|webp|svg)$/i.test(sel);
  const isSnd = sel && /\.(mp3|wav|ogg)$/i.test(sel);
  // the preview renders under the whole tree, so on a 39-file project clicking
  // a file appeared to do nothing - the thing you asked for was 600px below
  const peek = useRef<HTMLDivElement>(null);
  useEffect(() => { if (sel) peek.current?.scrollIntoView({ block: "nearest" }); }, [sel, text]);
  return (
    <>
      <div className="wbody">
        {err && <div className="note" style={{ color: "var(--red)" }}>{err}</div>}
        {!d && !err && <div className="note">Reading the folder...</div>}
        {d && (
          <>
            <div className="note" style={{ wordBreak: "break-all", marginBottom: 6 }}>{d.dir}</div>
            {!d.files.length && <div className="note">Empty. Add a file to start.</div>}
            {toTree(d.files).map((n) => row(n, 0))}
            {making && (
              <div className="row" style={{ marginTop: 6, gap: 4 }}>
                <input
                  className="inp" autoFocus value={name}
                  placeholder={making === "folder" ? "js/levels" : "js/levels/level1.json"}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") create(); if (e.key === "Escape") setMaking(null); }}
                />
                <button className="dbtn" onClick={create}>ADD</button>
              </div>
            )}
            {sel && (
              <div ref={peek} style={{ marginTop: 8, borderTop: "2px solid var(--black)", paddingTop: 8 }}>
                <div style={{ marginBottom: 4 }}>{sel}</div>
                {isImg && <img src={d.readUrl + sel} alt={sel} style={{ maxWidth: "100%", imageRendering: "pixelated", background: "#222" }} />}
                {isSnd && <audio src={d.readUrl + sel} controls style={{ width: "100%" }} />}
                {!isImg && !isSnd && <pre style={{ whiteSpace: "pre-wrap", margin: 0, fontSize: 11, lineHeight: 1.5 }}>{text || "(binary)"}</pre>}
              </div>
            )}
          </>
        )}
      </div>
      <div className="wact">
        <button className="dbtn" onClick={() => { setMaking("file"); setName(""); }}>NEW FILE</button>
        <button className="dbtn" onClick={() => { setMaking("folder"); setName(""); }}>NEW FOLDER</button>
        <button className="dbtn" onClick={load}>REFRESH</button>
        <a className="dbtn" href={`/api/projects/${pid}/export`} style={{ textDecoration: "none" }}>.ZIP</a>
      </div>
    </>
  );
}

/** The plan, as it is actually going. */
function BoardTab({ st, pid }: { st: State; pid: string }) {
  const plan = st.project?.plan;
  const tasks = st.tasks ?? [];
  const [msg, setMsg] = useState("");
  // one task back on the board, rather than paying to re-run the whole project
  const retry = async (taskId: string) => {
    setMsg("");
    const r = await fetch(`/api/projects/${pid}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "retry", taskId }),
    }).then((x) => x.json());
    setMsg(r.error ?? "Back on the board.");
  };
  return (
    <div className="wbody">
      {!plan && <div className="note">Nothing on the board yet. Pitch a game.</div>}
      {plan && (
        <>
          <div style={{ marginBottom: 6 }}>{plan.logline}</div>
          {tasks.map((t) => {
            const mk = TASK_MARK[t.status] ?? TASK_MARK.todo;
            return (
              <div className="trow" key={t.id}>
                <div className="row">
                  <span className="tmark" style={{ color: mk.c }}>{mk.m}</span>
                  <span className="tag">{t.role}</span>
                  <span style={{ flex: 1 }}>{t.title}</span>
                  {t.credits_spent > 0 && <span className="note">¥{t.credits_spent}</span>}
                  {t.status === "blocked" && !st.running && (
                    <button className="dbtn" onClick={() => retry(t.id)}>RETRY</button>
                  )}
                </div>
                {t.review && <div className="tverdict">PRODUCER: {t.review}</div>}
              </div>
            );
          })}
          {msg && <div className="note" style={{ marginTop: 6, color: "var(--navy)" }}>{msg}</div>}
          <div className="note" style={{ marginTop: 8 }}>ART: {plan.art_direction}</div>
          <div className="note">AUDIO: {plan.audio_direction}</div>
        </>
      )}
    </div>
  );
}

/** Everything the studio made, with a preview. */
function AssetsTab({ assets }: { assets: Asset[] }) {
  const [sel, setSel] = useState<Asset | null>(null);
  // same reason as FilesTab: the preview sits below every row in the list
  const peek = useRef<HTMLDivElement>(null);
  useEffect(() => { if (sel) peek.current?.scrollIntoView({ block: "nearest" }); }, [sel]);
  if (!assets.length) return <div className="wbody"><div className="note">Nothing made yet.</div></div>;
  return (
    <>
      <div className="wbody">
        {assets.map((a) => (
          <button key={a.id} className={`opt ${sel?.id === a.id ? "sel" : ""}`} onClick={() => setSel(a)}>
            <span className="tag" style={{ marginRight: 6 }}>{a.kind}</span>
            {a.name}
          </button>
        ))}
        {sel && (
          <div ref={peek} style={{ marginTop: 8, borderTop: "2px solid var(--black)", paddingTop: 8 }}>
            <div style={{ marginBottom: 4 }}>{sel.name}</div>
            {/\.(png|jpe?g|gif|webp|svg)$/i.test(sel.file ?? "") && (
              <img src={`/api/assets/${sel.id}`} alt={sel.name} style={{ maxWidth: "100%", imageRendering: "pixelated", background: "#222" }} />
            )}
            {/\.(mp3|wav|ogg)$/i.test(sel.file ?? "") && <audio src={`/api/assets/${sel.id}`} controls style={{ width: "100%" }} />}
            <a className="dbtn" href={`/api/assets/${sel.id}`} target="_blank" rel="noreferrer"
               style={{ display: "inline-block", marginTop: 6, textDecoration: "none" }}>OPEN</a>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * Real handsets, at their real CSS viewport sizes, with the hardware details
 * that make each one recognisable: the Dynamic Island, a punch-hole camera, an
 * SE's forehead-and-chin bezels, an iPad's slim uniform frame.
 *
 * px/py mirror each shell's frame thickness in CSS - transform: scale() does
 * not change layout size, so the wrapper needs the bezel's real footprint or
 * centring maths uses the unscaled width and shoves landscape off the edge.
 */
const DEVICES = [
  { id: "iphone15", label: "iPHONE 15 PRO", w: 393, h: 852, shell: "ios", cam: "island", r: 46, px: 20, py: 20 },
  { id: "iphonese", label: "iPHONE SE", w: 375, h: 667, shell: "ios", cam: "bezel", r: 16, px: 20, py: 76 },
  { id: "pixel8", label: "PIXEL 8", w: 412, h: 915, shell: "android", cam: "punch", r: 38, px: 20, py: 20 },
  { id: "galaxy", label: "GALAXY S24", w: 360, h: 780, shell: "android", cam: "punch", r: 34, px: 18, py: 18 },
  { id: "ipad", label: "iPAD AIR", w: 820, h: 1180, shell: "tablet", cam: "dot", r: 26, px: 32, py: 32 },
  { id: "desktop", label: "DESKTOP", w: 1280, h: 800, shell: "browser", cam: "none", r: 8, px: 8, py: 26 },
] as const;
type DeviceId = (typeof DEVICES)[number]["id"];

/**
 * The game, docked to the side of the studio and left there.
 *
 * It was a modal inside the pixel stage: 376x204, on top of the office, gone
 * the moment you touched anything else. You cannot judge a game through a
 * letterbox you have to keep reopening.
 */
function GameDock({
  url, width, device, onDevice, live,
}: {
  url: string; width: number; device: DeviceId; onDevice: (d: DeviceId) => void; live?: boolean;
}) {
  const [gen, setGen] = useState(0);
  const [rot, setRot] = useState(false); // landscape is a rotation, not a second device
  const [frozen] = useState(url); // never let a poll navigate a running game
  const [vh, setVh] = useState(typeof window === "undefined" ? 800 : window.innerHeight);
  useEffect(() => {
    const f = () => setVh(window.innerHeight);
    addEventListener("resize", f);
    return () => removeEventListener("resize", f);
  }, []);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setGen((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [live]);

  const base = DEVICES.find((d) => d.id === device) ?? DEVICES[0];
  const dev = rot
    ? { ...base, w: base.h, h: base.w, px: base.py, py: base.px }
    : base;
  const shellW = dev.w + dev.px;
  const shellH = dev.h + dev.py;
  // shrink the whole shell to fit the dock, never enlarge past 1:1
  const scale = Math.min(1, (width - 30) / shellW, (vh - 150) / shellH);

  return (
    <>
      <div className="dbar">
        {DEVICES.map((d) => (
          <button key={d.id} className={`dbtn ${d.id === device ? "on" : ""}`} onClick={() => onDevice(d.id)}>
            {d.label}
          </button>
        ))}
        {/* labelled with the ACTION, not the current state - a toggle that
            reads "PORTRAIT" while it is in portrait tells you nothing */}
        <button className={`dbtn ${rot ? "on" : ""}`} onClick={() => setRot((v) => !v)} title="rotate the device">
          ROTATE
        </button>
        <button className="dbtn" onClick={() => setGen((n) => n + 1)}>RELOAD</button>
      </div>
      <div className="dstage">
        {/* the shell scales as one block so the bezel stays in proportion; the
            wrapper carries the SCALED footprint so centring is honest */}
        <div style={{ width: shellW * scale, height: shellH * scale, position: "relative" }}>
          <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", position: "absolute", left: 0, top: 0 }}>
          <div
            className={`dev ${dev.shell}`}
            style={{ borderRadius: dev.r + 8, padding: `${dev.py / 2}px ${dev.px / 2}px` }}
          >
            {dev.cam === "island" && <i className={`cam island ${rot ? "rot" : ""}`} />}
            {dev.cam === "punch" && <i className={`cam punch ${rot ? "rot" : ""}`} />}
            {dev.cam === "dot" && <i className={`cam dot ${rot ? "rot" : ""}`} />}
            {dev.shell !== "browser" && dev.shell !== "tablet" && <i className={`pwr ${rot ? "rot" : ""}`} />}
            <div className="screen" style={{ width: dev.w, height: dev.h, borderRadius: dev.r }}>
              <iframe
                key={`${gen}-${dev.id}`}
                src={`${frozen}?v=${gen}`}
                title="game"
                width={dev.w}
                height={dev.h}
                sandbox="allow-scripts allow-pointer-lock allow-orientation-lock allow-modals"
              />
            </div>
            {dev.shell === "ios" && base.cam === "island" && <i className={`homebar ${rot ? "rot" : ""}`} />}
          </div>
          </div>
        </div>
      </div>
      <div className="dfoot">
        {base.label} &middot; {dev.w}x{dev.h} &middot; {Math.round(scale * 100)}%
        {live ? " · reloading as the staff work" : ""}
      </div>
    </>
  );
}

function Panel(p: { title: string; children: React.ReactNode; foot?: React.ReactNode; wide?: boolean }) {
  return (
    <div className="veil">
      <div className={`panel ${p.wide ? "wide" : ""}`}>
        <div className="head">
          <span>{p.title}</span>
        </div>
        <div className="body">{p.children}</div>
        {p.foot && <div className="foot">{p.foot}</div>}
      </div>
    </div>
  );
}

function NewGame({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const [pitch, setPitch] = useState("");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setBusy(true);
    setErr("");
    const r = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // blank = the producer's call. The API no longer invents an "Action"
      // default and the planner is told to choose.
      body: JSON.stringify({ pitch, artStyle: notes, genre: "", platform: "" }),
    }).then((x) => x.json());
    setBusy(false);
    r.id ? onMade(r.id) : setErr(r.error ?? "the board said no");
  };

  return (
    <Panel
      title="NEW GAME"
      wide
      foot={
        <>
          <button className="btn grey" onClick={onClose}>CANCEL</button>
          <button className="btn" disabled={busy || pitch.trim().length < 12} onClick={go}>
            {busy ? "PITCHING..." : "MAKE IT"}
          </button>
        </>
      }
    >
      <div style={{ marginBottom: 4 }}>WHAT DO YOU WANT TO PLAY?</div>
      <textarea
        className="inp"
        rows={5}
        placeholder={"A neon courier sprints across the rooftops of a drowned city, one button, gets faster until you die."}
        value={pitch}
        onChange={(e) => setPitch(e.target.value)}
      />
      <div style={{ marginTop: 6, marginBottom: 4 }}>ANYTHING ELSE? (OPTIONAL)</div>
      <input
        className="inp"
        placeholder="hand-drawn, no text, must work one-handed..."
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && pitch.trim().length >= 12 && go()}
      />
      <div className="note" style={{ marginTop: 5 }}>
        Style, mood, controls, references - whatever matters. Leave it blank and
        the producer decides. Everything here runs in a browser, so it is a
        desktop game and a phone game at the same time.
      </div>
      {err && <div className="warnbox">{err}</div>}
    </Panel>
  );
}

/* ---- staff roster doubles as the API-key status board ---- */

function Staff({ keys, onClose, onPick }: { keys: Record<string, boolean>; onClose: () => void; onPick: (k: DeskKey) => void }) {

  const need: Record<DeskKey, string> = {

    producer: "planner",

    design: "executor",

    art: "image",

    model3d: "meshy",

    audio: "audio",

    code: "executor",

  };

  return (

    <Panel title="STAFF" foot={<button className="btn" onClick={onClose}>OK</button>}>

      {DESKS.map((d) => {

        const live = keys[need[d.key]];

        return (

          <button className="row opt" key={d.key} style={{ marginBottom: 3 }} onClick={() => onPick(d.key)}>

            <Face k={d.key} />

            <span style={{ width: 64 }}>{d.name}</span>

            <span style={{ width: 96, color: "#6b6350" }}>{d.model}</span>

            <span className={`tag ${live ? "shipped" : "failed"}`}>{live ? "AT DESK" : "OFF SICK"}</span>

          </button>

        );

      })}

      <div className="note" style={{ marginTop: 4 }}>

        OFF SICK = no API key for that provider. The studio still ships; that desk hands back a note

        instead of an asset. Add keys in .env.local.

      </div>

    </Panel>

  );

}


/* ---- staff card: opened by clicking a worker in the office ---- */

const NEEDS: Record<DeskKey, string> = {

  producer: "planner", design: "executor", art: "image",

  model3d: "meshy", audio: "audio", code: "executor",

};

const ROLE_OF: Record<DeskKey, string> = {

  producer: "producer", design: "design", art: "art",

  model3d: "model3d", audio: "audio", code: "code",

};



function StaffCard(p: {

  k: DeskKey;

  keys: Record<string, boolean>;

  tools: { name: string; credits: number; what: string }[];

  tasks: Task[];

  assets: Asset[];

  onClose: () => void;

}) {

  const d = DESKS.find((x) => x.key === p.k)!;

  const live = p.keys[NEEDS[p.k]];

  const mine = p.tasks.filter((t) => t.role === ROLE_OF[p.k]);

  const ids = new Set(mine.map((t) => t.id));

  const made = p.assets.filter((a: any) => ids.has(a.task_id));

  const spent = mine.reduce((n, t) => n + t.credits_spent, 0);

  const last = mine.filter((t) => t.result).slice(-1)[0];



  return (

    <Panel

      title={d.name}

      wide

      foot={<button className="btn" onClick={p.onClose}>OK</button>}

    >

      <div className="row" style={{ marginBottom: 5 }}>

        <Face k={p.k} size={32} />

        <div>

          <div>{d.model}</div>

          <div className="note">{p.k === "producer" ? "plans, never executes" : "executes, one task at a time"}</div>

        </div>

        <span className="grow" />

        <span className={`tag ${live ? "shipped" : "failed"}`}>{live ? "AT DESK" : "OFF SICK"}</span>

      </div>



      <div className="row" style={{ gap: 10, marginBottom: 5 }}>

        <span>TASKS {mine.filter((t) => t.status === "done").length}/{mine.length}</span>

        <span>MADE {made.length}</span>

        <span>SPENT &yen;{spent}</span>

      </div>



      {last?.result && <div className="note" style={{ marginBottom: 5 }}>&ldquo;{last.result}&rdquo;</div>}

      {!live && (

        <div className="warnbox">No API key for this desk, so it hands back a note instead of an asset.</div>

      )}



      <div style={{ marginTop: 6, marginBottom: 2 }}>TOOLS</div>

      {p.tools.map((t) => (

        // name and price on one line, the blurb full-width beneath: a

        // three-column row squeezes "generate_image" into its price

        <div key={t.name} style={{ marginBottom: 5 }}>

          <div className="row" style={{ justifyContent: "space-between" }}>

            <span>{t.name}</span>

            <span style={{ color: "#6b6350" }}>{t.credits ? `${t.credits}cr` : "free"}</span>

          </div>

          <div className="note">{t.what}</div>

        </div>

      ))}

    </Panel>

  );

}


/**

 * The whiteboard. It used to list the plan's task titles and nothing else,

 * which answered no question anyone actually has - the one thing you want off

 * this board is who is working on what, and what the producer said about it.

 * So it reads the live tasks table, not the frozen plan.

 */

const TASK_MARK: Record<string, { m: string; c: string }> = {

  done: { m: "OK", c: "var(--green)" },

  doing: { m: "..", c: "var(--gold)" },

  blocked: { m: "!!", c: "var(--red)" },

  todo: { m: "--", c: "#8b8b96" },

};



/* ---- asset inventory ---- */

/* ---- back catalogue ---- */
function Games(p: { projects: any[]; onPick: (id: string) => void; onClose: () => void; onOut: () => void; onImport: () => void; onDelete: (x: any) => void }) {
  return (
    <Panel
      title="BACK CATALOGUE"
      foot={
        <>
          <button className="btn grey" onClick={p.onOut}>QUIT STUDIO</button>
          <button className="btn grey" onClick={p.onImport}>IMPORT</button>
          <button className="btn" onClick={p.onClose}>CLOSE</button>
        </>
      }
    >
      {p.projects.length === 0 && <div className="note">No releases yet.</div>}
      {p.projects.map((x) => (
        <div key={x.id} className="row" style={{ gap: 2 }}>
          <button className="opt" style={{ flex: 1 }} onClick={() => p.onPick(x.id)}>
            <span className={`tag ${x.status}`}>{x.status}</span> {x.title}
          </button>
          {/* projects pile up; deleting one was a database edit until now */}
          <button
            className="btn grey"
            title={`delete ${x.title}`}
            style={{ flex: "none", padding: "0 5px" }}
            onClick={() => p.onDelete(x)}
          >
            X
          </button>
        </div>
      ))}
    </Panel>
  );
}

/* ---- release day: four critics score the game ---- */
const CRITICS: { name: string; face: DeskKey }[] = [
  { name: "TOMO", face: "producer" },
  { name: "RIN", face: "design" },
  { name: "KENJI", face: "audio" },
  { name: "MAYU", face: "art" },
];

function Review({ st, onClose }: { st: State; onClose: () => void }) {
  const c = (k: string) => st.assets.filter((a) => a.kind === k).length;
  const curve = (n: number) => Math.max(1, Math.min(10, Math.round(2 + n * 1.6)));
  const scores = [
    curve(c("doc")),
    curve(c("art") + c("model3d") * 2),
    curve(c("music") + c("sfx") + c("voice")),
    curve(c("code")),
  ];
  const total = scores.reduce((a, b) => a + b, 0);
  const verdict =
    total >= 32 ? "A HALL OF FAME HIT!" : total >= 24 ? "Solid. The fans are happy." : total >= 14 ? "It shipped. That counts." : "Back to the drawing board.";
  const sales = Math.round(total * total * 340);

  return (
    <Panel title="RELEASE DAY" wide foot={<button className="btn" onClick={onClose}>OK</button>}>
      <div style={{ textAlign: "center", marginBottom: 5 }}>{st.project?.title}</div>
      <div className="critics">
        {CRITICS.map((cr, i) => (
          <div className="critic" key={cr.name}>
            <Face k={cr.face} size={24} />
            <div style={{ fontSize: 7 }}>{cr.name}</div>
            <div className="sc">{scores[i]}</div>
          </div>
        ))}
      </div>
      <div className="total">
        TOTAL <span className="big">{total}</span> / 40
      </div>
      <div className="verdict">{verdict}</div>
      <div className="note" style={{ textAlign: "center", marginTop: 4 }}>
        {sales.toLocaleString()} copies sold &middot; {st.assets.length} assets made &middot; &yen;
        {st.tasks.reduce((a, t) => a + t.credits_spent, 0)} spent
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------- title screen */

function Title(p: {
  onIn: (u: User) => void;
  modal: Modal;
  setModal: (m: Modal) => void;
  keys: Record<string, boolean>;
}) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [f, setF] = useState({ email: "", password: "", studio: "" });
  const [err, setErr] = useState("");
  const go = async () => {
    setErr("");
    const r = await fetch("/api/auth", { method: "POST", body: JSON.stringify({ action: mode, ...f }) }).then((x) =>
      x.json(),
    );
    r.ok ? p.onIn(r.user) : setErr(r.error);
  };
  // uneven widths and heights - equal bars read as a chart, not a city
  const buildings: [number, number, number][] = [
    [0, 34, 46], [30, 26, 68], [52, 40, 38], [88, 30, 84], [114, 34, 54],
    [144, 44, 92], [184, 28, 44], [208, 38, 72], [242, 32, 58], [270, 46, 88],
    [312, 30, 40], [338, 36, 66], [370, 26, 50], [392, 42, 78], [430, 30, 46],
    [456, 34, 62], [486, 26, 36],
  ];

  return (
    <div className="title">
      <div className="skyline">
        {/* laid out as percentages of 512 so the skyline spans any resolution */}
        {buildings.map(([x, w, h], i) => (
          <i key={i} style={{ left: `${(x / 512) * 100}%`, width: `${(w / 512) * 100}%`, height: h }} />
        ))}
      </div>
      <div className="street" />
      <div className="logo">THE GAME ENGINE</div>
      <div className="logo-sub">AI STUDIO SIMULATOR</div>
      <div style={{ marginTop: 22, display: "flex", flexDirection: "column", gap: 4, width: 150, zIndex: 1 }}>
        <button
          className="mbtn go"
          onClick={() => {
            setMode("signup");
            p.setModal("auth");
          }}
        >
          <span className="ic" style={{ background: "var(--red)" }} /> NEW STUDIO
        </button>
        <button
          className="mbtn"
          onClick={() => {
            setMode("login");
            p.setModal("auth");
          }}
        >
          <span className="ic" style={{ background: "var(--blue)" }} /> CONTINUE
        </button>
      </div>

      {p.modal === "auth" && (
        <Panel
          title={mode === "signup" ? "FOUND A STUDIO" : "CONTINUE"}
          foot={
            <>
              <button className="btn grey" onClick={() => p.setModal(null)}>BACK</button>
              <button className="btn" onClick={go}>{mode === "signup" ? "OPEN UP" : "SIGN IN"}</button>
            </>
          }
        >
          {mode === "signup" && (
            <>
              <label className="lbl">STUDIO NAME</label>
              <input className="inp" placeholder="Bitwise Softworks" value={f.studio} onChange={(e) => setF({ ...f, studio: e.target.value })} />
            </>
          )}
          <label className="lbl">EMAIL</label>
          <input className="inp" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <label className="lbl">PASSWORD (8+)</label>
          <input className="inp" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} onKeyDown={(e) => e.key === "Enter" && go()} />
          {err && <div className="warnbox">{err}</div>}
          <div className="note" style={{ marginTop: 5 }}>
            Staff show up for work only if their provider has an API key. Missing keys are survivable -
            check STAFF once you are inside.
          </div>
        </Panel>
      )}
    </div>
  );
}
