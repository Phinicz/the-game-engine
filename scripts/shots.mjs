/**
 * Dev-only: screenshot every screen of the game so the UI can actually be
 * looked at instead of guessed at. Drives the installed Edge via puppeteer-core
 * (devDependency, never runs at request time).
 *
 *   node scripts/shots.mjs            # all screens -> shots/
 *   node scripts/shots.mjs office     # just one
 */
import puppeteer from "puppeteer";
import { mkdirSync } from "node:fs";

const EDGE = undefined;
const BASE = "http://localhost:3000";
const DIR = "shots";
mkdirSync(DIR, { recursive: true });

const only = process.argv[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  ...(EDGE ? { executablePath: EDGE } : {}),
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--force-device-scale-factor=1",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });

const shot = async (name) => {
  if (only && only !== name) return;
  await page.screenshot({ path: `${DIR}/${name}.png` });
  console.log(`${DIR}/${name}.png`);
};
const click = async (label) => {
  await page.evaluate((t) => {
    const b = [...document.querySelectorAll("button")].find((x) =>
      x.textContent.trim().toUpperCase().startsWith(t),
    );
    b?.click();
  }, label);
  await wait(450);
};
const type = async (sel, value) => {
  await page.evaluate(
    (s, v) => {
      const el = document.querySelector(s);
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    sel,
    value,
  );
  await wait(120);
};

await page.goto(BASE, { waitUntil: "networkidle2" });
await page.evaluate(() => document.fonts.ready);
await wait(500);

// title screen (logged out) - clear any session first
await page.deleteCookie({ name: "ge_session", domain: "localhost" });
await page.reload({ waitUntil: "networkidle2" });
await wait(600);
await shot("01-title");

await click("CONTINUE");
await shot("02-signin");
const inputs = await page.$$(".panel input");
if (inputs.length >= 2) {
  await type(".panel input:nth-of-type(1)", "dev@studio.test");
  const all = await page.$$eval(".panel input", (els) => els.length);
  await page.evaluate(() => {
    const els = document.querySelectorAll(".panel input");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(els[0], "dev@studio.test");
    els[0].dispatchEvent(new Event("input", { bubbles: true }));
    set.call(els[1], "password123");
    els[1].dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait(200);
  void all;
}
await click("SIGN IN");
await wait(1200);
await shot("03-office");

await click("GAMES");
await wait(400);
await page.evaluate(() => {
  const b = [...document.querySelectorAll(".panel button.opt")][0];
  b?.click();
});
await wait(2200);
await shot("04-office-loaded");

await click("STAFF");
await shot("05-staff");
await page.keyboard.press("Escape");
await wait(250);

await click("ASSETS");
await wait(400);
await page.evaluate(() => document.querySelectorAll(".panel button.opt")[1]?.click());
await wait(600);
await shot("06-assets");
await page.keyboard.press("Escape");
await wait(250);

await click("NEW GAME");
await type(".panel textarea", "A neon courier races across the rooftops of a drowned city.");
await shot("07-wizard-pitch");
await click("NEXT");
await shot("08-wizard-genre");
await page.keyboard.press("Escape");
await wait(250);

await click("GAMES");
await shot("09-games");
await page.keyboard.press("Escape");
await wait(250);

// release panel: reopen a shipped project so it pops
await click("GAMES");
await wait(300);
await page.evaluate(() => document.querySelectorAll(".panel button.opt")[0]?.click());
await wait(3000);
await shot("10-release");

await browser.close();
console.log("done");
