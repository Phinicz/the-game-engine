/** The front door: a genuinely new visitor, no cookies, signing up. */
import puppeteer from "puppeteer";
const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:9222", defaultViewport: null });
const ctx = await browser.createBrowserContext(); // no shared session
const page = await ctx.newPage();
await page.setViewport({ width: 1440, height: 860, deviceScaleFactor: 1 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
page.on("pageerror", (e) => problems.push("PAGEERROR " + e.message));
page.on("console", (m) => m.type() === "error" && problems.push("CONSOLE " + m.text().slice(0, 140)));
page.on("response", (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.url().replace("http://127.0.0.1:3000", "")}`); });
const click = (t) => page.evaluate((t) => {
  const b = [...document.querySelectorAll("button,a")].find((x) => x.textContent.trim() === t);
  if (b) { b.click(); return true; } return false;
}, t);

await page.goto("http://127.0.0.1:3000/", { waitUntil: "networkidle2" });
await wait(1200);
console.log("landing:", await page.evaluate(() => ({
  buttons: [...document.querySelectorAll("button")].map((b) => b.textContent.trim()),
})));
await page.screenshot({ path: "shots/door-1-landing.png" });

console.log("NEW STUDIO:", await click("NEW STUDIO"));
await wait(800);
console.log("form:", await page.evaluate(() => ({
  labels: [...document.querySelectorAll(".lbl")].map((l) => l.textContent.trim()),
  inputs: [...document.querySelectorAll("input")].map((i) => i.type),
})));
await page.screenshot({ path: "shots/door-2-form.png" });

// a plausible mistake first: too-short password
await page.evaluate(() => {
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
  const els = [...document.querySelectorAll("input")];
  set(els[0], "Front Door Studio"); set(els[1], "door@test.local"); set(els[2], "short");
});
await wait(300);
await click("OPEN UP"); await wait(1500);
console.log("short password ->", await page.evaluate(() => document.querySelector(".warnbox")?.textContent ?? "NO MESSAGE SHOWN"));
await page.screenshot({ path: "shots/door-3-badpassword.png" });

// then a real one
const email = `door${Date.now()}@test.local`;
await page.evaluate((email) => {
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
  const els = [...document.querySelectorAll("input")];
  set(els[1], email); set(els[2], "hunter2hunter2");
}, email);
await wait(300);
await click("OPEN UP"); await wait(3000);
console.log("after signup:", await page.evaluate(() => ({
  studio: document.querySelector(".tb-box")?.textContent ?? null,
  menu: [...document.querySelectorAll(".mbtn")].map((b) => b.textContent.trim()),
  producerSays: document.querySelector(".dialog .tx")?.textContent?.slice(0, 80) ?? null,
})));
await page.screenshot({ path: "shots/door-4-in.png" });
console.log("\nPROBLEMS:", [...new Set(problems)].join("\n") || "(none)");
await ctx.close();
await browser.disconnect();
