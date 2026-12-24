import { launch, ORIGIN, MESS } from "./lib.mjs";
import { execSync, spawn } from "node:child_process";
const browser = await launch();
const ctx = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 1366, height: 850 } });
const p = await ctx.newPage();
const t0 = Date.now(); const T = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(3);
p.on("request", (r) => { if (/notifications\/stream/.test(r.url())) console.log(T(), "REQ stream"); });
p.on("response", (r) => { if (/notifications\/stream/.test(r.url())) console.log(T(), "RES stream", r.status()); });
p.on("requestfailed", (r) => { if (/notifications\/stream/.test(r.url())) console.log(T(), "FAILED stream", r.failure()?.errorText); });
await p.goto(`${ORIGIN}/m/${MESS}/delivery`); await p.getByText("Live", { exact: true }).waitFor();
const chip = async () => (await p.locator("span.rounded-full").filter({ hasText: /Live|Reconnecting|Connecting|timer/ }).first().innerText().catch(() => "?")).trim();
console.log(T(), "chip:", await chip());
const pid = execSync(`ss -ltnp | grep ':4100 ' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2`).toString().trim();
execSync(`kill -TERM -- -$(ps -o pgid= -p ${pid} | tr -d ' ')`); console.log(T(), "backend killed");
setTimeout(async () => {
  const U = "postgresql://aaharvatika@127.0.0.1:55432/aaharvatika_gps_scratch?sslmode=disable";
  const out = (await import("node:fs")).openSync("/tmp/claude-1000/s/601166000005/scratchpad/gps-backend-4100.log", "w");
  spawn("npx", ["tsx", "src/server.ts"], { cwd: "/home/Sarvesh/aaharvatika-wa-demo/wt-gps/backend", detached: true, stdio: ["ignore", out, out], env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "development", PORT: "4100", DATABASE_URL: U, MIGRATION_DATABASE_URL: U, COOKIE_SECURE: "false", WHATSAPP_PROVIDER: "disabled" } }).unref();
  console.log(T(), "backend restarted");
}, 6000);
for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 2000)); console.log(T(), "chip:", await chip()); }
await browser.close();
