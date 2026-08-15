/**
 * Slice the isometric asset sheet into game sprites.
 *
 *   node scripts/isoart.mjs --probe   # measure and print the grid, change nothing
 *   node scripts/isoart.mjs           # slice -> public/sprites/iso/
 *
 * Rules that keep this from turning into a pile of mismatched junk:
 *  - the grid is DETECTED from alpha projection, never hardcoded
 *  - every asset is scaled by ONE factor derived from the floor tile, so their
 *    relative sizes stay true; no per-asset fudging
 *  - each sprite is trimmed to its own content and anchored on its base
 *  - colours are hard-quantised so the output is pixel art, not a resized photo
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SRC = process.argv.find((a) => a.endsWith(".jpeg") || a.endsWith(".jpg")) ??
  "C:/Users/mohme/Downloads/Isometric_office_asset_sheet_202608131436.jpeg";
const OUT = "public/sprites/iso";
const PROBE = process.argv.includes("--probe");
mkdirSync(OUT, { recursive: true });

/* Magenta key on BRIGHTNESS + SATURATION, not hue alone.
   background   = rgb(248, 9,250) - very bright, green almost absent
   purple hair  = rgb(126,53,134) - dark, only mildly desaturated
   pink shirt   = rgb(232,122,176)
   A hue-only test ("green below red and blue") matches all three and deletes
   the purple-haired character's head. Requiring both channels above 180 keeps
   every garment and leaves only the screen. */
const isKey = (r, g, b) => r > 180 && b > 180 && g < Math.max(r, b) * 0.35;

const { data: D, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;
for (let i = 0; i < D.length; i += 4) if (isKey(D[i], D[i + 1], D[i + 2])) D[i + 3] = 0;

// peel the JPEG's half-magenta rim
for (let pass = 0; pass < 3; pass++) {
  const kill = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!D[i + 3]) continue;
      const r = D[i], g = D[i + 1], b = D[i + 2];
      // same reasoning as the key: stay well clear of the dark purple hair
      if (!(r > 150 && b > 150 && g < Math.max(r, b) * 0.5)) continue;
      const bare = (x && !D[i - 4 + 3]) || (x < W - 1 && !D[i + 4 + 3]) ||
                   (y && !D[i - W * 4 + 3]) || (y < H - 1 && !D[i + W * 4 + 3]);
      if (bare) kill.push(i);
    }
  if (!kill.length) break;
  for (const i of kill) D[i + 3] = 0;
}

const opaque = (x, y) => D[(y * W + x) * 4 + 3] > 0;

/** contiguous runs of occupied columns / rows = the asset grid */
function bands(len, other, hit) {
  const on = [];
  for (let a = 0; a < len; a++) {
    let any = false;
    for (let b = 0; b < other && !any; b++) any = hit(a, b);
    on.push(any);
  }
  const out = [];
  let s = -1;
  for (let a = 0; a <= len; a++) {
    if (a < len && on[a]) { if (s < 0) s = a; }
    else if (s >= 0) { if (a - s > 6) out.push([s, a - 1]); s = -1; }
  }
  return out;
}

const cols = bands(W, H, (x, y) => opaque(x, y));
const rows = bands(H, W, (y, x) => opaque(x, y));

console.log(`sheet ${W}x${H}`);
console.log(`column bands (${cols.length}):`, cols.map(([a, b]) => `${a}-${b}`).join("  "));
console.log(`row bands (${rows.length}):`, rows.map(([a, b]) => `${a}-${b}`).join("  "));

if (PROBE) process.exit(0);

/* ---- slice ------------------------------------------------------------- */

const PROP_COLS = 4;                       // left grid; the rest are characters
const propCols = cols.slice(0, PROP_COLS);
const charCols = cols.slice(PROP_COLS);

const sub = (x0, y0, x1, y1) => {
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const d = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    D.copy(d, y * w * 4, ((y0 + y) * W + x0) * 4, ((y0 + y) * W + x0 + w) * 4);
  return { d, w, h };
};
const trim = ({ d, w, h }) => {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
  const nd = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y++)
    d.copy(nd, y * nw * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + nw) * 4);
  return { d: nd, w: nw, h: nh };
};
const pipe = ({ d, w, h }) => sharp(d, { raw: { width: w, height: h, channels: 4 } });

async function crisp(p, colours) {
  const flat = await p.png({ palette: true, colours, dither: 0 }).toBuffer();
  const { data, info: i2 } = await sharp(flat).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let k = 3; k < data.length; k += 4) data[k] = data[k] > 128 ? 255 : 0;
  return sharp(data, { raw: { width: i2.width, height: i2.height, channels: 4 } });
}

/** ONE scale for the whole sheet, pinned to the floor tile = 64px wide */
const tile = trim(sub(propCols[0][0], rows[0][0], propCols[0][1], rows[0][1]));
const SCALE = 64 / tile.w;
console.log(`floor tile ${tile.w}x${tile.h} source px -> scale ${SCALE.toFixed(4)}`);

async function cut(cell, name, colours = 14) {
  const t = trim(cell);
  if (!t) return console.log(`  (empty) ${name}`);
  const w = Math.max(1, Math.round(t.w * SCALE)), h = Math.max(1, Math.round(t.h * SCALE));
  await (await crisp(pipe(t).resize(w, h, { kernel: "lanczos3", fit: "fill" }), colours))
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, `${name}.png`));
  console.log(`  ${name}.png  ${w}x${h}`);
  return { w, h };
}

