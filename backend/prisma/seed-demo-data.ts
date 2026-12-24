/**
 * Presentation dataset for the local QA / demo databases. Local only, idempotent, fictional people.
 *
 *   ALLOW_DEMO_DATA_SEED=1 DATABASE_URL=<local db> SEED_BASE_URL=http://localhost:4001 SEED_MESS_ID=<id> \
 *   SEED_MESSWALA_EMAIL=... SEED_MESSWALA_PASSWORD=... SEED_CREDENTIALS_FILE=<path> tsx prisma/seed-demo-data.ts [--dry]
 *
 * Everything goes through the application's own services or HTTP routes, so every rule, audit entry and ledger
 * posting applies. The database refuses to back-date service windows, published menus and meal collections, so no
 * student meal history is created; the previous days' kitchen-staff attendance, expenses and stock are back-dated
 * through the routes that allow it. Nothing is sent: no WhatsApp consent is recorded and no delivery state is written.
 * Re-running finds what exists (by phone, name, reference or idempotency key) and adds nothing twice.
 * Not seeded, on purpose: feedback (no such feature), payment-gateway transactions, WhatsApp delivery receipts, meal
 * requests (created only by a student's own WhatsApp message).
 */
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { createPrismaClient } from "../src/config/database.js";

const env = (k: string) => process.env[k] ?? "";
const BASE = env("SEED_BASE_URL");
const MESS = env("SEED_MESS_ID");
const DRY = process.argv.includes("--dry");
const DB = env("DATABASE_URL");
if (env("ALLOW_DEMO_DATA_SEED") !== "1") throw new Error("Set ALLOW_DEMO_DATA_SEED=1 to run this seed.");
if (env("NODE_ENV") === "production") throw new Error("Refusing: NODE_ENV=production.");
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB) || /neon|render|amazonaws/i.test(DB)) throw new Error("Refusing: DATABASE_URL must be a local database.");
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) throw new Error("Refusing: SEED_BASE_URL must be a local backend.");
if (!MESS) throw new Error("SEED_MESS_ID is required.");

const log = (s: string) => console.log(s);
const prisma = createPrismaClient({ connectionString: DB, logger: undefined as never });

