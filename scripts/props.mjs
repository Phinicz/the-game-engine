/**
 * Draw the office props as real pixel art PNGs.
 *
 *   node scripts/props.mjs        -> public/sprites/props/*.png (+ shots/props.png)
 *
 * These were CSS gradients and border-radius circles, which is not pixel art:
 * soft edges, no outline, and stops that land on half pixels once the stage is
 * zoomed. Everything here is placed pixel by pixel with a flat palette and a
 * 1px dark outline, matching the rendered sprites it sits next to.
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import path from "node:path";

const OUT = "public/sprites/props";
mkdirSync(OUT, { recursive: true });

/* ---- tiny pixel canvas ------------------------------------------------- */

const C = {
  line: "#241f33",   // universal outline
  white: "#fdf3d8",
  paper: "#f4f2e6",
  ash: "#cfcab4",
  wood: "#c98f52",
  woodD: "#a06e39",
  steel: "#9aa3b5",
  steelD: "#59617a",
  steelL: "#c3cad6",
  blue: "#4a7fd4",
  teal: "#6ec6e8",
  navy: "#23406e",
  green: "#4fb04f",
  olive: "#6f7a5a",
  oliveD: "#58614a",
  red: "#d94a4a",
  gold: "#f5c542",
  orange: "#e8963c",
  pink: "#e87ab0",
  brown: "#8a4a1f",
  slate: "#3d4453",
};

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

