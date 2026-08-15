/**
 * Slice the second isometric asset sheet (irregular prop grid + 6 pose rows).
 *
 *   node scripts/isoart2.mjs --probe   # label every object and print it
 *   node scripts/isoart2.mjs           # slice -> public/sprites/iso/
 *
 * This sheet is NOT a uniform grid: cells vary in width, one cell holds a chair
 * AND a desk, and there are title captions. So objects are found by connected-
 * component labelling rather than by assuming a grid, which also separates the
 * chair from the desk for free.
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SRC = process.argv.find((a) => /\.jpe?g$/i.test(a)) ??
  "C:/Users/mohme/Downloads/Rotate_computer_desk_toward_worker_202608132350.jpeg";
const OUT = "public/sprites/iso";
const PROBE = process.argv.includes("--probe");
mkdirSync(OUT, { recursive: true });

/* Same key as sheet 1: bright + strongly magenta. Dark purple hair and the
   pink shirt must survive. */
const isKey = (r, g, b) => r > 170 && b > 170 && g < Math.max(r, b) * 0.45;

const { data: D, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;
for (let i = 0; i < D.length; i += 4) if (isKey(D[i], D[i + 1], D[i + 2])) D[i + 3] = 0;

// peel the JPEG rim
for (let pass = 0; pass < 3; pass++) {
  const kill = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!D[i + 3]) continue;
      const r = D[i], g = D[i + 1], b = D[i + 2];
      if (!(r > 140 && b > 140 && g < Math.max(r, b) * 0.55)) continue;
      const bare = (x && !D[i - 4 + 3]) || (x < W - 1 && !D[i + 4 + 3]) ||
                   (y && !D[i - W * 4 + 3]) || (y < H - 1 && !D[i + W * 4 + 3]);
      if (bare) kill.push(i);
    }
  if (!kill.length) break;
  for (const i of kill) D[i + 3] = 0;
}

/* the captions are white text across the top - drop that strip entirely */
const TITLE_H = Math.round(H * 0.045);
for (let y = 0; y < TITLE_H; y++)
  for (let x = 0; x < W; x++) D[(y * W + x) * 4 + 3] = 0;

/* ---- connected components ---- */
const lab = new Int32Array(W * H).fill(-1);
const boxes = [];
for (let s = 0; s < W * H; s++) {
  if (D[s * 4 + 3] === 0 || lab[s] !== -1) continue;
  const id = boxes.length;
  const st = [s];
  lab[s] = id;
  let n = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
  while (st.length) {
    const p = st.pop();
    n++;
    const x = p % W, y = (p / W) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const q = ny * W + nx;
      if (lab[q] === -1 && D[q * 4 + 3] > 0) { lab[q] = id; st.push(q); }
    }
  }
  boxes.push({ id, n, x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 });
}

/* merge fragments that sit inside/next to a much bigger neighbour (a printer's
   loose paper sheet, a plant leaf) so one object stays one object */
const MIN = Math.round((W * H) / 40000);
let objs = boxes.filter((b) => b.n > MIN);
const overlapping = (a, b, pad) =>
  a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1;
let merged = true;
while (merged) {
  merged = false;
  outer: for (let i = 0; i < objs.length; i++)
    for (let j = i + 1; j < objs.length; j++) {
      if (!overlapping(objs[i], objs[j], 4)) continue;
      const a = objs[i], b = objs[j];
      objs[i] = {
        id: a.id, n: a.n + b.n, ids: [...(a.ids ?? [a.id]), ...(b.ids ?? [b.id])],
        x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
        x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
      };
      objs[i].w = objs[i].x1 - objs[i].x0 + 1;
      objs[i].h = objs[i].y1 - objs[i].y0 + 1;
      objs.splice(j, 1);
      merged = true;
      break outer;
    }
}

