/**
 * Static mock of the isometric office, so the layout can be judged and
 * corrected before any of it is wired into CSS. Writes shots/room2x.png.
 *
 *   node scripts/roommock.mjs
 */
import sharp from "sharp";
import path from "node:path";

const A = "public/sprites/iso";
const P = "public/sprites/props";
const W = 660, H = 264;          // the app's real room box at 1280x720
const TW = 96, TH = 48;          // floor tile
const WALL_H = 104;
const FLOOR_TOP = WALL_H - 6;

const img = (dir, n) => path.join(dir, `${n}.png`);
const layers = [];
const put = async (dir, n, x, y) => {
  layers.push({ input: await sharp(img(dir, n)).toBuffer(), left: Math.round(x), top: Math.round(y) });
};

/* floor */
const tile = await sharp(img(A, "floor-tile")).toBuffer();
for (let y = FLOOR_TOP; y < H - TH + 1; y += TH)
  for (let x = 0; x < W; x += TW) layers.push({ input: tile, left: x, top: y });

/* wall band */
const slice = await sharp(img(A, "wall-band")).toBuffer();
for (let x = 0; x < W; x++) layers.push({ input: slice, left: x, top: 0 });

/* wall decor - the ones I draw, flat against the band */
await put(P, "window", 70, 26);
await put(P, "poster", 250, 24);
await put(P, "clock", 400, 32);

/* desks + staff.
   This desk has its keyboard on the LEFT, and the characters face RIGHT with
   their hands out to the right - so the worker sits to the desk's LEFT and
   their hands land on the keyboard. The desk is further from the camera, so it
   paints first and the person overlaps it. */
const staff = await sharp(img(A, "staff-type-a")).metadata();
const FW = staff.width / 6, FH = staff.height;
const frame = async (i) =>
  await sharp(img(A, "staff-type-a")).extract({ left: i * FW, top: 0, width: FW, height: FH }).toBuffer();

const DESK_AT = [8, 0];      // desk offset within a station
const CHAR_AT = [0, 14];     // person offset within a station
const ORIGIN = [18, 92];

for (let row = 0; row < 2; row++)
  for (let col = 0; col < 3; col++) {
    const i = row * 3 + col;
    const x = ORIGIN[0] + col * 200 + row * 40;
    const y = ORIGIN[1] + row * 74;
    await put(A, "desk", x + DESK_AT[0], y + DESK_AT[1]);
    layers.push({ input: await frame(i), left: Math.round(x + CHAR_AT[0]), top: Math.round(y + CHAR_AT[1]) });
  }

/* floor props around the edges */
await put(A, "plant", 2, H - 66);
await put(A, "sofa", W - 84, H - 70);
await put(A, "cooler", 172, FLOOR_TOP - 4);
await put(A, "cabinet", 336, FLOOR_TOP - 6);

await sharp({ create: { width: W, height: H, channels: 4, background: { r: 20, g: 22, b: 34, alpha: 1 } } })
  .composite(layers).png().toFile("shots/room.png");

const S = 2;
await sharp("shots/room.png").resize(W * S, H * S, { kernel: "nearest" }).png().toFile("shots/room2x.png");
console.log(`shots/room2x.png  ${W * S}x${H * S}`);
