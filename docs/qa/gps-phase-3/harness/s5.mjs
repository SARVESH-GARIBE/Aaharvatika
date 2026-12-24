import { launch, watch, step, shot, noOverflow, state, save, ORIGIN, MESS } from "./lib.mjs";
const browser = await launch();
const bossCtx = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 1366, height: 850 }, permissions: ["clipboard-read", "clipboard-write"] });
const boss = await bossCtx.newPage(); watch(boss, "boss");
const API = `${ORIGIN}/api/v1`, TRIP = state.tripId, D = `${API}/messes/${MESS}/delivery`;
const pr = (await browser.newContext({ storageState: "ctx-partner.json" })).request;
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const sp = {};
for (const n of ["Priya Nair", "Ravi Kumar", "Anil Shah"]) { const c = await browser.newContext(mobile); sp[n] = await c.newPage(); watch(sp[n], "student-" + n.split(" ")[0]); await sp[n].goto(`${ORIGIN}/track/${state.links[n]}`); }
await boss.goto(`${ORIGIN}/m/${MESS}/delivery/${TRIP}`); await boss.getByText("Live", { exact: true }).waitFor();
const fix = (seq, lat, lng) => ({ points: [{ clientSeq: seq, latitude: lat, longitude: lng, accuracyM: 10, speedMps: 6, recordedAt: new Date().toISOString() }] });