/* group into rows by vertical overlap, then order left-to-right */
objs.sort((a, b) => a.y0 - b.y0);
const rows = [];
for (const o of objs) {
  const r = rows.find((r) => o.y0 <= r.y1 - r.h * 0.35 && o.y1 >= r.y0 + r.h * 0.35);
  if (r) { r.items.push(o); r.y0 = Math.min(r.y0, o.y0); r.y1 = Math.max(r.y1, o.y1); r.h = r.y1 - r.y0; }
  else rows.push({ y0: o.y0, y1: o.y1, h: o.h, items: [o] });
}
rows.sort((a, b) => a.y0 - b.y0);
for (const r of rows) r.items.sort((a, b) => a.x0 - b.x0);

console.log(`sheet ${W}x${H}   objects ${objs.length}   rows ${rows.length}`);
rows.forEach((r, i) =>
  console.log(`row ${i}: ` + r.items.map((o) => `[${o.x0},${o.y0} ${o.w}x${o.h}]`).join(" ")),
);

if (PROBE) process.exit(0);
export { D, W, H, lab, rows, OUT };

/* ---- extract ------------------------------------------------------------
   Pixels are copied by LABEL, not by bounding box, so the chair that shares a
   cell with the desk cannot leak into it. */
const ids = (o) => new Set(o.ids ?? [o.id]);
function cut(o) {
  const set = ids(o);
  const w = o.w, h = o.h;
  const d = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = (o.y0 + y) * W + (o.x0 + x);
      if (!set.has(lab[p])) continue;
      d.copy(d, 0, 0, 0);
      const si = p * 4, di = (y * w + x) * 4;
      d[di] = D[si]; d[di + 1] = D[si + 1]; d[di + 2] = D[si + 2]; d[di + 3] = D[si + 3];
    }
  return { d, w, h };
}
const pipe = ({ d, w, h }) => sharp(d, { raw: { width: w, height: h, channels: 4 } });

async function crisp(p, colours) {
  const flat = await p.png({ palette: true, colours, dither: 0 }).toBuffer();
  const { data, info: i2 } = await sharp(flat).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let k = 3; k < data.length; k += 4) data[k] = data[k] > 128 ? 255 : 0;
  return sharp(data, { raw: { width: i2.width, height: i2.height, channels: 4 } });
}

/* Pin the scale to the CHARACTER width (42px), not the floor tile: this sheet
   draws the tile much larger relative to the staff than the last one, and 42px
   is what the room layout is already built around. */
const CHAR_W = 42;
const SCALE = CHAR_W / rows[0].items[5].w;
console.log(`scale ${SCALE.toFixed(4)} (character ${rows[0].items[5].w}px -> ${CHAR_W})`);

async function save(o, name, colours = 14) {
  const w = Math.max(1, Math.round(o.w * SCALE)), h = Math.max(1, Math.round(o.h * SCALE));
  await (await crisp(pipe(cut(o)).resize(w, h, { kernel: "lanczos3", fit: "fill" }), colours))
    .png({ compressionLevel: 9 }).toFile(path.join(OUT, `${name}.png`));
  console.log(`  ${name}.png  ${w}x${h}`);
}

/* props, by row and index within the row (characters start at index 5/4/6...) */
const PROPS = {
  0: { 0: "floor-src", 1: "cabinet", 3: "chair", 4: "desk" },
  1: { 0: "cooler", 1: "plant", 2: "sofa", 3: "shelf" },
  2: { 0: "whiteboard" },
  3: { 0: "bin", 1: "printer", 2: "coffee", 3: "boxes" },
  5: { 0: "wall-left", 1: "wall-right", 2: "wall-corner" },
};
console.log("props:");
for (const [r, map] of Object.entries(PROPS))
  for (const [i, name] of Object.entries(map)) {
    const o = rows[+r]?.items[+i];
    if (o) await save(o, name);
  }

