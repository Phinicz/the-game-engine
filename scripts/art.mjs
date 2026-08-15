/**
 * One-off: turn the supplied green-screen JPEGs into exact-size PNG sprites.
 *
 *   node scripts/art.mjs "C:/Users/mohme/Downloads"
 *
 * sharp is a devDependency - nothing here ships or runs at request time.
 * Re-run whenever new source art lands; public/sprites/*.png is what the game
 * actually loads. `node scripts/art.mjs --sheet` also writes contact.png so the
 * results can be eyeballed on magenta.
 *
 * The sources are AI renders at ~10x scale with three things in the way:
 * a white outer border, a dark frame, and a grid overlay on the green. So:
 *   1. chroma-key the green
 *   2. kill everything connected to the image border (frame + grid + border)
 *   3. keep the largest surviving blob
 *   4. nearest-neighbour down to the exact size the CSS expects
 * Assets where the grid physically touches the subject (the desk) get an
 * explicit crop instead - cheaper than being clever.
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SRC = process.argv[2]?.startsWith("--") ? "C:/Users/mohme/Downloads" : (process.argv[2] ?? "C:/Users/mohme/Downloads");
const OUT = "public/sprites";
mkdirSync(OUT, { recursive: true });

const F = {
  staff: "Six_office_workers_seated_working_202608121945.jpeg",
  faces: "Pixel_art_staff_portrait_heads_202608121945.jpeg",
  desk: "Desk_and_monitor_pixel_art_202608121945.jpeg",
  floor: "Pixel_art_carpet_tile_grid_202608121945.jpeg",
  wall: "Pixel_art_office_back_wall_202608121945.jpeg",
  window: "Pixel_art_office_window_asset_202608121945.jpeg",
  plant: "Potted_plant_pixel_art_asset_202608121945.jpeg",
  sofa: "Office_sofa_pixel_art_asset_202608121945.jpeg",
  clock: "Pixel_art_wall_clock_202608121945.jpeg",
  shelf: "Wooden_bookshelf_on_green_screen_202608121945.jpeg",
  panel: "Pixel_art_UI_panel_design_202608121946.jpeg",
};
const load = (n) => sharp(path.join(SRC, F[n])).ensureAlpha();

/* ------------------------------------------------------------- pixel ops */

async function raw(img) {
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return { d: data, w: info.width, h: info.height };
}
const fromRaw = ({ d, w, h }) => sharp(Buffer.from(d), { raw: { width: w, height: h, channels: 4 } });

/**
 * Key on SATURATION, not just hue. The screen green is near-pure (S ~0.83);
 * the artist's green shirt and the hedge outside the window are muted greens
 * (S ~0.5) and a naive "is it greenish" test deletes them.
 */
const isGreen = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx === g && mx > 120 && (mx - mn) / (mx || 1) > 0.62;
};

function keyGreen(p) {
  const { d } = p;
  for (let i = 0; i < d.length; i += 4) if (isGreen(d[i], d[i + 1], d[i + 2])) d[i + 3] = 0;
  return p;
}

/* killEdge (flood from the border) is deliberately NOT used: any sprite whose
   own outline reaches its crop edge - the portraits' hair, the monitor - gets
   swallowed whole. Component labelling below draws the same distinction safely. */

/**
 * JPEG leaves a rim of half-green pixels around every subject that the hard key
 * misses, which reads as a green halo once composited. Peel any greenish pixel
 * that is touching transparency, a few times over.
 */
function deFringe({ d, w, h }, passes = 3) {
  for (let k = 0; k < passes; k++) {
    const kill = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (d[i + 3] === 0) continue;
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        if (mx !== d[i + 1] || (mx - mn) / (mx || 1) < 0.22) continue; // not greenish
        const bare =
          (x > 0 && d[i - 4 + 3] === 0) || (x < w - 1 && d[i + 4 + 3] === 0) ||
          (y > 0 && d[i - w * 4 + 3] === 0) || (y < h - 1 && d[i + w * 4 + 3] === 0);
        if (bare) kill.push(i);
      }
    if (!kill.length) break;
    for (const i of kill) d[i + 3] = 0;
  }
  return { d, w, h };
}

