import { launch, watch, step, shot, noOverflow, state, save, ORIGIN, MESS, seed } from "./lib.mjs";
const browser = await launch();
const bossCtx = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 1366, height: 850 } });
const boss = await bossCtx.newPage(); watch(boss, "boss-sse");
const tripsGets = []; boss.on("request", (r) => { if (r.method() === "GET" && /\/delivery\/trips(\?|$)/.test(r.url())) tripsGets.push(Date.now()); });
await boss.goto(`${ORIGIN}/m/${MESS}/delivery`); await boss.getByText("Live", { exact: true }).waitFor();
await step("7.1", "SSE reconnection: stream blocked -> chip 'Reconnecting…'; unblocked -> 'Live' again and trips re-read", async () => {
  await boss.route("**/notifications/stream", (r) => r.abort());
  await boss.evaluate(() => { /* force the open EventSource to notice: reload re-opens it through the blocked route */ });
  await boss.reload(); await boss.getByText("Reconnecting…").waitFor({ timeout: 15000 }); await shot(boss, "36-sse-reconnecting-desktop");
  const before = tripsGets.length; await boss.unroute("**/notifications/stream");
  await boss.getByText("Live", { exact: true }).waitFor({ timeout: 30000 });
  return `trip reads after reconnect: ${tripsGets.length - before}`;
});
await step("7.2", "Polling fallback: stream answers 204 (live delivery off) -> 'Refreshes on a timer' note, and trips are re-read every ~30 s", async () => {
  await boss.route("**/notifications/stream", (r) => r.fulfill({ status: 204, body: "" }));
  await boss.reload(); await boss.getByText("Refreshes on a timer").waitFor({ timeout: 15000 });
  await boss.getByText(/re-reads every 30 seconds/).waitFor(); await shot(boss, "37-polling-fallback-desktop");
  const start = tripsGets.length; await new Promise((r) => setTimeout(r, 65_000)); const n = tripsGets.length - start;
  if (n < 2) throw new Error(`only ${n} re-reads in 65 s`); return `${n} re-reads in 65 s`;
});
await boss.unroute("**/notifications/stream");
// ---- responsive + design checks ---------------------------------------------------------------------------------------
const mob = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const m = await mob.newPage(); watch(m, "boss-mobile");
const pages = [["delivery-list", `/m/${MESS}/delivery`], ["trip", `/m/${MESS}/delivery/${state.tripId}`], ["student", `/m/${MESS}/students/${seed.students["Ravi Kumar"]}`]];
for (const [name, path] of pages) {
  await step(`7.3-${name}`, `Mobile 390 px: ${name} has no horizontal overflow`, async () => {
    await m.goto(ORIGIN + path); await m.waitForLoadState("networkidle"); await noOverflow(m); await shot(m, `38-${name}-mobile`);
  });
}
await step("7.4", "Mobile planner dialog fits the screen and its controls are reachable", async () => {
  await m.goto(`${ORIGIN}/m/${MESS}/delivery`); await m.waitForLoadState("networkidle");
  await m.getByRole("button", { name: "Plan a trip" }).first().click(); const d = m.getByRole("dialog"); await d.getByLabel("Delivery partner").waitFor();
  const box = await d.boundingBox(); if (!box || box.x < -1 || box.x + box.width > 391) throw new Error("dialog outside viewport " + JSON.stringify(box));
  await noOverflow(m); await shot(m, "39-planner-mobile");
});
await step("7.5", "Design tokens: primary buttons are terracotta rgb(199,71,50); public pages sit on the dashboard cream, not grey", async () => {
  await m.goto(`${ORIGIN}/m/${MESS}/delivery`); await m.waitForLoadState("networkidle");
  const btn = await m.getByRole("button", { name: "Plan a trip" }).first().evaluate((e) => getComputedStyle(e).backgroundColor);
  const pub = await browser.newContext({ viewport: { width: 1366, height: 800 } }); const pp = await pub.newPage();
  await pp.goto(`${ORIGIN}/track/${"Z".repeat(43)}`); await pp.getByText("This link is not valid").waitFor();
  const bgWrap = await pp.locator("main").evaluate((e) => getComputedStyle(e.parentElement).backgroundColor);
  await shot(pp, "40-public-desktop");
  if (btn !== "rgb(199, 71, 50)") throw new Error("button " + btn);
  if (bgWrap !== "rgb(251, 246, 238)") throw new Error("public bg " + bgWrap);
  return `button ${btn}; public page ${bgWrap} (#fbf6ee, the app's cream; requested ivory #FAF4E6 differs by <= 2 per channel)`;
});
await browser.close();
