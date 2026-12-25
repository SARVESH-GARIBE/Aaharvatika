#!/usr/bin/env node
/**
 * Prepares ONE local, disposable backend for the real-device checks (camera scan, locked-screen GPS, map).
 * It refuses any API address that is not http://127.0.0.1 or localhost, and it only calls the backend's own HTTP API as the
 * seeded messwala. Safe to run again: it reuses what exists. Prints sign-in details for the phone (the passwords stay in
 * the 0600 files named below; nothing secret is printed).
 *
 *   node mobile/scripts/device-test-setup.mjs            (API defaults to http://127.0.0.1:4200/api/v1)
 *
 * What it makes in "Annapurna Mess": Lunch starting 35 minutes from now (passes open 5 minutes after the script runs), a published Lunch menu for today,
 * a delivery partner (partner@aaharvatika.test) with a planned trip to the two seeded students, who get home addresses with
 * map points. Students sign in on the phone with a WhatsApp code: see the printed command that reads it from the mock sender.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const DIR = `${homedir()}/aaharvatika-device-test`;
const API = (process.env.API ?? "http://127.0.0.1:4200/api/v1").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(`${API}/`)) throw new Error("Refusing: the API must be a local backend (http://127.0.0.1).");
const PASSWORD = readFileSync(`${DIR}/seed-password`, "utf8").trim();
const PARTNER_EMAIL = "partner@aaharvatika.test";
const PARTNER_PHONE = "+919812300001";

class Session {
  cookie = "";
  async call(method, path, body) {
    const res = await fetch(API + path, { method, headers: { "content-type": "application/json", ...(this.cookie ? { cookie: this.cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const set = res.headers.getSetCookie?.()[0];
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${json?.error?.code ?? ""} ${json?.error?.message ?? ""}`), { status: res.status, code: json?.error?.code });
    return json;
  }
}

const boss = new Session();
await boss.call("POST", "/auth/login", { email: "messwala@aaharvatika.test", password: PASSWORD });
const me = await boss.call("GET", "/auth/me");
const mess = me.memberships.find((m) => m.messName === "Annapurna Mess");
if (!mess) throw new Error("Annapurna Mess not found: run the seed first (see mobile/docs/DEVICE_TESTING.md).");
const M = `/messes/${mess.messId}`;
console.log(`Mess: ${mess.messName}`);

// Meals: Lunch is open for collection now, so a meal pass can be shown and scanned.
const types = await boss.call("GET", `${M}/meal-types`);
const lunch = types.items.find((t) => t.defaultKey === "LUNCH") ?? types.items[0];
const businessDate = types.businessDate;
if (process.env.SKIP_MEAL === "1") console.log("Skipping the Lunch window and menu (SKIP_MEAL=1)");
else {
const nowIst = new Date(Date.now() + 5.5 * 3_600_000);
const mins = nowIst.getUTCHours() * 60 + nowIst.getUTCMinutes();
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
// The server locks a meal's menu 30 minutes before it starts and opens passes at the same moment, so Lunch starts 35 minutes
// from now: the menu can still be published, and passes open 5 minutes later.
const start = mins + 35;
const end = Math.min(23 * 60 + 59, start + 240);
if (end - start < 30) throw new Error("Too close to midnight (IST) for a service window today: run this again after 00:30.");
await boss.call("PUT", `${M}/meal-types/${lunch.id}/service-window`, { startsAt: hhmm(start), endsAt: hhmm(end), effectiveFrom: businessDate });
console.log(`Lunch served ${hhmm(start)}-${hhmm(end)} (mess time) from ${businessDate}. Meal passes open at ${hhmm(start - 30)}.`);

await boss.call("PUT", `${M}/menu-days/${businessDate}/overrides/${lunch.id}`, { kind: "CONTENT", note: null, items: [{ name: "Dal", description: null, note: null }, { name: "Rice", description: null, note: null }, { name: "Roti", description: null, note: null }] });
const preview = await boss.call("POST", `${M}/menu-publications/preview`, { from: businessDate, to: businessDate, templateId: null, closedDays: "skip" });
await boss.call("POST", `${M}/menu-publications`, { from: businessDate, to: businessDate, templateId: null, closedDays: "skip", digest: preview.digest });
console.log("Published today's Lunch menu");
}

// Delivery partner: an account with a password, invited and accepted.
const partner = new Session();
try {
  await partner.call("POST", "/auth/register", { email: PARTNER_EMAIL, name: "Test Partner", password: PASSWORD });
} catch (e) {
  if (e.status !== 409) throw e;
  await partner.call("POST", "/auth/login", { email: PARTNER_EMAIL, password: PASSWORD });
}
let partners = (await boss.call("GET", `${M}/delivery/partners`)).items;
if (!partners.some((p) => p.email === PARTNER_EMAIL)) {
  const inv = await boss.call("POST", `${M}/staff-invitations`, { name: "Test Partner", phone: PARTNER_PHONE, role: "DELIVERY_PARTNER" });
  await partner.call("POST", `/staff-invitations/${inv.token}/accept`, {});
  partners = (await boss.call("GET", `${M}/delivery/partners`)).items;
}
const partnerMember = partners.find((p) => p.email === PARTNER_EMAIL);

// Students with home addresses (two stops, a few hundred metres apart; change them to places near the phone for a walk test).
const list = await boss.call("GET", `${M}/students?status=active`);
const stops = list.items.slice(0, 2);
const POINTS = [{ latitude: 18.5204, longitude: 73.8567 }, { latitude: 18.5236, longitude: 73.8478 }];
for (const [i, s] of stops.entries()) {
  await boss.call("PUT", `${M}/students/${s.id}/delivery-address`, { preference: "HOME_DELIVERY", line1: `Flat ${i + 1}, Test Residency`, area: "Shivajinagar", landmark: null, city: "Pune", pinCode: "411005", instructions: null, ...POINTS[i] });
}
// A student's WhatsApp confirmation normally arrives from their phone. The seeded students are marked confirmed here, in the
// local device-test database only (the one write that is not through the API), so the sign-in code can be requested.
const DB = "postgresql://aaharvatika@127.0.0.1:55432/aaharvatika_device_dev?sslmode=disable";
execFileSync("psql", [DB, "-qAtc", "update mess_members set whatsapp_confirmed_at = now() where role = 'STUDENT' and whatsapp_confirmed_at is null"], { stdio: "ignore" });
const trips = (await boss.call("GET", `${M}/delivery/trips`)).items;
const open = trips.find((t) => t.partnerMemberId === partnerMember.memberId && (t.status === "PLANNED" || t.status === "ACTIVE") && t.serviceDate === businessDate);
if (!open) await boss.call("POST", `${M}/delivery/trips`, { partnerMemberId: partnerMember.memberId, serviceDate: businessDate, studentIds: stops.map((s) => s.id) });
console.log(`Trip: ${open ? "already planned" : "planned"} for ${stops.map((s) => s.name).join(", ")}`);

console.log(`
Sign-in details for the phone
  Owner     messwala@aaharvatika.test        password: see ${DIR}/seed-password
  Kitchen   kitchen@aaharvatika.test         same password
  Partner   ${PARTNER_EMAIL}        same password
  Student   ${stops.map((s) => s.phone).join(" or ")}   (code: run  cd backend && npm run whatsapp:inbound -- <phone> "login"  with the device-test env, see the doc)`);