const PROPS = [
  ["floor", "desk", "chair", "cabinet"],
  ["cooler", "plant", "sofa", "shelf"],
  ["whiteboard", "window", "poster", "clock"],
  ["bin", "printer", "coffee", "boxes"],
  ["wall-left", "wall-right", "wall-corner", "rug"],
];
const POSES = ["type-a", "type-b", "cheer", "slump", "panic"];

console.log("props:");
const size = {};
for (let r = 0; r < PROPS.length && r < rows.length; r++)
  for (let c = 0; c < PROPS[r].length && c < propCols.length; c++) {
    const [x0, x1] = propCols[c], [y0, y1] = rows[r];
    size[PROPS[r][c]] = await cut(sub(x0, y0, x1, y1), PROPS[r][c]);
  }

/* characters: one 6-frame sheet per pose row, every frame the same box so a
   single background-position swap changes pose without anything shifting */
console.log("characters:");

// ONE frame box across every pose and every character. If each pose sheet had
// its own height, swapping pose would make the sprite jump.
const allFrames = POSES.map((_, r) =>
  charCols.map(([x0, x1]) => trim(sub(x0, rows[r][0], x1, rows[r][1]))).filter(Boolean),
);
const FW = Math.max(...allFrames.flat().map((t) => Math.round(t.w * SCALE)));
const FH = Math.max(...allFrames.flat().map((t) => Math.round(t.h * SCALE)));
console.log(`  common frame box ${FW}x${FH}`);

for (let r = 0; r < POSES.length && r < rows.length; r++) {
  const frames = allFrames[r];
  const fw = FW, fh = FH;
  const parts = [];
  for (const t of frames) {
    const w = Math.round(t.w * SCALE), h = Math.round(t.h * SCALE);
    const one = await (await crisp(pipe(t).resize(w, h, { kernel: "lanczos3", fit: "fill" }), 12)).png().toBuffer();
    // bottom-centre anchored: everyone's chair base sits on the same line
    parts.push(await sharp({ create: { width: fw, height: fh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: one, left: Math.round((fw - w) / 2), top: fh - h }]).png().toBuffer());
  }
  await sharp({ create: { width: fw * parts.length, height: fh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(parts.map((input, i) => ({ input, left: i * fw, top: 0 })))
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, `staff-${POSES[r]}.png`));
  console.log(`  staff-${POSES[r]}.png  ${fw * parts.length}x${fh}  (${parts.length} frames of ${fw}x${fh})`);
}

/**
 * Back wall. wall-left rises to the right and wall-right falls to the right -
 * they are the two halves of a Λ around an iso room's back corner. Repeating
 * either along a horizontal run leaves triangular gaps, and a full Λ needs
 * ~160px of rise, more than the room is tall. So the wall is a 1px-wide
 * vertical slice of the panel, stretched to height, for CSS to repeat-x: a
 * continuous band that keeps the panel's shading and skirting.
 */
{
  const m = await sharp(path.join(OUT, "wall-left.png")).metadata();
  const BAND = 92;
  const colX = Math.floor(m.width / 2);
  const { data: col } = await sharp(path.join(OUT, "wall-left.png"))
    .extract({ left: colX, top: 0, width: 1, height: m.height })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // the panel is a parallelogram, so a middle column has transparent run-off
  // above and below the wall face. Trim to the opaque span BEFORE stretching,
  // or the band renders with see-through strips and the floor shows through.
  let top = 0, bot = m.height - 1;
  while (top < m.height && col[top * 4 + 3] === 0) top++;
  while (bot > top && col[bot * 4 + 3] === 0) bot--;
  await sharp(path.join(OUT, "wall-left.png"))
    .extract({ left: colX, top, width: 1, height: bot - top + 1 })
    .resize(1, BAND, { kernel: "nearest", fit: "fill" })
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, "wall-band.png"));
  console.log(`  wall-band.png  1x${BAND}  (opaque span ${top}-${bot} of ${m.height})`);
}

/**
 * The floor cell is a single diamond; repeating it on a 64x32 grid leaves the
 * four corner triangles empty. Stamping the same diamond at all four corners
 * fills them with the neighbouring tiles' quarters -> seamless.
 */
{
  const TW = 64, TH = 32;
  // the sliced diamond is 64x37 - it has edge thickness. Squash it onto the
  // exact 2:1 footprint first or it can never tile on a 64x32 grid.
  const one = await sharp(path.join(OUT, "floor.png"))
    .resize(TW, TH, { kernel: "lanczos3", fit: "fill" })
    .png()
    .toBuffer();
  const m = { width: TW, height: TH };
  const at = (cx, cy) => ({ input: one, left: Math.round(cx - m.width / 2), top: Math.round(cy - m.height / 2) });
  await sharp({ create: { width: TW, height: TH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([at(0, 0), at(TW, 0), at(0, TH), at(TW, TH), at(TW / 2, TH / 2)])
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, "floor-tile.png"));
  console.log(`  floor-tile.png  ${TW}x${TH}  (seamless)`);
}