const mk = (w, h) => ({ w, h, d: Buffer.alloc(w * h * 4) });
function set(c, x, y, col) {
  if (x < 0 || y < 0 || x >= c.w || y >= c.h) return;
  const i = (y * c.w + x) * 4, [r, g, b] = hex(col);
  c.d[i] = r; c.d[i + 1] = g; c.d[i + 2] = b; c.d[i + 3] = 255;
}
const rect = (c, x, y, w, h, col) => {
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(c, x + i, y + j, col);
};
/** filled rect with a 1px outline - the shape every prop is built from */
function box(c, x, y, w, h, fill, line = C.line) {
  rect(c, x, y, w, h, line);
  if (w > 2 && h > 2) rect(c, x + 1, y + 1, w - 2, h - 2, fill);
}
const hline = (c, x, y, w, col) => rect(c, x, y, w, 1, col);
const vline = (c, x, y, h, col) => rect(c, x, y, 1, h, col);
/** knock the four corner pixels out - reads as a rounded pixel shape */
function bevel(c, x, y, w, h) {
  for (const [i, j] of [[x, y], [x + w - 1, y], [x, y + h - 1], [x + w - 1, y + h - 1]])
    c.d[(j * c.w + i) * 4 + 3] = 0;
}
const save = (c, name) =>
  sharp(c.d, { raw: { width: c.w, height: c.h, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, `${name}.png`))
    .then(() => console.log(`${name}.png  ${c.w}x${c.h}`));

/* ---- the props --------------------------------------------------------- */

const props = {};

/* ---- wall-mounted decor -------------------------------------------------
   Drawn FLAT, not as iso parallelograms. The back wall is a horizontal band,
   i.e. a plane parallel to the screen, so anything hanging on it faces the
   camera square-on. The sheet's versions were drawn slanted for an angled wall
   and looked pasted on at the wrong angle whichever way they were flipped.
   Each has a 1px outline and a hard shadow cast down-right, matching the
   room's upper-left light. */

const shadow = (c, x, y, w, h) => rect(c, x + 2, y + h, w, 2, "#5f727d");

// window 52x38: white frame, two panes, sky over a hedge
props.window = () => {
  const c = mk(56, 42);
  box(c, 0, 0, 52, 38, "#eef2f4");            // frame
  for (const px0 of [3, 27]) {
    box(c, px0, 3, 22, 32, "#8fd0ef");        // pane: sky
    rect(c, px0 + 1, 22, 20, 12, "#7cc36a");  // hedge
    rect(c, px0 + 1, 22, 20, 2, "#5fa34e");
    rect(c, px0 + 2, 5, 4, 12, "#c9e9fb");    // glass highlight
  }
  rect(c, 0, 35, 52, 3, "#cdd6db");           // sill
  shadow(c, 0, 0, 52, 38);
  return c;
};

// poster 32x40: framed abstract print
props.poster = () => {
  const c = mk(36, 44);
  box(c, 0, 0, 32, 40, "#8a5a2a");            // frame
  box(c, 3, 3, 26, 34, C.orange);
  rect(c, 6, 8, 10, 7, C.gold);
  rect(c, 18, 14, 8, 10, "#c96a2a");
  rect(c, 8, 22, 14, 5, C.gold);
  rect(c, 10, 30, 12, 3, "#c96a2a");
  shadow(c, 0, 0, 32, 40);
  return c;
};

// clock 22x22: round face, hands at ten past ten
props.clock = () => {
  const c = mk(26, 26);
  const R = 11, cx = 11, cy = 11;
  for (let y = -R; y <= R; y++)
    for (let x = -R; x <= R; x++) {
      const d = Math.sqrt(x * x + y * y);
      if (d <= R) set(c, cx + x, cy + y, d > R - 2 ? "#5f6a86" : C.white);
    }
  for (const [dx, dy] of [[0, -8], [8, 0], [0, 8], [-8, 0]]) set(c, cx + dx, cy + dy, C.line);
  for (let i = 1; i <= 5; i++) set(c, cx - i, cy - i, C.line);   // hour hand
  for (let i = 1; i <= 7; i++) set(c, cx + i, cy - Math.round(i / 2), C.line); // minute
  set(c, cx, cy, C.line);
  shadow(c, 2, 2, 18, 20);
  return c;
};

// water cooler 16x32
props.cooler = () => {
  const c = mk(16, 32);
  box(c, 2, 0, 12, 13, C.teal);          // bottle
  rect(c, 4, 2, 3, 7, "#a8e2f5");        // highlight
  box(c, 0, 12, 16, 20, C.steelL);       // body
  rect(c, 2, 15, 12, 2, C.steel);
  box(c, 5, 20, 6, 4, C.slate);          // spout
  rect(c, 3, 27, 10, 2, C.steel);
  return c;
};

// filing cabinet 22x30
props.cabinet = () => {
  const c = mk(22, 30);
  box(c, 0, 0, 22, 30, C.steel);
  for (const y of [3, 12, 21]) {
    box(c, 2, y, 18, 8, C.steelL);
    rect(c, 8, y + 3, 6, 2, C.slate);    // handle
  }
  return c;
};

// waste bin 12x16
props.bin = () => {
  const c = mk(12, 16);
  box(c, 1, 2, 10, 14, C.olive);
  for (let x = 3; x < 10; x += 3) vline(c, x, 4, 10, C.oliveD);
  box(c, 0, 0, 12, 4, "#8b9670");        // rim
  return c;
};

// desk clutter
props.mug = () => {
  const c = mk(9, 8);
  box(c, 0, 1, 7, 7, C.red);
  rect(c, 1, 2, 5, 1, "#f08a80");
  box(c, 6, 3, 3, 3, C.red);             // handle
  c.d[((4 * c.w) + 7) * 4 + 3] = 0;
  return c;
};
props.papers = () => {
  const c = mk(14, 9);
  box(c, 0, 2, 13, 7, C.white);
  hline(c, 2, 5, 8, C.ash);
  hline(c, 2, 7, 6, C.ash);
  box(c, 2, 0, 12, 5, C.paper);          // sheet on top, offset
  hline(c, 4, 2, 7, C.ash);
  return c;
};

/**
 * Chair back, 30x14. The source renders are cropped at the chest, so every
 * character ended in a flat cut across the bottom of the cell. This sits over
 * that edge and gives the silhouette somewhere to end.
 */
props.chair = () => {
  const c = mk(24, 11);
  box(c, 0, 0, 24, 9, C.steelD);
  rect(c, 2, 2, 20, 4, "#4d566e");
  hline(c, 3, 3, 18, "#5f6a86");
  box(c, 10, 8, 4, 3, C.slate);          // stem
  bevel(c, 0, 0, 24, 9);
  return c;
};

// point bubbles: 4 colours in a row, 20x16 each - replaces border-radius:50%,
// which anti-aliases and reads as a soft web dot next to hard pixel sprites
props.points = () => {
  const c = mk(80, 16);
  [C.blue, C.green, C.pink, C.orange].forEach((col, i) => {
    const x = i * 20;
    box(c, x + 1, 0, 18, 16, col);
    bevel(c, x + 1, 0, 18, 16);
    rect(c, x + 3, 2, 14, 1, "#ffffff");
  });
  return c;
};

/* ---- isometric ---------------------------------------------------------
   Game Dev Story's office is on an isometric grid. A flat square-grid floor
   with front-on rectangular desks is the single biggest reason this read as
   "not GDS" no matter how clean the props got. */

/** auto-outline: any opaque pixel touching transparency becomes the line colour */
function outline(c, col = C.line) {
  const A = (x, y) => x >= 0 && y >= 0 && x < c.w && y < c.h && c.d[(y * c.w + x) * 4 + 3] > 0;
  const hits = [];
  for (let y = 0; y < c.h; y++)
    for (let x = 0; x < c.w; x++)
      if (A(x, y) && !(A(x - 1, y) && A(x + 1, y) && A(x, y - 1) && A(x, y + 1))) hits.push([x, y]);
  for (const [x, y] of hits) set(c, x, y, col);
}

/**
 * A diamond-topped box: the primitive every isometric object is made of.
 * All half-extents are INTEGERS - iterating -w/2..w/2 with an odd w gives
 * fractional coordinates, which write to junk indices and punch holes through
 * the middle of the shape.
 */
function isoBox(c, cx, cy, w, h, dz, top, left, right) {
  const hw = Math.max(1, Math.floor(w / 2)), hh = Math.max(1, Math.floor(h / 2));
  // top face
  for (let y = -hh; y <= hh; y++) {
    const half = Math.round(hw * (1 - Math.abs(y) / hh));
    for (let x = -half; x <= half; x++) set(c, cx + x, cy + y, top);
  }
  // extrude the lower silhouette straight down
  for (let x = -hw; x <= hw; x++) {
    const ymax = Math.round(hh * (1 - Math.abs(x) / hw));
    for (let d = 0; d <= dz; d++) set(c, cx + x, cy + ymax + d, x < 0 ? left : right);
  }
}

/**
 * Seamless isometric floor. Screen->cell is i=(x/32+y/16)/2, j=(y/16-x/32)/2;
 * shifting x by 64 or y by 32 leaves (floor(i)+floor(j)) unchanged mod 2, so a
 * 64x32 tile repeats perfectly.
 */
props.isofloor = () => {
  const c = mk(64, 32);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 64; x++) {
      const i = (x / 32 + y / 16) / 2, j = (y / 16 - x / 32) / 2;
      const fi = i - Math.floor(i), fj = j - Math.floor(j);
      const parity = (Math.floor(i) + Math.floor(j) + 64) % 2;
      let col = parity ? "#e0bd8a" : "#d3ad78";
      if (fi < 0.04 || fj < 0.04) col = "#bf9663";   // cell seam
      set(c, x, y, col);
    }
  return c;
};

