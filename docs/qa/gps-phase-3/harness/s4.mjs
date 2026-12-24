import { launch, watch, step, shot, noOverflow, login, state, save, ORIGIN, MESS, seed, PASS } from "./lib.mjs";
const browser = await launch();
const bossCtx = await browser.newContext({ viewport: { width: 1366, height: 850 }, permissions: ["clipboard-read", "clipboard-write"] });
const boss = await bossCtx.newPage(); watch(boss, "boss");
const API = `${ORIGIN}/api/v1`, TRIP = state.tripId, D = `${API}/messes/${MESS}/delivery`;
await step("4.1", "Messwala signs in again and opens the existing planned trip", async () => {
  await login(boss, seed.boss); await boss.waitForURL(new RegExp(`/m/${MESS}/`));
  await boss.goto(`${ORIGIN}/m/${MESS}/delivery/${TRIP}`);
  await boss.getByRole("list", { name: "Stops" }).waitFor();
  await shot(boss, "10-trip-planned-desktop", true);
});
await step("4.2", "Planner: server's specific reason is shown for a student who chose pickup (Meera)", async () => {
  await boss.goto(`${ORIGIN}/m/${MESS}/delivery`);
  await boss.getByRole("button", { name: "Plan a trip" }).first().click();
  const dlg = boss.getByRole("dialog");
  await dlg.getByLabel("Delivery partner").selectOption({ label: "Sunil Pawar" });
  await dlg.getByLabel("Add students").fill("Meera");
  await dlg.getByRole("list", { name: "Students to add" }).locator("li", { hasText: "Meera Iyer" }).getByRole("button", { name: "Add" }).click();
  await dlg.getByRole("button", { name: "Create trip" }).click();
  const a = dlg.getByText(/not chosen home delivery/); await a.waitFor();
  const msg = (await dlg.getByRole("alert").first().innerText()).replace(/\s+/g, " ");
  await shot(boss, "09-planner-refusal");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  return msg.slice(0, 120);
});
await boss.goto(`${ORIGIN}/m/${MESS}/delivery/${TRIP}`);
await boss.getByRole("list", { name: "Stops" }).waitFor();
for (const name of ["Priya Nair", "Ravi Kumar", "Anil Shah"]) {
  await step(`4.3-${name.split(" ")[0]}`, `Issue (re-issue) a tracking link for ${name}; copy matches`, async () => {
    const row = boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: name });
    await row.getByRole("button", { name: "Tracking link" }).click();
    const dlg = boss.getByRole("dialog");
    const url = await dlg.getByLabel("Link").inputValue();
    await dlg.getByRole("button", { name: "Copy link" }).click();
    if ((await boss.evaluate(() => navigator.clipboard.readText())) !== url) throw new Error("clipboard mismatch");
    state.links ??= {}; state.links[name] = url.split("/").pop(); save();
    if (name === "Priya Nair") await shot(boss, "11-tracking-link-dialog");
    await dlg.getByRole("button", { name: "Done" }).click();
  });
}
// ---- students (mobile, signed out) -------------------------------------------------------------------------------
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const sCtx = {};
const sPage = {};
for (const n of ["Priya Nair", "Ravi Kumar", "Anil Shah"]) { sCtx[n] = await browser.newContext(mobile); sPage[n] = await sCtx[n].newPage(); watch(sPage[n], "student-" + n.split(" ")[0]); }
await step("4.4", "Student page before the run starts: planned status, no ETA, no map, no phone/partner data", async () => {
  const p = sPage["Priya Nair"];
  await p.goto(`${ORIGIN}/track/${state.links["Priya Nair"]}`);
  await p.getByText("Your delivery is planned").waitFor();
  if (await p.getByText(/About \d+ min/).count()) throw new Error("ETA shown before start");
  if (await p.getByRole("img", { name: /partner/i }).count()) throw new Error("map before start");
  const t = await p.locator("body").innerText();
  if (/\+91|98123|Sunil/.test(t)) throw new Error("sensitive text on public page");
  await noOverflow(p); await shot(p, "12-track-planned-mobile");
  return (await p.locator("h1").innerText()) + " / " + (await p.getByText("Hi ").first().innerText());
});
// ---- partner (API; no Android app yet) ---------------------------------------------------------------------------
const pCtx = await browser.newContext(); const pr = pCtx.request;
const j = async (r) => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
await step("4.5", "Partner (API) signs in and sees only their own trip; messwala routes are refused (403)", async () => {
  const l = await pr.post(`${API}/auth/login`, { data: { email: seed.partner, password: PASS } }); if (!l.ok()) throw new Error("login " + l.status());
  const mine = await j(await pr.get(`${D}/my/trips`)); if (!mine.items?.some((t) => t.id === TRIP)) throw new Error("own trip missing");
  const no = await pr.get(`${D}/trips`); if (no.status() !== 403) throw new Error("partner reached manage route: " + no.status());
  const no2 = await pr.get(`${API}/messes/${MESS}/students`); if (no2.status() !== 403) throw new Error("partner reached students: " + no2.status());
  state.stops = Object.fromEntries(mine.items.find((t) => t.id === TRIP).stops.map((s) => [s.studentName, s.id])); save();
});
const stopsBefore = await boss.getByRole("list", { name: "Stops" }).innerText();
const fixes = (from, n, lat0, lng, speed = 6) => ({ points: Array.from({ length: n }, (_, i) => ({ clientSeq: from + i, latitude: +(lat0 + i * 0.0004).toFixed(6), longitude: lng, accuracyM: 10, speedMps: speed, recordedAt: new Date(Date.now() - (n - 1 - i) * 8000).toISOString() })) });
await step("4.6", "SSE: Start trip -> messwala trip page flips to 'On the road' with NO reload", async () => {
  await boss.getByText("Live", { exact: true }).waitFor({ timeout: 15000 });
  const r = await pr.post(`${D}/my/trips/${TRIP}/start`, { data: {} }); if (!r.ok()) throw new Error("start " + r.status() + " " + (await r.text()).slice(0, 120));
  await boss.getByText("On the road", { exact: true }).first().waitFor({ timeout: 15000 });
});
await step("4.7", "SSE: GPS fixes -> messwala page shows a live partner position and map without reload", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/locations`, { data: fixes(1, 5, 18.54, 73.8076) }); if (!r.ok()) throw new Error("loc " + r.status() + " " + (await r.text()).slice(0, 120));
  await boss.getByText(/Live: updated/).waitFor({ timeout: 15000 });
  await boss.getByRole("img", { name: "Delivery partner and stops" }).waitFor();
  await shot(boss, "13-trip-live-desktop", true);
});
await step("4.8", "Student next in line (Priya): on the way, ETA 'About N min', map, 'You are next'", async () => {
  const p = sPage["Priya Nair"]; await p.reload();
  await p.getByText("Your food is on the way").waitFor();
  const eta = await p.getByText(/About \d+ min/).innerText();
  await p.getByRole("img", { name: "You and the delivery partner" }).waitFor();
  await p.getByText("You are next.").waitFor();
  await noOverflow(p); await shot(p, "14-track-ontheway-eta-mobile", true);
  return eta;
});
await step("4.9", "Student with others ahead (Ravi): no ETA, honest reason, '1 delivery before yours'", async () => {
  const p = sPage["Ravi Kumar"]; await p.goto(`${ORIGIN}/track/${state.links["Ravi Kumar"]}`);
  await p.getByText("Your food is on the way").waitFor();
  await p.getByText("1 delivery before yours.").waitFor();
  await p.getByText(/Other deliveries come first/).waitFor();
  if (await p.getByText(/About \d+ min/).count()) throw new Error("ETA shown with stops ahead");
  await shot(p, "15-track-stops-ahead-mobile");
});
await step("4.10", "Student with no map location (Anil): no ETA, says why, no destination marker", async () => {
  const p = sPage["Anil Shah"]; await p.goto(`${ORIGIN}/track/${state.links["Anil Shah"]}`);
  await p.getByText("Your food is on the way").waitFor();
  await p.getByText(/no map location/).waitFor();
  if (await p.getByText(/About \d+ min/).count()) throw new Error("ETA without destination");
  await shot(p, "16-track-no-destination-mobile");
});
await bossCtx.storageState({ path: "ctx-boss.json" });
await pCtx.storageState({ path: "ctx-partner.json" });
for (const n of Object.keys(sCtx)) await sCtx[n].storageState({ path: `ctx-s-${n.split(" ")[0]}.json` });
await browser.close();
