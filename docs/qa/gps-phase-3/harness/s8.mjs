import { launch, watch, step, shot, state, ORIGIN, MESS } from "./lib.mjs";
import { execSync } from "node:child_process";
const browser = await launch();
const ctx = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 1366, height: 850 } });
const boss = await ctx.newPage(); watch(boss, "boss-drop");
const gets = []; boss.on("request", (r) => { if (r.method() === "GET" && /\/delivery\/trips(\?|$)/.test(r.url())) gets.push(Date.now()); });
await boss.goto(`${ORIGIN}/m/${MESS}/delivery`); await boss.getByText("Live", { exact: true }).waitFor();
await step("7.6", "Real mid-session drop: backend stops -> 'Reconnecting…'; backend returns -> 'Live' and the trips are re-read automatically", async () => {
  const pid = execSync(`ss -ltnp | grep ':4100 ' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2`).toString().trim();
  const pgid = execSync(`ps -o pgid= -p ${pid}`).toString().trim();
  execSync(`kill -TERM -- -${pgid}`); // my own backend only (started by this QA run)
  await boss.getByText("Reconnecting…").waitFor({ timeout: 20000 }); await shot(boss, "41-sse-dropped-desktop");
  const U = "postgresql://aaharvatika@127.0.0.1:55432/aaharvatika_gps_scratch?sslmode=disable";
  execSync(`cd /home/Sarvesh/aaharvatika-wa-demo/wt-gps/backend && env -i PATH="$PATH" HOME="$HOME" NODE_ENV=development PORT=4100 DATABASE_URL='${U}' MIGRATION_DATABASE_URL='${U}' COOKIE_SECURE=false WHATSAPP_PROVIDER=disabled setsid nohup npx tsx src/server.ts > /tmp/claude-1000/s/601166000005/scratchpad/gps-backend-4100.log 2>&1 &`, { shell: "/bin/bash" });
  const before = gets.length;
  await boss.getByText("Live", { exact: true }).waitFor({ timeout: 80000 });
  await new Promise((r) => setTimeout(r, 2000));
  return `trip list re-reads after reconnect: ${gets.length - before}`;
});
await browser.close();
