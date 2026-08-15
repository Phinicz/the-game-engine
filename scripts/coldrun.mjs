/**
 * A brand new user, start to finish, with everything that goes wrong recorded.
 *   node scripts/coldrun.mjs
 */
import puppeteer from "puppeteer";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("shots", { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:9222", defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 860, deviceScaleFactor: 1 });

const problems = [];
page.on("pageerror", (e) => problems.push("PAGEERROR " + e.message));
page.on("console", (m) => m.type() === "error" && problems.push("CONSOLE " + m.text().slice(0, 160)));
page.on("response", (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.url().replace("http://127.0.0.1:3000", "")}`); });

const shot = async (n) => { await wait(600); await page.screenshot({ path: `shots/cold-${n}.png` }); console.log("shot", n); };
const click = (t) => page.evaluate((t) => {
  const b = [...document.querySelectorAll("button,a")].find((x) => x.textContent.trim() === t);
  if (b) { b.click(); return true; } return false;
}, t);
const setVal = (sel, v) => page.evaluate((sel, v) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, sel, v);

await page.goto("http://127.0.0.1:3000/", { waitUntil: "networkidle2" });
await wait(1200);
await shot("1-title");

// sign up cold
const email = `cold${Date.now()}@test.local`;
await click("NEW STUDIO"); await wait(600);
await shot("2-signup");
console.log("signup fields:", await page.evaluate((email) => {
  const set = (el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const els = [...document.querySelectorAll("input.inp, textarea.inp")].filter((e) => e.type !== "file");
  const vals = els.length >= 3 ? ["Cold Studio", email, "hunter2hunter2"] : [email, "hunter2hunter2"];
  els.forEach((el, i) => vals[i] !== undefined && set(el, vals[i]));
  return els.map((e) => e.type || e.tagName);
}, email));
await wait(400);
await click("OPEN UP"); await wait(2500);
await shot("3-first-office");

// pitch
await click("NEW GAME"); await wait(700);
await setVal("textarea", "A one-button game where a firefly lights up dark rooms to find its way home.");
await wait(400);
await click("MAKE IT");
await wait(6000);
await shot("4-just-started");

// watch it build
for (let i = 0; i < 14; i++) {
  await wait(30000);
  const s = await page.evaluate(() => ({
    running: !!document.querySelector(".mbtn.stop"),
    tasks: [...document.querySelectorAll(".trow")].length,
    last: document.querySelector(".dialog .line:last-of-type")?.textContent?.slice(0, 90) ?? "",
  }));
  console.log(`t+${(i + 1) * 30}s`, JSON.stringify(s));
  if (i === 3) await shot("5-mid-build");
  if (!s.running && i > 2) break;
}
await shot("6-finished");

// what can you do with the result?
await click("PLAY"); await wait(9000); await shot("7-play");
await page.evaluate(() => { const t = [...document.querySelectorAll(".tab")].find((x) => x.textContent.includes("FILES")); if (t) t.click(); });
await wait(2000); await shot("8-files");

writeFileSync("shots/cold-problems.txt", problems.join("\n") || "(none)");
console.log("\n==== PROBLEMS ====");
console.log([...new Set(problems)].join("\n") || "(none)");
await page.close();
await browser.disconnect();
