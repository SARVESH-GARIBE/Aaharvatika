import { chromium } from "playwright-core";
import fs from "node:fs";
export const SP = "/tmp/claude-1000/s/601166000005/scratchpad/qa";
export const ORIGIN = "http://127.0.0.1:5180";
export const seed = JSON.parse(fs.readFileSync(`${SP}/seed.out`, "utf8"));
export const MESS = seed.messId;
export const PASS = seed.password;
const rd = (f, d) => (fs.existsSync(`${SP}/${f}`) ? JSON.parse(fs.readFileSync(`${SP}/${f}`, "utf8")) : d);
export const state = rd("state.json", {});
export const save = () => fs.writeFileSync(`${SP}/state.json`, JSON.stringify(state, null, 1));
export const results = rd("results.json", []);
export const logs = rd("logs.json", []);
export const flush = () => { fs.writeFileSync(`${SP}/results.json`, JSON.stringify(results, null, 1)); fs.writeFileSync(`${SP}/logs.json`, JSON.stringify(logs, null, 1)); };
const redact = (s) => String(s).replace(/[A-Za-z0-9_-]{43}/g, "<token>");
export async function launch() { return chromium.launch({ executablePath: "/home/Sarvesh/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome", headless: true, args: ["--no-sandbox"] }); }
export function watch(page, who) {
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push({ who, kind: "console." + m.type(), text: redact(m.text()).slice(0, 300), url: redact(page.url()).replace(ORIGIN, "") }); });
  page.on("pageerror", (e) => logs.push({ who, kind: "pageerror", text: redact(e).slice(0, 300), url: redact(page.url()).replace(ORIGIN, "") }));
  page.on("response", (r) => { if (r.status() >= 400) logs.push({ who, kind: "http", status: r.status(), method: r.request().method(), url: redact(r.url()).replace(ORIGIN, "") }); });
  page.on("requestfailed", (r) => logs.push({ who, kind: "requestfailed", url: redact(r.url()).replace(ORIGIN, ""), why: r.failure()?.errorText }));
}
export async function step(id, name, fn) {
  const t = Date.now();
  try { const note = await fn(); results.push({ id, name, status: "PASS", note: note ?? "", ms: Date.now() - t }); console.log("PASS", id, name, note ?? ""); }
  catch (e) { results.push({ id, name, status: "FAIL", note: String(e.message ?? e).split("\n")[0].slice(0, 300), ms: Date.now() - t }); console.log("FAIL", id, name, "::", String(e.message ?? e).split("\n")[0].slice(0, 300)); }
  flush();
}
export const shot = (page, name, full = false) => page.screenshot({ path: `${SP}/shots/${name}.png`, fullPage: full });
export const noOverflow = async (page) => { const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (o > 1) throw new Error(`horizontal overflow ${o}px`); };
export async function login(page, email) {
  await page.goto(`${ORIGIN}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: false }).first().fill(PASS);
  await page.getByRole("button", { name: /^sign in$/i }).click();
}