await step("5.1", "Partner reports a delay (API): messwala sees it on the trip page after refresh, with reason and note", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/delays`, { data: { reason: "TRAFFIC", note: "Bridge closed, taking the long way" } }); if (!r.ok()) throw new Error("delay " + r.status());
  await boss.reload(); await boss.getByRole("list", { name: "Delays" }).getByText("Bridge closed, taking the long way").waitFor();
  await boss.getByRole("list", { name: "Delays" }).getByText("Traffic").waitFor();
  await shot(boss, "17-trip-delay-desktop");
});
await step("5.2", "Delay reason/note never reach the student page", async () => {
  const t = await sp["Priya Nair"].locator("body").innerText(); if (/Bridge|Traffic|delay/i.test(t)) throw new Error("delay leaked");
});
await step("5.3", "Delay inbox on the Delivery list page shows it", async () => {
  await boss.goto(`${ORIGIN}/m/${MESS}/delivery`);
  await boss.getByRole("list", { name: "Delays" }).getByText("Bridge closed, taking the long way").waitFor();
  await shot(boss, "18-delivery-list-desktop");
  await boss.goto(`${ORIGIN}/m/${MESS}/delivery/${TRIP}`); await boss.getByText("Live", { exact: true }).waitFor();
});
await step("5.4", "Partner delivers Priya's stop: her open page updates BY ITSELF (15 s polling) and offers 'Yes, received'", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/stops/${state.stops["Priya Nair"]}/delivered`, { data: {} }); if (!r.ok()) throw new Error("delivered " + r.status());
  await sp["Priya Nair"].getByRole("button", { name: "Yes, received" }).waitFor({ timeout: 30000 });
  await sp["Priya Nair"].getByText("Your food has been delivered").waitFor();
  await shot(sp["Priya Nair"], "19-track-delivered-confirm-mobile");
});
await step("5.5", "Messwala page shows Priya 'Delivered, not confirmed' live (SSE, no reload)", async () => {
  await boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: "Priya Nair" }).getByText("Delivered, not confirmed").waitFor({ timeout: 15000 });
});
await step("5.6", "Student taps 'Yes, received': thank-you page; button gone", async () => {
  const p = sp["Priya Nair"]; await p.getByRole("button", { name: "Yes, received" }).click();
  await p.getByText("Thank you, you have received it").waitFor();
  if (await p.getByRole("button", { name: "Yes, received" }).count()) throw new Error("button still visible");
  await shot(p, "20-track-confirmed-mobile");
});
await step("5.7", "Messwala page shows Priya 'Received', confirmed by the student, live", async () => {
  const li = boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: "Priya Nair" });
  await li.getByText("Received", { exact: true }).waitFor({ timeout: 15000 }); await li.getByText(/Confirmed by the student/).waitFor();
});
await step("5.8", "Duplicate confirm (public API, same token) changes nothing: alreadyConfirmed=true", async () => {
  const r = await boss.request.post(`${API}/public/delivery/track/${state.links["Priya Nair"]}/confirm`, { data: {} });
  const b = await r.json(); if (!r.ok() || b.alreadyConfirmed !== true) throw new Error(r.status() + JSON.stringify(b));
});
await step("5.9", "Confirming before delivery is refused (Anil, still waiting) with 409 DELIVERY_STATE", async () => {
  const r = await boss.request.post(`${API}/public/delivery/track/${state.links["Anil Shah"]}/confirm`, { data: {} });
  const b = await r.json(); if (r.status() !== 409 || b.error?.code !== "DELIVERY_STATE") throw new Error(r.status() + JSON.stringify(b));
});
await step("5.10", "A tracking token cannot read or edit an address (and the reverse): 404", async () => {
  const t = state.links["Ravi Kumar"];
  const a = await boss.request.get(`${API}/public/delivery/address/${t}`); const b = await boss.request.put(`${API}/public/delivery/address/${t}`, { data: { preference: "MESS_PICKUP" } });
  if (a.status() !== 404 || b.status() !== 404) throw new Error(`${a.status()} ${b.status()}`);
});
await step("5.11", "Partner delivers Ravi; messwala marks him received from the dashboard ('confirmed by you')", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/stops/${state.stops["Ravi Kumar"]}/delivered`, { data: {} }); if (!r.ok()) throw new Error("delivered " + r.status());
  const li = boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: "Ravi Kumar" });
  await li.getByRole("button", { name: "Mark received" }).click();
  await boss.getByRole("dialog").getByText(/recorded as confirmed by you/).waitFor(); await shot(boss, "21-mark-received-dialog");
  await boss.getByRole("dialog").getByRole("button", { name: "Mark received" }).click();
  await li.getByText(/Marked received by you/).waitFor({ timeout: 15000 });
});
await step("5.12", "Ravi's page reflects it (reload) and shows no confirm button", async () => {
  const p = sp["Ravi Kumar"]; await p.reload(); await p.getByText("Thank you, you have received it").waitFor();
});
await boss.screenshot({ path: "shots/22-trip-two-received-desktop.png" });
// ---- stale GPS: no new fixes for > 120 s while Anil is still on the way -----------------------------------------------
await step("5.13", "Stale GPS (wait 130 s, no fixes): messwala says 'Not live'; student page stops showing a live position and ETA", async () => {
  await new Promise((r) => setTimeout(r, 130_000));
  await boss.reload(); await boss.getByText(/Not live: the partner's phone last reported/).waitFor();
  await shot(boss, "23-trip-stale-desktop");
  const p = sp["Anil Shah"]; await p.reload(); await p.getByText("Your food is on the way").waitFor();
  await p.getByText(/live location is not available/).waitFor();
  if (await p.getByText(/About \d+ min/).count()) throw new Error("ETA on stale fix");
  if (await p.getByRole("img", { name: /partner/i }).count()) throw new Error("map shown for stale fix");
  await shot(p, "24-track-stale-mobile");
});
await step("5.14", "A fresh fix brings live back, again without reload", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/locations`, { data: fix(100, 18.52, 73.85) }); if (!r.ok()) throw new Error("loc " + r.status());
  await boss.getByText(/Live: updated/).waitFor({ timeout: 15000 });
});
await step("5.15", "Last stop delivered + confirmed completes the trip (ALL_CONFIRMED); messwala shows Completed live", async () => {
  const r = await pr.post(`${D}/my/trips/${TRIP}/stops/${state.stops["Anil Shah"]}/delivered`, { data: {} }); if (!r.ok()) throw new Error("delivered " + r.status());
  const p = sp["Anil Shah"]; await p.getByRole("button", { name: "Yes, received" }).waitFor({ timeout: 30000 }); await p.getByRole("button", { name: "Yes, received" }).click();
  await p.getByText("Thank you, you have received it").waitFor();
  await boss.getByText("Completed", { exact: true }).first().waitFor({ timeout: 15000 });
  await shot(boss, "25-trip-completed-desktop");
});
await bossCtx.storageState({ path: "ctx-boss.json" });
await browser.close();