// ── HTTP (the messwala's session) ───────────────────────────────────────────────────────────────────────────────
let cookie = "";
async function http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0] ?? cookie;
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 200) }; }
  return { status: res.status, body: json };
}
const must = (what: string, r: { status: number; body: any }, ok: number[] = [200, 201]) => {
  if (!ok.includes(r.status)) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`);
  return r.body;
};
const m = (p: string) => `/messes/${MESS}${p}`;

// ── Fixed data ──────────────────────────────────────────────────────────────────────────────────────────────────
const FIRST = ["Aarav", "Vihaan", "Aditya", "Rohan", "Arjun", "Karan", "Siddharth", "Omkar", "Pranav", "Rahul", "Sahil", "Tejas", "Yash", "Harsh", "Nikhil", "Ananya", "Sneha", "Priya", "Kavya", "Neha", "Pooja", "Isha", "Riya", "Shruti", "Meera", "Divya", "Aishwarya", "Sakshi", "Tanvi", "Gauri"];
const LAST = ["Deshmukh", "Kulkarni", "Patil", "Joshi", "Sharma", "Iyer", "Naik", "Shinde", "Pawar", "Gokhale"];
const students = FIRST.map((f, i) => ({ name: `${f} ${LAST[(i * 7 + 3) % LAST.length]}`, phone: `+9190000${String(i + 1).padStart(5, "0")}`, paid: i < 12 ? "FULL" : i < 22 ? "PARTIAL" : "NONE" }));
const DISHES: Record<string, string[][]> = {
  Breakfast: [["Kanda Poha", "Tea"], ["Upma", "Tea"], ["Idli", "Sambar"], ["Sabudana Khichdi"], ["Misal Pav"], ["Medu Vada", "Chutney"], ["Thalipeeth", "Curd"]],
  Lunch: [["Chapati", "Matki Usal", "Dal Tadka", "Jeera Rice"], ["Chapati", "Chole", "Dal Fry", "Rice"], ["Chapati", "Aloo Gobi", "Amti", "Rice"], ["Chapati", "Bhendi Fry", "Varan", "Rice"], ["Chapati", "Paneer Bhurji", "Dal", "Rice"], ["Puri", "Aloo Bhaji", "Shrikhand"], ["Chapati", "Pithla", "Bhaat", "Kadhi"]],
  Dinner: [["Chapati", "Bharli Vangi", "Varan", "Rice"], ["Jowar Bhakri", "Pithla", "Masale Bhat"], ["Chapati", "Paneer Butter Masala", "Jeera Rice"], ["Chapati", "Rajma", "Rice"], ["Chapati", "Mix Veg", "Dal Khichdi"], ["Pulao", "Raita", "Papad"], ["Chapati", "Dal Palak", "Rice"]],
};
const WINDOWS: Record<string, [string, string]> = { Breakfast: ["07:30", "09:30"], Lunch: ["12:30", "14:30"], Dinner: ["19:30", "21:30"] };
const FEE_PAISE = 300_000;
const RATES: Record<string, number> = { Breakfast: 2_500, Lunch: 5_000, Dinner: 4_550 };
const EXPENSES = [
  { vendor: "Shree Ganesh Kirana", day: -12, category: "GROCERY", method: "UPI", lines: [["Basmati rice", "50 kg", 6_000_00], ["Toor dal", "20 kg", 3_000_00], ["Sunflower oil", "15 L", 2_400_00]] },
  { vendor: "Pune Bhaji Mandi", day: -10, category: "VEGETABLES", method: "CASH", lines: [["Mixed vegetables", "60 kg", 3_600_00], ["Onion and potato", "80 kg", 2_400_00]] },
  { vendor: "Katraj Dairy", day: -9, category: "DAIRY", method: "UPI", lines: [["Milk", "120 L", 6_600_00], ["Curd", "30 kg", 1_800_00]] },
  { vendor: "Bharat Gas Agency", day: -8, category: "GAS_FUEL", method: "BANK_TRANSFER", lines: [["Commercial LPG cylinders", "4", 6_800_00]] },
  { vendor: "Maharashtra State Electricity", day: -7, category: "UTILITIES", method: "BANK_TRANSFER", lines: [["Electricity bill", "1", 8_200_00]] },
  { vendor: "Sai Utensils", day: -6, category: "EQUIPMENT", method: "CASH", lines: [["Steel serving trays", "10", 4_500_00]] },
  { vendor: "Ramesh Kamble (cook, advance)", day: -5, category: "SALARY", method: "CASH", lines: [["Weekly wages", "1", 9_000_00]] },
  { vendor: "Clean Pro Services", day: -3, category: "MAINTENANCE", method: "UPI", lines: [["Kitchen deep-clean and pest control", "1", 3_500_00]] },
];
const STOCK = [
  ["Basmati rice", "KG", "40", "10", 90, 62], ["Wheat flour", "KG", "55", "15", 60, 38], ["Toor dal", "KG", "9", "10", 120, 130], ["Sunflower oil", "LITRE", "12", "5", 150, 160], ["Onion", "KG", "30", "10", 14, 28], ["Potato", "KG", "35", "10", 20, 30], ["Milk", "LITRE", "18", "10", 2, 70], ["Curd", "KG", "8", "5", 3, 55], ["Paneer", "KG", "6", "3", 5, 320], ["Turmeric powder", "KG", "3", "1", 300, 180], ["Tea powder", "KG", "4", "2", 200, 400], ["Bread (packets)", "PACKET", "25", "10", 4, 45],
] as const;

// ── Dates ───────────────────────────────────────────────────────────────────────────────────────────────────────
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const IST = (date: string, hhmm: string) => new Date(Date.parse(`${date}T${hhmm}:00Z`) - 330 * 60_000); // IST to UTC
const hash = (s: string) => parseInt(createHash("sha256").update(s).digest("hex").slice(0, 8), 16);

async function main() {
  const { status } = await http("POST", "/auth/login", { email: env("SEED_MESSWALA_EMAIL"), password: env("SEED_MESSWALA_PASSWORD") });
  if (status !== 200) throw new Error(`Messwala login failed (HTTP ${status})`);
  const mess = await prisma.mess.findUniqueOrThrow({ where: { id: MESS }, select: { id: true, name: true, status: true } });
  if (mess.status !== "ACTIVE") throw new Error("The mess is not ACTIVE.");
  const today = (await http("GET", m("/meal-types"))).body.businessDate as string;
  const monthStart = `${today.slice(0, 7)}-01`;
  log(`Mess "${mess.name}" · today ${today} · billing month ${today.slice(0, 7)} · dry=${DRY}`);

  const tomorrow = addDays(today, 1);

  // 1. Meal types and service windows (a window takes effect from tomorrow: the database does not back-date them)
  const mealId: Record<string, string> = {};
  for (const name of ["Breakfast", "Lunch", "Dinner"]) {
    const existing = await prisma.mealType.findFirst({ where: { messId: MESS, name } });
    mealId[name] = existing?.id ?? must(`meal type ${name}`, await http("POST", m("/meal-types"), { name })).id;
    const w = await prisma.mealServiceWindow.findFirst({ where: { messId: MESS, mealTypeId: mealId[name]! } });
    if (!w) must(`window ${name}`, await http("PUT", m(`/meal-types/${mealId[name]}/service-window`), { startsAt: WINDOWS[name]![0], endsAt: WINDOWS[name]![1], effectiveFrom: tomorrow }));
  }
  log("meal types + windows ok");

  // 2. Menu template and the next two weeks of published menus
  let template = (await http("GET", m("/menu-templates"))).body.items?.find((t: any) => t.name === "Weekly Mess Menu");
  if (!template) {
    const created = must("create template", await http("POST", m("/menu-templates"), { name: "Weekly Mess Menu" }));
    const meals = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => (["Breakfast", "Lunch", "Dinner"] as const).map((n) => ({ weekday, mealTypeId: mealId[n], items: DISHES[n]![weekday - 1]!.map((name) => ({ name })) })));
    template = must("save template", await http("PUT", m(`/menu-templates/${created.id}`), { expectedRevision: created.revision, name: "Weekly Mess Menu", meals }));
  }
  if ((await prisma.publishedMeal.count({ where: { messId: MESS } })) === 0) {
    const body = { from: tomorrow, to: addDays(tomorrow, 13), templateId: template.id, closedDays: "skip" };
    const preview = must("preview menus", await http("POST", m("/menu-publications/preview"), body));
    must("publish menus", await http("POST", m("/menu-publications"), { ...body, digest: preview.digest }));
  }
  log("menu ok");

  // 3. Students
  const have = new Map((await http("GET", m("/students?limit=200"))).body.items.map((s: any) => [s.phone, s.id]));
  const ids: Record<string, string> = {};
  for (const s of students) {
    if (have.has(s.phone)) ids[s.phone] = have.get(s.phone) as string;
    else ids[s.phone] = must(`student ${s.name}`, await http("POST", m("/students"), { name: s.name, phone: s.phone })).id;
  }
  log(`students ok (${students.length})`);

  // 4. Billing: policy, plan, subscriptions, the month's cycle
  if (!(await prisma.billingPolicy.findFirst({ where: { messId: MESS } }))) must("policy", await http("POST", m("/billing/policy"), { effectiveFrom: monthStart, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" }));
  let plan = await prisma.billingPlan.findFirst({ where: { messId: MESS, name: "Full Mess (3 meals)" }, select: { id: true } });
  let planVersionId = "";
  if (!plan) {
    const every = [1, 2, 3, 4, 5, 6, 7];
    const created = must("plan", await http("POST", m("/billing/plans"), { name: "Full Mess (3 meals)", pricePaise: FEE_PAISE, meals: ["Breakfast", "Lunch", "Dinner"].map((n) => ({ mealTypeId: mealId[n], ratePaise: RATES[n], weekdays: every })) }));
    plan = { id: created.id };
    planVersionId = created.currentVersion.id;
  } else planVersionId = (await prisma.billingPlanVersion.findFirstOrThrow({ where: { planId: plan.id }, orderBy: { version: "desc" }, select: { id: true } })).id;
  for (const s of students) {
    if (!(await prisma.subscription.findFirst({ where: { messId: MESS, memberId: ids[s.phone]! } }))) must(`subscription ${s.name}`, await http("POST", m("/billing/subscriptions"), { memberId: ids[s.phone], planVersionId, startsOn: monthStart }));
  }
  const cycleMonth = today.slice(0, 7);
  if (!(await prisma.billingCycle.findFirst({ where: { messId: MESS, month: cycleMonth } as never }))) {
    const preview = must("preview cycle", await http("POST", m("/billing/cycles/preview-open"), { month: cycleMonth }));
    must("open cycle", await http("POST", m("/billing/cycles/open"), { month: cycleMonth, previewHash: preview.previewHash }));
  }
  log("billing ok");

  // 5. Manual payments (cash/UPI/bank, recorded by the messwala). Never a gateway transaction.
  const METHODS = ["CASH", "UPI", "BANK_TRANSFER"] as const;
  for (const [i, s] of students.entries()) {
    if (s.paid === "NONE") continue;
    const amountPaise = s.paid === "FULL" ? FEE_PAISE : 150_000;
    must(`payment ${s.name}`, await http("POST", m(`/billing/accounts/${ids[s.phone]}/payments`), { amountPaise, method: METHODS[i % 3], reference: `DEMO-${s.phone.slice(-4)}`, receivedOn: addDays(today, -(i % 5)) }, { "idempotency-key": `demo-seed-payment-${s.phone}` }));
  }
  log("payments ok");

  // Second kitchen staff account (a fictional person, added through the ordinary add-member route)
  const creds: string[] = [];
  const k2 = "kitchen2@aaharvatika.demo";
  if (!(await prisma.user.findUnique({ where: { email: k2 } }))) {
    const pw = `Demo-${randomBytes(6).toString("hex")}`;
    const r = await fetch(`${BASE}/api/v1/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: k2, name: "Sunita Kamble", password: pw }) });
    if (r.status !== 201) throw new Error(`register kitchen2: HTTP ${r.status}`);
    creds.push(`kitchen2: ${k2} / ${pw}`);
  }
  if (!(await prisma.messMember.findFirst({ where: { messId: MESS, user: { email: k2 } } }))) must("add kitchen2", await http("POST", m("/members"), { email: k2, role: "KITCHEN_STAFF" }));
  log("kitchen staff ok");

  // 6. Kitchen-staff attendance for the previous 7 days (the messwala's own marking route; past dates are allowed)
  const staff = await prisma.messMember.findMany({ where: { messId: MESS, role: "KITCHEN_STAFF", deactivatedAt: null }, select: { id: true } });
  let marked = 0;
  for (const k of staff) {
    for (let back = 7; back >= 1; back--) {
      const date = addDays(today, -back);
      const r = await http("POST", m("/attendance"), { memberId: k.id, date, status: hash(`${date}|${k.id}`) % 100 < 12 ? "ABSENT" : "PRESENT" });
      if (r.status === 201 || r.status === 200) marked++;
      else if (r.status !== 409) throw new Error(`staff attendance ${date}: HTTP ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 200)}`);
    }
  }
  log(`kitchen attendance marks added: ${marked}`);

  // 7. Expenses
  const listed = (await http("GET", m(`/expenses?limit=200`))).body.items ?? [];
  for (const e of EXPENSES) {
    const spentOn = addDays(today, e.day);
    if (listed.some((x: any) => x.vendor === e.vendor && String(x.spentOn).startsWith(spentOn))) continue;
    const lines = e.lines.map(([name, qty, amount]) => ({ name, quantity: null, unitPricePaise: null, amountPaise: amount as number, _q: qty }));
    const total = lines.reduce((a, l) => a + l.amountPaise, 0);
    must(`expense ${e.vendor}`, await http("POST", m("/expenses"), { vendor: e.vendor, spentOn, category: e.category, paymentMethod: e.method, currency: "INR", taxPaise: 0, totalPaise: total, notes: "Demo data (synthetic)", lines: lines.map(({ _q, ...l }) => l) }));
  }
  log("expenses ok");

  // 8. Inventory
  for (const [name, unit, qty, low, expiresInDays, perUnit] of STOCK) {
    let item = (await http("GET", m("/inventory/items"))).body.items?.find((x: any) => x.name === name);
    if (item) continue;
    item = must(`item ${name}`, await http("POST", m("/inventory/items"), { name, unit, lowStockLevel: low }));
    must(`stock ${name}`, await http("POST", m(`/inventory/items/${item.id}/movements`), { kind: "PURCHASE", quantity: qty, occurredOn: addDays(today, -4), expiresOn: addDays(today, expiresInDays), costPaise: Math.round(Number(qty) * (perUnit as number) * 100), supplier: "Demo supplier", reason: "Demo data (synthetic)" }));
  }
  log("inventory ok");

  // 9. Approved alternatives (what a student's WhatsApp request can pick from)
  for (const [meal, name, limit] of [["Lunch", "Jain meal (no onion or garlic)", 6], ["Dinner", "Jain meal (no onion or garlic)", 6], ["Breakfast", "Fruit plate", 5]] as const) {
    if (!(await prisma.mealAlternative.findFirst({ where: { messId: MESS, mealTypeId: mealId[meal]!, name, retiredAt: null } }))) must(`alternative ${name}`, await http("POST", m("/meal-alternatives"), { mealTypeId: mealId[meal], name, dailyLimit: limit }));
  }
  log("alternatives ok");

  const file = env("SEED_CREDENTIALS_FILE");
  if (file && creds.length) {
    const prev = existsSync(file) ? readFileSync(file, "utf8") : "";
    writeFileSync(file, `${prev}${creds.join("\n")}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  log("done");
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error("SEED FAILED:", e.message ?? e); await prisma.$disconnect(); process.exit(1); });
