import { launch, watch, step, shot, noOverflow, state, save, ORIGIN, MESS, seed } from "./lib.mjs";
import { execFileSync } from "node:child_process";
const psql = (sql) => execFileSync("psql", ["postgresql://aaharvatika@127.0.0.1:55432/aaharvatika_gps_scratch?sslmode=disable", "-Atc", sql]).toString().trim();
const browser = await launch();
const API = `${ORIGIN}/api/v1`;
const bossCtx = await browser.newContext({ storageState: "ctx-boss.json", viewport: { width: 1366, height: 850 }, permissions: ["clipboard-read", "clipboard-write"] });
const boss = await bossCtx.newPage(); watch(boss, "boss");
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const MEERA = seed.students["Meera Iyer"];
const stu = await browser.newContext({ ...mobile, geolocation: { latitude: 18.5204, longitude: 73.8567 }, permissions: ["geolocation"] });
const sp = await stu.newPage(); watch(sp, "student-Meera");

await step("6.1", "Messwala: student page Delivery card -> 'Send address link' (shown once, copy works)", async () => {
  await boss.goto(`${ORIGIN}/m/${MESS}/students/${MEERA}`);
  const card = boss.getByRole("region", { name: "Delivery" }); await card.getByText("Collects from the mess").waitFor();
  await shot(boss, "26-student-delivery-card-desktop");
  await card.getByRole("button", { name: "Send address link" }).click();
  const dlg = boss.getByRole("dialog"); const url = await dlg.getByLabel("Link").inputValue();
  if (!new RegExp(`^${ORIGIN}/delivery-address/[A-Za-z0-9_-]{43}$`).test(url)) throw new Error("shape " + url.slice(0, 50));
  await dlg.getByRole("button", { name: "Copy link" }).click(); if ((await boss.evaluate(() => navigator.clipboard.readText())) !== url) throw new Error("clipboard");
  state.addrToken = url.split("/").pop(); save(); await dlg.getByRole("button", { name: "Done" }).click();
});
await step("6.2", "Student address page (mobile): validation blocks an empty home address, nothing is sent", async () => {
  await sp.goto(`${ORIGIN}/delivery-address/${state.addrToken}`); await sp.getByText("You have not saved an address yet.").waitFor();
  await shot(sp, "27-address-initial-mobile");
  await sp.getByRole("radio", { name: /Deliver to my address/ }).check();
  let puts = 0; sp.on("request", (r) => { if (r.method() === "PUT") puts++; });
  await sp.getByRole("button", { name: "Save address" }).click(); await sp.getByText(/is required for home delivery/).first().waitFor();
  if (puts) throw new Error("PUT sent despite invalid form");
  await noOverflow(sp); await shot(sp, "28-address-validation-mobile", true);
});
await step("6.3", "Student fills the address, taps 'Use my current location' (pins it), saves: 'Saved.'", async () => {
  await sp.getByLabel("Room, flat or address line").fill("D-9 Green Park"); await sp.getByLabel("Area").fill("Baner"); await sp.getByLabel("City").fill("Pune"); await sp.getByLabel("PIN code").fill("411045");
  await sp.getByLabel("Delivery instructions (optional)").fill("Ring twice");
  await sp.getByRole("button", { name: "Use my current location" }).click(); await sp.getByText(/Pinned at 18\.520400, 73\.856700/).waitFor();
  await sp.getByRole("button", { name: "Save address" }).click(); await sp.getByText("Saved.").waitFor();
  await shot(sp, "29-address-saved-mobile", true);
});
await step("6.4", "Messwala sees the student's address and 'Map location set' (reload)", async () => {
  await boss.reload(); const card = boss.getByRole("region", { name: "Delivery" });
  await card.getByText("D-9 Green Park, Baner, Pune, 411045").waitFor(); await card.getByText(/Map location set/).waitFor();
  await shot(boss, "30-student-delivery-card-filled-desktop");
});
await step("6.5", "Messwala edits the address in the dialog; the student's link then shows the new value", async () => {
  const card = boss.getByRole("region", { name: "Delivery" }); await card.getByRole("button", { name: "Edit address" }).click();
  const dlg = boss.getByRole("dialog"); const f = dlg.getByLabel("Room, flat or address line"); await f.fill("D-10 Green Park");
  await shot(boss, "31-address-edit-dialog-desktop");
  await dlg.getByRole("button", { name: "Save address" }).click(); await card.getByText(/D-10 Green Park/).waitFor();
  await sp.reload(); if ((await sp.getByLabel("Room, flat or address line").inputValue()) !== "D-10 Green Park") throw new Error("student sees old value");
});
await step("6.6", "Withdraw the address link from the dashboard: the student's page and a save both fail as 'not valid'", async () => {
  const card = boss.getByRole("region", { name: "Delivery" }); await card.getByRole("button", { name: "Withdraw link" }).click();
  await boss.getByRole("dialog").getByRole("button", { name: "Withdraw link" }).click(); await boss.getByText("Link withdrawn. It no longer works.").waitFor();
  await sp.reload(); await sp.getByText("This link is not valid").waitFor(); await shot(sp, "32-address-revoked-mobile");
  const put = await boss.request.put(`${API}/public/delivery/address/${state.addrToken}`, { data: { preference: "MESS_PICKUP" } }); if (put.status() !== 404) throw new Error("PUT " + put.status());
});
const anon = await browser.newContext(mobile); const ap = await anon.newPage(); watch(ap, "anon");
const fake = "Z".repeat(43);
await step("6.7", "Invalid links: unknown token and malformed token on both pages say 'not valid' (no crash, no sign-in redirect)", async () => {
  for (const u of [`/track/${fake}`, `/delivery-address/${fake}`, `/track/abc`, `/delivery-address/not-a-token`]) {
    await ap.goto(ORIGIN + u); await ap.getByText("This link is not valid").waitFor(); if (!ap.url().includes(u)) throw new Error("redirected from " + u);
  }
  await shot(ap, "33-link-invalid-mobile");
});
await step("6.8", "Expired link (expiry set in the past on the disposable DB): 'This link has expired' (410)", async () => {
  const r = await boss.request.post(`${API}/messes/${MESS}/students/${seed.students["Anil Shah"]}/delivery-address-link`, { data: {} }); const t = (await r.json()).token;
  psql(`update delivery_links set expires_at = now() - interval '1 minute' where kind='ADDRESS' and revoked_at is null and member_id = '${seed.students["Anil Shah"]}'`);
  await ap.goto(`${ORIGIN}/delivery-address/${t}`); await ap.getByText("This link has expired").waitFor(); await shot(ap, "34-link-expired-mobile");
  const g = await boss.request.get(`${API}/public/delivery/address/${t}`); if (g.status() !== 410) throw new Error("api " + g.status());
});
// ---- second trip: revoke and cancel from the UI -----------------------------------------------------------------------
await step("6.9", "Second trip via the planner (Ravi, Anil); issue links; withdraw Ravi's in the UI -> his page says 'not valid'", async () => {
  await boss.goto(`${ORIGIN}/m/${MESS}/delivery`); await boss.getByRole("button", { name: "Plan a trip" }).first().click();
  const dlg = boss.getByRole("dialog"); await dlg.getByLabel("Delivery partner").selectOption({ label: "Sunil Pawar" });
  for (const n of ["Ravi Kumar", "Anil Shah"]) { await dlg.getByLabel("Add students").fill(n.split(" ")[0]); await dlg.getByRole("list", { name: "Students to add" }).locator("li", { hasText: n }).getByRole("button", { name: "Add" }).click(); }
  await dlg.getByRole("button", { name: "Create trip" }).click(); await boss.waitForURL(/\/delivery\/[0-9a-f-]{36}$/); state.trip2 = boss.url().split("/").pop(); save();
  const tok = {};
  for (const n of ["Ravi Kumar", "Anil Shah"]) { const row = boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: n }); await row.getByRole("button", { name: "Tracking link" }).click(); tok[n] = (await boss.getByRole("dialog").getByLabel("Link").inputValue()).split("/").pop(); await boss.getByRole("dialog").getByRole("button", { name: "Done" }).click(); }
  state.t2 = tok; save();
  await ap.goto(`${ORIGIN}/track/${tok["Ravi Kumar"]}`); await ap.getByText("Your delivery is planned").waitFor();
  const row = boss.getByRole("list", { name: "Stops" }).locator("li", { hasText: "Ravi Kumar" }); await row.getByRole("button", { name: "Withdraw link" }).click();
  await boss.getByRole("dialog").getByRole("button", { name: "Withdraw link" }).click(); await boss.getByText("Link withdrawn. It no longer works.").waitFor();
  await ap.reload(); await ap.getByText("This link is not valid").waitFor();
});
await step("6.10", "Cancel the trip in the UI: the other student's link says 'This delivery was cancelled'", async () => {
  await boss.getByRole("button", { name: "Cancel trip" }).click(); await boss.getByRole("dialog").getByRole("button", { name: "Cancel trip" }).click();
  await boss.getByText("Cancelled", { exact: true }).first().waitFor();
  await ap.goto(`${ORIGIN}/track/${state.t2["Anil Shah"]}`); await ap.getByText("This delivery was cancelled").waitFor(); await shot(ap, "35-track-cancelled-mobile");
});
await bossCtx.storageState({ path: "ctx-boss.json" });
await browser.close();