/** iso desk with the monitor sitting on it, 56x44 */
props.isodesk = () => {
  const c = mk(56, 44);
  isoBox(c, 28, 22, 50, 25, 7, C.wood, C.woodD, "#b07c44");   // desk
  outline(c);
  const m = mk(56, 44);
  isoBox(m, 30, 12, 18, 9, 10, C.steelL, C.steelD, C.steel);  // monitor
  outline(m);
  for (let k = 0; k < c.d.length; k += 4) if (m.d[k + 3]) { c.d[k] = m.d[k]; c.d[k+1] = m.d[k+1]; c.d[k+2] = m.d[k+2]; c.d[k+3] = 255; }
  return c;
};

/** iso filing cabinet + iso cooler, so the floor props match the grid */
props.isocabinet = () => {
  const c = mk(30, 34);
  isoBox(c, 15, 12, 24, 12, 18, C.steelL, C.steelD, C.steel);
  outline(c);
  for (const y of [20, 26]) rect(c, 8, y, 8, 1, C.slate);
  return c;
};
props.isocooler = () => {
  const c = mk(24, 36);
  isoBox(c, 12, 18, 18, 9, 14, C.steelL, C.steelD, C.steel);
  isoBox(c, 12, 8, 12, 6, 9, C.teal, "#3f9ec2", C.teal);
  outline(c);
  return c;
};

for (const [name, fn] of Object.entries(props)) await save(fn(), name);

/* contact sheet so the results can be eyeballed on magenta */
const items = Object.keys(props);
const S = 6, pad = 6;
let x = pad;
const comps = [];
for (const n of items) {
  const m = await sharp(`${OUT}/${n}.png`).metadata();
  comps.push({
    input: await sharp(`${OUT}/${n}.png`).resize(m.width * S, m.height * S, { kernel: "nearest" }).png().toBuffer(),
    left: x, top: pad,
  });
  x += m.width * S + pad;
}
mkdirSync("shots", { recursive: true });
await sharp({ create: { width: x, height: 42 * S + pad * 2, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } } })
  .composite(comps).png().toFile("shots/props.png");
console.log("shots/props.png");
