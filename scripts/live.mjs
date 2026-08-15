/** Look at the studio while it is genuinely mid-build. */
import puppeteer from "puppeteer";
const PID = process.argv[2];
const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:9222", defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 860, deviceScaleFactor: 1 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await page.goto("http://127.0.0.1:3000/", { waitUntil: "networkidle2" });
await page.evaluate(() =>
  fetch("/api/auth", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "login", email: "demo@studio.local", password: "hunter2hunter2" }) }).then((r) => r.json()));
await page.reload({ waitUntil: "networkidle2" });
await wait(1600);
await page.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "GAMES"); b && b.click(); });
await wait(700);
await page.evaluate((pid) => {
  const rows = [...document.querySelectorAll(".opt")];
  const r = rows.find((x) => x.textContent.includes("Emberlight")) ?? rows[0];
  r.click();
}, PID);
await wait(4000);
await page.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "BOARD"); b && b.click(); });
await wait(2500);
console.log(JSON.stringify(await page.evaluate(() => ({
  stopButton: !!document.querySelector(".mbtn.stop"),
  menu: [...document.querySelectorAll(".mbtn")].map((b) => b.textContent.trim()),
  taskRows: document.querySelectorAll(".trow").length,
  retryButtons: [...document.querySelectorAll(".dbtn")].filter((b) => b.textContent.trim() === "RETRY").length,
  logLines: document.querySelectorAll(".dialog .line").length,
  workingDesks: document.querySelectorAll(".station.working").length,
  litScreens: document.querySelectorAll(".screen.busy").length,
}), null, 2)));
await page.screenshot({ path: "shots/live-building.png" });
await page.close();
await browser.disconnect();
