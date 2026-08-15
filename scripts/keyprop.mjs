/**
 * Green-screen a prop render into a trimmed PNG with clean alpha.
 *
 *   node scripts/keyprop.mjs <in.jpeg> <out-name> [maxWidth]
 *
 * Keys on SATURATION, not "is it greenish": the naive test eats every dark
 * outline that happens to lean green, and pixel art is mostly outline. Then
 * trims to content so the sprite's box is the sprite, not the canvas it was
 * rendered on.
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";

const [src, name, maxW] = process.argv.slice(2);
if (!src || !name) {
  console.error("usage: node scripts/keyprop.mjs <in.jpeg> <out-name> [maxWidth]");
  process.exit(2);
}
mkdirSync("public/sprites/props", { recursive: true });

const img = sharp(src).ensureAlpha();
const { width, height } = await img.metadata();
const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
const ch = info.channels;

let minX = width, minY = height, maxX = -1, maxY = -1;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * ch;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx === 0 ? 0 : (mx - mn) / mx;
    // green screen: green is the max channel, strongly saturated, and bright
    const isKey = g === mx && sat > 0.45 && g > 90 && g - Math.max(r, b) > 40;
    if (isKey) {
      data[i + 3] = 0;
    } else if (data[i + 3] > 0) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
}
if (maxX < 0) { console.error("everything got keyed out - loosen the test"); process.exit(1); }

const w = maxX - minX + 1, h = maxY - minY + 1;
let out = sharp(data, { raw: { width, height, channels: ch } }).extract({ left: minX, top: minY, width: w, height: h });
const target = Number(maxW) || 0;
if (target && w > target) {
  out = out.resize({ width: target, kernel: "nearest" }); // keep the pixels crisp
}
const file = `public/sprites/props/${name}.png`;
const meta = await out.png().toFile(file);
console.log(`${name}: keyed ${width}x${height} -> trimmed ${w}x${h} -> ${meta.width}x${meta.height}  ${file}`);
