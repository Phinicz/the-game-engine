"use client";

/* The studio floor, top-down, six desks.
   Art lives in public/sprites/*.png. Rebuild it from the source renders with
     node scripts/art.mjs "<folder of source jpegs>" --sheet
   staff.png = six 32x32 seated frames, faces.png = six 16x16 portraits, both
   in DESKS order below. */

export type DeskKey = "producer" | "design" | "art" | "model3d" | "audio" | "code";

export const DESKS: { key: DeskKey; name: string; model: string }[] = [
  { key: "producer", name: "PRODUCER", model: "Opus 5" },
  { key: "design", name: "DESIGNER", model: "flash" },
  { key: "art", name: "ARTIST", model: "flash+img" },
  { key: "model3d", name: "MODELER", model: "flash+meshy" },
  { key: "audio", name: "SOUND", model: "flash+11l" },
  { key: "code", name: "CODER", model: "flash" },
];

const indexOf = (k: DeskKey) => DESKS.findIndex((d) => d.key === k);

/** 16x16 portrait cut out of faces.png - dialogue box, staff list, critics */
export function Face({ k, size = 16 }: { k: DeskKey; size?: number }) {
  const s = size / 16;
  return (
    <span
      className="face"
      style={{
        width: size,
        height: size,
        backgroundSize: `${96 * s}px ${16 * s}px`,
        backgroundPosition: `${-indexOf(k) * 16 * s}px 0`,
      }}
    />
  );
}

export type Pop = { id: number; desk: DeskKey; kind: string; n: number };
export type DeskView = { text?: string; working?: boolean; stuck?: boolean };

const CONFETTI = ["#f5c542", "#e87ab0", "#4fb04f", "#4a7fd4", "#e8963c", "#d94a4a"];
/** station is 56px wide; three columns spread across .desks */
// third column leaves room for the front row's half-tile step, or it
// overflows the block and gets clipped by the room edge
// station is 86px wide; the third column also leaves room for the front
// row's 40px iso step, or it overflows and gets clipped by the room edge
const COL = ["0px", "calc(50% - 43px)", "calc(100% - 126px)"];
/** the front row steps half a tile right and one tile down - the iso stagger */
const ROW = [0, 88];
const ROW_X = [0, 40];

export function Office({
  views,
  pops,
  party,
  idle,
  onDesk,
  onProp,
}: {
  views: Partial<Record<DeskKey, DeskView>>;
  pops: Pop[];
  /** a game just shipped - everyone downs tools and celebrates */
  party?: boolean;
  /** no project running - the office dozes */
  idle?: boolean;
  /** click a worker to open their staff card */
  onDesk?: (k: DeskKey) => void;
  /** the furniture is navigation too: shelf -> catalogue, board -> the plan */
  onProp?: (what: "shelf" | "board" | "cooler" | "sofa") => void;
}) {
  return (
    <div className={`room ${party ? "party" : ""}`}>
      {party && (
        <div className="confetti">
          {Array.from({ length: 24 }, (_, i) => (
            <i
              key={i}
              style={{
                left: `${(i * 37) % 100}%`,
                background: CONFETTI[i % CONFETTI.length],
                animationDelay: `${(i % 8) * 0.28}s`,
                animationDuration: `${2 + (i % 4) * 0.35}s`,
              }}
            />
          ))}
        </div>
      )}
      {/* wall decor is a flex row so it spreads evenly however wide the room
          works out to at this resolution */}
      <div className="walldecor">
        <div className="window" />
        <div className="poster" />
        <div className="clock" />
      </div>
      <button className="whiteboard hot" onClick={() => onProp?.("board")} title="The plan" />
      <button className="shelf-art hot" onClick={() => onProp?.("shelf")} title="Back catalogue" />
      <div className="plant" />
      <button className="sofa hot" onClick={() => onProp?.("sofa")} title="SENIOR DESIGNER" />
      <div className="bin" />
      {/* intern removed - see globals.css

      */}

      <div className="desks">
        {/* clutter lives inside the desk block so it stays in the corridors */}
        <button className="cooler hot" onClick={() => onProp?.("cooler")} title="Water cooler" />
        <div className="cabinet" />
        {DESKS.map((d, i) => {
          const v = views[d.key];
          return (
            <button
              className={`station hot ${v?.working ? "working" : ""} ${v?.stuck ? "stuck" : ""} ${idle && i === 3 ? "idle-desk" : ""}`}
              key={d.key}
              onClick={() => onDesk?.(d.key)}
              title={`${d.name} - ${d.model}`}
              // columns spread across the block; the front row steps half a tile
              // right and a full tile down so the desks sit on the iso grid
              style={{
                left: `calc(${COL[i % 3]} + ${ROW_X[Math.floor(i / 3)]}px)`,
                top: ROW[Math.floor(i / 3)],
              }}
            >
              {/* only the desk that is actually working speaks */}
              {v?.working && v.text && <div className="bubble" title={v.text}>{v.text}</div>}
              {/* Isometric depth order: the desk is further from the camera
                  than the person sitting at its lower-right, so it paints first
                  and they overlap it. */}
              <div className="desk" />
              {/* The monitor is the studio's status light. A desk with a model
                  actually running shows a live screen; everything else is dark.
                  Before this the only sign of life was a 16-character speech
                  bubble, so a working office and a dead one looked identical. */}
              <div
                className={`screen ${idle ? "off" : v?.stuck ? "err" : v?.working ? "busy" : "on"}`}
              />
              <div
                className="chr"
                // stagger the idle breath so the six do not move in lockstep
                style={{ backgroundPositionX: -i * 44, animationDelay: `${i * 0.43}s` }}
              />
              {pops
                .filter((p) => p.desk === d.key)
                .map((p) => (
                  <span className={`pt ${p.kind}`} key={p.id}>
                    {p.n}
                  </span>
                ))}
              {idle && i === 3 && (
                <span className="zzz outlined" style={{ animationDelay: `${i * 0.9}s` }}>z</span>
              )}
              <div className={`plate outlined ${v?.working ? "on" : ""}`}>{d.name}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** event.agent -> which desk lights up */
export function deskOf(agent: string): DeskKey {
  if (agent === "producer") return "producer";
  if (["music", "sfx", "voice", "audio"].includes(agent)) return "audio";
  if (["doc", "design"].includes(agent)) return "design";
  if (agent === "model3d") return "model3d";
  if (agent === "art") return "art";
  return "code";
}

/** asset kind -> Kairosoft-style point bubble */
export const POINTS: Record<string, { kind: string; n: number }> = {
  art: { kind: "graphics", n: 5 },
  model3d: { kind: "graphics", n: 12 },
  music: { kind: "sound", n: 8 },
  sfx: { kind: "sound", n: 3 },
  voice: { kind: "sound", n: 5 },
  doc: { kind: "fun", n: 6 },
  code: { kind: "tech", n: 4 },
};