/**
 * Erase the background grid overlay. A grid line is thin in one direction and
 * endless in the other; every real subject here is a solid mass, so "the opaque
 * run through this pixel is short in either axis" isolates the lines cleanly.
 */
function deGrid({ d, w, h }, T = 14) {
  const A = (x, y) => d[(y * w + x) * 4 + 3] > 0;
  const kill = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!A(x, y)) continue;
      let a = x; while (a > 0 && A(a - 1, y)) a--;
      let b = x; while (b < w - 1 && A(b + 1, y)) b++;
      if (b - a + 1 < T) { kill.push((y * w + x) * 4); continue; }
      let c = y; while (c > 0 && A(x, c - 1)) c--;
      let e = y; while (e < h - 1 && A(x, e + 1)) e++;
      if (e - c + 1 < T) kill.push((y * w + x) * 4);
    }
  for (const i of kill) d[i + 3] = 0;
  return { d, w, h };
}

/** colour-matched flood from the border: removes a uniform card background
 *  without touching the subject sitting on it (its outline stops the flood). */
function floodCard({ d, w, h }, tol = 34) {
  // seed = median of the opaque border ring, so one stray pixel cannot poison it
  const ring = [];
  for (let x = 0; x < w; x += 2) for (const y of [0, h - 1]) ring.push((y * w + x) * 4);
  for (let y = 0; y < h; y += 2) for (const x of [0, w - 1]) ring.push((y * w + x) * 4);
  const med = (c) => {
    const v = ring.filter((i) => d[i + 3] > 0).map((i) => d[i + c]).sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] : 0;
  };
  const seed = [med(0), med(1), med(2)];
  const hit = (i) =>
    Math.abs(d[i] - seed[0]) < tol && Math.abs(d[i + 1] - seed[1]) < tol && Math.abs(d[i + 2] - seed[2]) < tol;

  const st = [];
  const put = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    if (d[i + 3] === 0 || !hit(i)) return;
    st.push(x, y);
  };
  for (let x = 0; x < w; x++) { put(x, 0); put(x, h - 1); }
  for (let y = 0; y < h; y++) { put(0, y); put(w - 1, y); }
  while (st.length) {
    const y = st.pop(), x = st.pop(), i = (y * w + x) * 4;
    if (d[i + 3] === 0) continue;
    d[i + 3] = 0;
    put(x + 1, y); put(x - 1, y); put(x, y + 1); put(x, y - 1);
  }
  return { d, w, h };
}

/**
 * Label opaque blobs and keep the biggest one, dropping grid crumbs.
 *
 * dropEdge=true also discards any blob touching the image border - that is the
 * white margin, the dark frame and the grid overlay in the full-size renders.
 * Use it ONLY when the subject sits clear of the edge; on a tight hand-crop the
 * subject touches the border itself and would be thrown away.
 */
function isolate({ d, w, h }, dropEdge = false) {
  const lab = new Int32Array(w * h).fill(-1);
  const size = [], edge = [];
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (d[s * 4 + 3] === 0 || lab[s] !== -1) continue;
    const st = [s];
    lab[s] = id;
    let n = 0, touches = false;
    while (st.length) {
      const p = st.pop();
      n++;
      const x = p % w, y = (p / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (lab[q] === -1 && d[q * 4 + 3] > 0) { lab[q] = id; st.push(q); }
      }
    }
    size.push(n); edge.push(touches); id++;
  }
  let best = -1, bestN = 0;
  for (let i = 0; i < id; i++) {
    if (dropEdge && edge[i]) continue;
    if (size[i] > bestN) { bestN = size[i]; best = i; }
  }
  for (let p = 0; p < w * h; p++) if (lab[p] !== best) d[p * 4 + 3] = 0;
  return { d, w, h };
}