/* characters: 6 rows x 6, one sheet per pose, shared frame box, bottom-anchored */
const POSES = ["type-a", "type-b", "point", "cheer", "slump", "type-c"];
const charOf = (r) => rows[r].items.filter((o) => o.x0 > W * 0.5);
const all = rows.map((_, r) => charOf(r)).filter((a) => a.length === 6);
const FW = Math.max(...all.flat().map((o) => Math.round(o.w * SCALE)));
const FH = Math.max(...all.flat().map((o) => Math.round(o.h * SCALE)));
console.log(`characters: frame box ${FW}x${FH}`);
for (let r = 0; r < all.length && r < POSES.length; r++) {
  const parts = [];
  for (const o of all[r]) {
    const w = Math.round(o.w * SCALE), h = Math.round(o.h * SCALE);
    const one = await (await crisp(pipe(cut(o)).resize(w, h, { kernel: "lanczos3", fit: "fill" }), 12)).png().toBuffer();
    parts.push(await sharp({ create: { width: FW, height: FH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: one, left: Math.round((FW - w) / 2), top: FH - h }]).png().toBuffer());
  }
  await sharp({ create: { width: FW * 6, height: FH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(parts.map((input, i) => ({ input, left: i * FW, top: 0 })))
    .png({ compressionLevel: 9 }).toFile(path.join(OUT, `staff-${POSES[r]}.png`));
  console.log(`  staff-${POSES[r]}.png  ${FW * 6}x${FH}`);
}

/* ---- floor tile: seamless -------------------------------------------------
   The sheet's tile is one diamond carrying a 2x2 checker. Squash it onto an
   exact 2:1 footprint, then stamp the same diamond at all four corners so the
   corner triangles fill from the neighbouring tiles. */
{
  const TW = 96, TH = 48;
  const one = await sharp(path.join(OUT, "floor-src.png"))
    .resize(TW, TH, { kernel: "lanczos3", fit: "fill" }).png().toBuffer();
  const at = (cx, cy) => ({ input: one, left: Math.round(cx - TW / 2), top: Math.round(cy - TH / 2) });
  await sharp({ create: { width: TW, height: TH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([at(0, 0), at(TW, 0), at(0, TH), at(TW, TH), at(TW / 2, TH / 2)])
    .png({ compressionLevel: 9 }).toFile(path.join(OUT, "floor-tile.png"));
  console.log(`  floor-tile.png  ${TW}x${TH}  (seamless)`);
}

/* ---- wall band ------------------------------------------------------------
   A 1px column of the wall panel, trimmed to its opaque span and stretched.
   Repeating the panel itself leaves triangular gaps (it is a parallelogram),
   and a real Λ corner needs more vertical rise than the room has. */
{
  const m = await sharp(path.join(OUT, "wall-left.png")).metadata();
  const BAND = 104;
  const colX = Math.floor(m.width / 2);
  const { data: col } = await sharp(path.join(OUT, "wall-left.png"))
    .extract({ left: colX, top: 0, width: 1, height: m.height })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let t = 0, b = m.height - 1;
  while (t < m.height && col[t * 4 + 3] === 0) t++;
  while (b > t && col[b * 4 + 3] === 0) b--;
  await sharp(path.join(OUT, "wall-left.png"))
    .extract({ left: colX, top: t, width: 1, height: b - t + 1 })
    .resize(1, BAND, { kernel: "nearest", fit: "fill" })
    .png({ compressionLevel: 9 }).toFile(path.join(OUT, "wall-band.png"));
  console.log(`  wall-band.png  1x${BAND}`);
}

/* ---- one atlas for every pose ---------------------------------------------
   Animating background-IMAGE forces a decode on every flip; with six sprites
   cycling several times a second that visibly janks the page. Stack all the
   pose sheets into a single atlas so animation is a background-POSITION change
   instead: x picks the character, y picks the pose. No decode, no repaint of
   new image data. */
{
  const sheets = POSES.map((p) => path.join(OUT, `staff-${p}.png`));
  const m = await sharp(sheets[0]).metadata();
  await sharp({
    create: { width: m.width, height: m.height * sheets.length, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(sheets.map((input, i) => ({ input, left: 0, top: i * m.height })))
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, "staff-atlas.png"));
  console.log(`  staff-atlas.png  ${m.width}x${m.height * sheets.length}  (${POSES.length} poses x 6)`);
  console.log(`    pose rows: ${POSES.map((p, i) => `${p}=${-i * m.height}px`).join("  ")}`);
}
