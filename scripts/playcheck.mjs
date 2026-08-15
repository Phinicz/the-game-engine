/**
 * Does the generated game actually boot?
 *
 *   node scripts/playcheck.mjs "<playUrl from the poll endpoint>"
 *
 * The studio can report a shipped project whose index.html references six
 * files that do not exist - it looks identical in the office either way. This
 * loads the real URL in a real browser and reports the two things that matter:
 * what 404'd, and whether anything threw. Exit code 1 if either.
 *
 * ponytail: no test framework. One script, one assertion, run it when a
 * project ships.
 */
import puppeteer from "puppeteer";
import { existsSync } from "node:fs";

// This box runs PCBlocker: bundled Chromium never starts, only Edge is allowed.
// Drive the installed Edge, same as scripts/shots.mjs needs to.
const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);

const url = process.argv[2];
if (!url) {
  console.error('usage: node scripts/playcheck.mjs "http://127.0.0.1:3000/api/play/<id>/<token>/index.html"');
  process.exit(2);
}

const browser = await puppeteer.launch({
  ...(EDGE ? { executablePath: EDGE } : {}),
  headless: true,
  // a private profile dir stops Edge from handing the URL to a running instance
  // and exiting 0 (which puppeteer sees as an instant crash)
  userDataDir: process.env.TEMP + "/ge-playcheck-profile",
  args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage();

const broken = [];
const logs = [];
page.on("requestfailed", (r) => broken.push(`${r.url().split("/").pop()} ${r.failure()?.errorText}`));
page.on("response", (r) => r.status() >= 400 && broken.push(`${r.url().split("/").pop()} HTTP ${r.status()}`));
page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
page.on("pageerror", (e) => logs.push("threw: " + e.message));

await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
await new Promise((r) => setTimeout(r, 1500));

const seen = await page.evaluate(() => ({
  text: document.body.innerText.trim().slice(0, 200),
  images: [...document.images].map((i) => `${i.src.split("/").pop()} ${i.naturalWidth}x${i.naturalHeight}`),
  canvas: document.querySelector("canvas") ? `${document.querySelector("canvas").width}x${document.querySelector("canvas").height}` : null,
  audio: [...document.querySelectorAll("audio")].length,
}));
await browser.close();

console.log("text    :", seen.text || "(none)");
console.log("images  :", seen.images.join(", ") || "(none)");
console.log("canvas  :", seen.canvas ?? "(none)");
console.log("errors  :", logs.join(" | ") || "(clean)");
console.log("broken  :", broken.join(", ") || "(none)");
process.exit(broken.length || logs.length ? 1 : 0);