function bbox({ d, w, h }) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
  return x1 < 0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/**
 * Downscale + FLATTEN. Two things were wrong before:
 *  - nearest-neighbour on a 300px lossy render samples one arbitrary noisy
 *    pixel per output pixel, so the result is speckle, not pixel art
 *  - nothing quantised the palette, leaving 300+ shades in a 32x32 sprite,
 *    which is exactly what reads as "blurry"
 * Area-average down, then hard-quantise to a handful of colours with no
 * dithering, then snap alpha to 0/255 so there are no soft edges.
 */
const px = (s, w, h) => s.resize(w, h, { kernel: "lanczos3", fit: "fill" });

async function crisp(pipeline, colours = 10) {
  const flat = await pipeline.png({ palette: true, colours, dither: 0 }).toBuffer();
  const { data, info } = await sharp(flat).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) data[i] = data[i] > 128 ? 255 : 0;
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } });
}

async function write(name, s, w, h, colours = 12) {
  await (await crisp(px(s, w, h), colours)).png({ compressionLevel: 9 }).toFile(path.join(OUT, `${name}.png`));
  console.log(`${name}.png  ${w}x${h}`);
}

/** full-size render: subject floats clear of the frame, so drop edge blobs */
const object = (name, img, w, h) => bakeIsolated(name, img, w, h, true);
/** hand-cropped region: the subject touches the crop edge, keep edge blobs */
const tight = (name, img, w, h) => bakeIsolated(name, img, w, h, false);

async function bakeIsolated(name, img, w, h, dropEdge) {
  let p = deFringe(keyGreen(await raw(img)));
  if (dropEdge) p = deGrid(p); // full renders carry the grid overlay
  p = isolate(p, dropEdge);
  const b = bbox(p);
  await write(name, b ? fromRaw(p).extract(b) : fromRaw(p), w, h);
}

/* ---------------------------------------------------- character sheets */

// [col,row] of producer, designer, artist, modeller, sound, coder in the 4x2 source
const PICK = [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [0, 1]];

async function sheet(name, src, inset, tw, th, card) {
  const meta = await load(src).metadata();
  const cw = meta.width / 4, ch = meta.height / 2;
  const parts = [];
  for (const [c, r] of PICK) {
    const region = {
      left: Math.round(c * cw + inset), top: Math.round(r * ch + inset),
      width: Math.round(cw - inset * 2), height: Math.round(ch - inset * 2),
    };
    let p = deFringe(keyGreen(await raw(load(src).extract(region))));
    // the staff cells put each person on a flat tan card, so that needs a
    // colour-matched flood; the portraits are already on green and their hair
    // runs into the cell edge, so they only get the blob filter
    p = isolate(card ? floodCard(p) : p, false);
    const b = bbox(p);
    // CONTAIN, not fill, anchored to the bottom of the cell. fit:"fill" forces
    // a tall subject into a square and squashes it; these renders are already
    // cropped at the chest, so distorting them on top of that is what made the
    // staff look like mangled torsos.
    const one = (b ? fromRaw(p).extract(b) : fromRaw(p)).resize(tw, th, {
      kernel: "lanczos3",
      fit: "contain",
      position: "bottom",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
    parts.push(await (await crisp(one, 9)).png().toBuffer());
  }
  await sharp({ create: { width: tw * 6, height: th, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(parts.map((input, i) => ({ input, left: i * tw, top: 0 })))
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, `${name}.png`));
  console.log(`${name}.png  ${tw * 6}x${th}  (6 frames)`);
}

/* ------------------------------------------------------------ the floor */

/**
 * Build the tile from ONE light and ONE dark check laid out 2x2. Seamless by
 * construction - cropping 4 checks out of the render never lines up exactly and
 * you get a visible seam every 32px across the whole office floor.
 */
async function floorTile() {
  // the grid overlay abuts the card's border, so no flood can isolate it -
  // the card box is read straight off the render instead
  const CARD = { left: 275, top: 268, width: 470, height: 470 };
  const p = await raw(load("floor").extract(CARD));
  const b = { left: 0, top: 0, width: CARD.width, height: CARD.height };
  const { d, w } = p;
  const inset = Math.round(b.width * 0.09); // skip the brown inner border
  const y = b.top + (b.height >> 1);
  const x0 = b.left + inset, x1 = b.left + b.width - inset;

  const lum = (x) => { const i = (y * w + x) * 4; return d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; };
  let mean = 0;
  for (let x = x0; x < x1; x++) mean += lum(x);
  mean /= x1 - x0;

  const runs = [];
  let start = x0, cur = lum(x0) > mean;
  for (let x = x0 + 1; x < x1; x++) {
    const v = lum(x) > mean;
    if (v !== cur) { runs.push({ x: start, len: x - start, light: cur }); start = x; cur = v; }
  }
  runs.push({ x: start, len: x1 - start, light: cur });
  const mid = runs.filter((r) => r.len > 8);
  const k = mid.map((r) => r.len).sort((a, b) => a - b)[mid.length >> 1];
  const pick = (light) => mid.find((r) => r.light === light && r.len >= k * 0.8) ?? mid[0];
  const cell = (r) => ({
    left: Math.round(r.x + r.len / 2 - k / 2), top: Math.round(y - k / 2),
    width: k, height: k,
  });

  const half = 16;
  const light = await px(fromRaw(p).extract(cell(pick(true))), half, half).png().toBuffer();
  const dark = await px(fromRaw(p).extract(cell(pick(false))), half, half).png().toBuffer();
  await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: light, left: 0, top: 0 }, { input: dark, left: half, top: 0 },
      { input: dark, left: 0, top: half }, { input: light, left: half, top: half },
    ])
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, "floor.png"));
  console.log(`floor.png  32x32  (check=${k}px, seamless 2x2)`);
}

