"use client";

import { useRef } from "react";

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
  cam,
  onCam,
  children,
  board,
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
  /** where the camera is looking, and how close */
  cam: { z: number; x: number; y: number };
  onCam: (c: { z: number; x: number; y: number }) => void;
  /** furniture that lives in the room but is owned by the app (the TV) */
  children?: React.ReactNode;
  /** the plan board. Goes IN the wall row rather than being hand-placed on the
      floor: at 128px wide it is broader than either margin beside the desk
      block, so every fixed position put it on top of two or three desks. The
      flex row spreads it against the other wall decor at any room width. */
  board?: React.ReactNode;
}) {
  /* Wheel to zoom about the pointer, drag to pan. Whole-number zoom only, for
     the same reason the stage scales in whole numbers: a pixel-art room at
     1.5x is a smear. The room is bigger than the window at 2x and 3x, which is
     the point - the furniture finally has somewhere to stand. */
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const clamp = (c: { z: number; x: number; y: number }) => {
    const el = box.current;
    if (!el) return c;
    const w = el.clientWidth, h = el.clientHeight;
    const maxX = Math.max(0, (w * c.z - w) / 2 / c.z);
    const maxY = Math.max(0, (h * c.z - h) / 2 / c.z);
    return { z: c.z, x: Math.max(-maxX, Math.min(maxX, c.x)), y: Math.max(-maxY, Math.min(maxY, c.y)) };
  };

  const zoomBy = (dz: number) => {
    const z = Math.max(1, Math.min(3, cam.z + dz));
    onCam(clamp({ ...cam, z }));
  };
  return (
    <div
      className={`room ${party ? "party" : ""}`}
      ref={box}
      onWheel={(e) => {
        if (!e.deltaY) return;
        zoomBy(e.deltaY < 0 ? 1 : -1);
      }}
      onPointerDown={(e) => {
        // only a drag on empty floor pans; clicks on furniture still work
        if ((e.target as HTMLElement).closest("button")) return;
        drag.current = { x: e.clientX, y: e.clientY, px: cam.x, py: cam.y };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const d = drag.current;
        onCam(clamp({ ...cam, x: d.px + (e.clientX - d.x) / cam.z, y: d.py + (e.clientY - d.y) / cam.z }));
      }}
      onPointerUp={() => (drag.current = null)}
      style={{ cursor: cam.z > 1 ? "grab" : "default" }}
    >
      <div className="roomcam" style={{ transform: `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)` }}>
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
        {/* the cabinet leads the row rather than trailing it: last put it in
            the far-right column, where the TV stands up into the wall band */}
        <div className="cabinet" />
        <div className="window" />
        {board}
        <div className="poster" />
        <div className="clock" />
      </div>
      {/* the whiteboard prop is gone: it opened the same board as the easel,
          which now hangs on the wall showing the actual plan, and the two of
          them were the only pieces competing for the left margin */}
      <button className="shelf-art hot" onClick={() => onProp?.("shelf")} title="Back catalogue" />
      <div className="plant" />
      <button className="sofa hot" onClick={() => onProp?.("sofa")} title="SENIOR DESIGNER" />
      {/* intern removed - see globals.css

      */}

      <div className="desks">
        {/* clutter lives inside the desk block so it stays in the corridors */}
        <button className="cooler hot" onClick={() => onProp?.("cooler")} title="Water cooler" />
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
                className={`crt ${idle ? "off" : v?.stuck ? "err" : v?.working ? "busy" : "on"}`}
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
      {children}
      </div>
      {/* the camera controls sit on the room, not over the game */}
      <div className="camctl">
        <button onClick={() => zoomBy(1)} disabled={cam.z >= 3} title="zoom in">+</button>
        <button onClick={() => zoomBy(-1)} disabled={cam.z <= 1} title="zoom out">-</button>
        <button onClick={() => onCam({ z: 1, x: 0, y: 0 })} title="fit the room">{cam.z}x</button>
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