/* ------------------------------------------------------------- the desk */

/**
 * The background grid physically touches the desk's outline, so no flood can
 * separate them. Take a clean slice from the left of the desk (well clear of
 * the monitor) and mirror it - the desk is symmetrical, so both end caps come
 * out right.
 */
async function deskSlab() {
  // left of the monitor AND left of the cable, so the mirror stays clean
  const slice = load("desk").extract({ left: 232, top: 266, width: 116, height: 276 });
  const half = await px(slice, 38, 22).png().toBuffer();
  const flipped = await sharp(half).flop().png().toBuffer();
  await sharp({ create: { width: 76, height: 22, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: half, left: 0, top: 0 }, { input: flipped, left: 38, top: 0 }])
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, "desk.png"));
  console.log("desk.png  76x22  (mirrored slab)");
}

/* ------------------------------------------------------------------ run */

await sheet("staff", "staff", 40, 32, 32, true);
await sheet("faces", "faces", 16, 16, 16, false);
await deskSlab();
await tight("monitor", load("desk").extract({ left: 455, top: 140, width: 295, height: 250 }), 28, 20);
await floorTile();
await object("wall", load("wall"), 384, 70);
await object("window", load("window"), 62, 40);
await object("plant", load("plant"), 22, 30);
await object("sofa", load("sofa"), 46, 24);
await object("clock", load("clock"), 18, 18);
await object("shelf", load("shelf"), 54, 44);
await object("panel", load("panel"), 48, 48);

/* ---- optional contact sheet for eyeballing (magenta = transparent) ---- */
if (process.argv.includes("--sheet")) {
  const items = [["staff", 192, 32], ["faces", 96, 16], ["desk", 76, 22], ["monitor", 28, 20],
    ["floor", 32, 32], ["wall", 384, 70], ["window", 62, 40], ["plant", 22, 30],
    ["sofa", 46, 24], ["clock", 18, 18], ["shelf", 54, 44], ["panel", 48, 48]];
  const S = 3, pad = 6, comps = [];
  let y = pad;
  for (const [n, w, h] of items) {
    comps.push({ input: await sharp(`${OUT}/${n}.png`).resize(w * S, h * S, { kernel: "nearest" }).png().toBuffer(), left: pad, top: y });
    y += h * S + pad;
  }
  await sharp({ create: { width: 384 * S + pad * 2, height: y, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } } })
    .composite(comps).png().toFile("contact.png");
  console.log(`contact.png`);
}
