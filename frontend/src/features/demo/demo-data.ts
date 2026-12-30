/**
 * The Demo Mode mess: entirely FICTIONAL, built in the browser and never sent anywhere. The same dataset is produced
 * every time (seeded randomness, dated relative to today), so building it again IS the reset.
 * Phone numbers start +91 00000: no Indian mobile number begins with 0, so none can belong to a real person.
 */
import type {
  ActivityEntry,
  AttendanceRecordView,
  BillingCycleView,
  CookingStatus,
  LedgerEntryType,
  LedgerEntryView,
  MealAdjustmentView,
  MealCollectionView,
  MemberResponse,
  NotificationView,
  PaymentMethod,
  PaymentView,
  PublishedItemView,
  ShortageView,
  StockMovementKind,
  StockUnit,
  StudentResponse,
  SubscriptionView,
  WhatsAppMessageKind,
  WhatsAppMessageStatus,
  WhatsAppMessageView,
} from "@aaharvatika/shared";
import { MESS_ID } from "./demo-mode";

export const MESS_NAME = "Annapurna Demo Mess";
export const TIME_ZONE = "Asia/Kolkata";

/** A stable, obviously fictional id. */
export const id = (kind: number, n: number) => `de000000-${String(kind).padStart(4, "0")}-4000-8000-${String(n).padStart(12, "0")}`;

export const todayIn = () => new Date().toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const weekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
/** A wall-clock time in India as an ISO instant. */
export const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();
export const shiftMonth = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};

export const MEALS = [
  { id: id(2, 1), name: "Breakfast", key: "BREAKFAST" as const, starts: "07:30", ends: "09:30" },
  { id: id(2, 2), name: "Lunch", key: "LUNCH" as const, starts: "12:30", ends: "14:30" },
  { id: id(2, 3), name: "Dinner", key: "DINNER" as const, starts: "19:30", ends: "21:30" },
];
export type DemoMeal = (typeof MEALS)[number];

/** Seven days of menus, Monday first; [breakfast, lunch, dinner]. */
const WEEK: [string[], string[], string[]][] = [
  [["Kanda Poha", "Sheera", "Masala Chai"], ["Chapati", "Matki Usal", "Dal Tadka", "Jeera Rice", "Koshimbir"], ["Chapati", "Bharli Vangi", "Varan", "Steamed Rice", "Taak"]],
  [["Upma", "Coconut Chutney", "Filter Coffee"], ["Chapati", "Chole", "Dal Fry", "Steamed Rice", "Onion Salad"], ["Jowar Bhakri", "Pithla", "Thecha", "Masale Bhat"]],
  [["Idli", "Sambar", "Masala Chai"], ["Chapati", "Aloo Gobi", "Amti", "Steamed Rice", "Papad"], ["Chapati", "Paneer Butter Masala", "Jeera Rice", "Gulab Jamun"]],
  [["Sabudana Khichdi", "Curd", "Masala Chai"], ["Chapati", "Bhendi Fry", "Varan", "Steamed Rice", "Pickle"], ["Chapati", "Rajma", "Steamed Rice", "Koshimbir"]],
  [["Misal", "Pav", "Lemon"], ["Puri", "Batata Bhaji", "Shrikhand", "Masale Bhat"], ["Chapati", "Methi Pitla", "Dal Khichdi", "Kadhi"]],
  [["Medu Vada", "Sambar", "Filter Coffee"], ["Chapati", "Veg Kolhapuri", "Dal Tadka", "Jeera Rice"], ["Veg Pulao", "Raita", "Papad"]],
  [["Thalipeeth", "Loni", "Masala Chai"], ["Puran Poli", "Katachi Amti", "Steamed Rice", "Batata Bhaji"], ["Chapati", "Mixed Veg", "Curd Rice", "Pickle"]],
];
export const dishes = (date: string, mealIndex: number): PublishedItemView[] =>
  (WEEK[weekday(date) - 1]?.[mealIndex] ?? []).map((name, i) => ({ id: id(3, weekday(date) * 100 + mealIndex * 10 + i), name, description: null, note: null }));

const FIRST = ["Aarav", "Ananya", "Rohan", "Sneha", "Vivek", "Priya", "Aditya", "Kavya", "Omkar", "Neha", "Siddharth", "Pooja", "Harsh", "Isha", "Tejas", "Rutuja", "Yash", "Mrunal", "Kunal", "Shruti"];
const LAST = ["Deshmukh", "Kulkarni", "Patil", "Joshi", "Shinde", "Pawar", "Jadhav", "More", "Gokhale", "Bhosale"];
export const STAFF_NAMES = ["Sunita Kamble", "Ramesh Gaikwad", "Meena Sawant"];
export const OWNER_NAME = "Suresh Kale (demo owner)";

const PLANS = [
  { planId: id(4, 1), versionId: id(5, 1), name: "Full Meals", pricePaise: 320_000, mealIdx: [0, 1, 2], ratePaise: 3_500 },
  { planId: id(4, 2), versionId: id(5, 2), name: "Lunch and Dinner", pricePaise: 260_000, mealIdx: [1, 2], ratePaise: 4_000 },
];

const STOCK: [string, StockUnit, number, number, number][] = [
  ["Basmati Rice", "KG", 62, 25, 72], ["Wheat Flour", "KG", 80, 30, 38], ["Toor Dal", "KG", 14, 15, 140], ["Moong Dal", "KG", 18, 8, 120],
  ["Sunflower Oil", "LITRE", 22, 10, 135], ["Onion", "KG", 35, 20, 34], ["Potato", "KG", 41, 20, 28], ["Tomato", "KG", 6, 10, 40],
  ["Paneer", "KG", 9, 4, 360], ["Milk", "LITRE", 28, 15, 58], ["Curd", "KG", 12, 6, 70], ["Sugar", "KG", 24, 10, 44],
  ["Salt", "KG", 15, 5, 22], ["Red Chilli Powder", "KG", 4, 2, 320], ["Turmeric", "KG", 3, 1, 260], ["Poha", "KG", 7, 8, 62],
  ["Chana", "KG", 16, 8, 95], ["Tea Powder", "PACKET", 11, 4, 180],
];

export interface DemoStudent extends StudentResponse {
  planIndex: number;
}
export interface DemoMovement {
  id: string;
  itemId: string;
  kind: StockMovementKind;
  quantity: number;
  balanceAfter: number;
  occurredOn: string;
  costPaise: number | null;
  supplier: string | null;
  reason: string | null;
  createdAt: string;
}
export interface DemoItem {
  id: string;
  name: string;
  unit: StockUnit;
  balance: number;
  low: number;
}
export interface DemoPass {
  memberId: string;
  date: string;
  mealTypeId: string;
}

export function buildDemo() {
  const today = todayIn();
  const month = today.slice(0, 7);
  let seed = 20260101;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => rand() < p;

  const months = [shiftMonth(month, -2), shiftMonth(month, -1), month];
  const enrolledAt = at(`${months[0]}-01`, "10:00");

  const students: DemoStudent[] = Array.from({ length: 40 }, (_, i) => {
    const inactive = i >= 38;
    const whatsapp = !inactive && i % 7 !== 6;
    return {
      id: id(1, i + 1),
      name: `${FIRST[i % FIRST.length]} ${LAST[(i * 3 + Math.floor(i / FIRST.length)) % LAST.length]}`,
      phone: `+9100000${String(10001 + i).padStart(5, "0")}`,
      status: inactive ? "INACTIVE" : "ACTIVE",
      whatsappConfirmed: whatsapp,
      whatsappConfirmedAt: whatsapp ? enrolledAt : null,
      enrolledAt,
      deactivatedAt: inactive ? at(addDays(today, -20), "11:00") : null,
      wrongNumberAt: null,
      serviceMode: null,
      replacesStudentId: null,
      replacedByStudentId: null,
      planIndex: i % 3 === 2 ? 1 : 0,
    };
  });
  const active = students.filter((s) => s.status === "ACTIVE");

  const staff: MemberResponse[] = [
    { id: id(6, 0), name: OWNER_NAME, email: "owner@demo.invalid", phone: null, role: "MESSWALA", createdAt: enrolledAt, deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null },
    ...STAFF_NAMES.map((name, i): MemberResponse => ({ id: id(6, i + 1), name, email: `kitchen${i + 1}@demo.invalid`, phone: null, role: "KITCHEN_STAFF", createdAt: enrolledAt, deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null })),
  ];

  // ── Billing: three cycles (two closed, the current one open), fees, payments and dues ──────────────
  const cycles: BillingCycleView[] = months.map((m, i) => ({
    id: id(7, i + 1),
    month: m,
    periodStart: `${m}-01`,
    periodEnd: addDays(`${shiftMonth(m, 1)}-01`, -1),
    state: i < 2 ? "CLOSED" : "OPEN",
    policyId: id(8, 1),
    openedAt: at(`${m}-01`, "09:00"),
    openedByName: OWNER_NAME,
    closedAt: i < 2 ? at(addDays(`${shiftMonth(m, 1)}-01`, 0), "18:00") : null,
    closedByName: i < 2 ? OWNER_NAME : null,
  }));
  const ledger: LedgerEntryView[] = [];
  const payments: PaymentView[] = [];
  const post = (memberId: string, type: LedgerEntryType, amountPaise: number, date: string, cycleId: string, extra: Partial<LedgerEntryView> = {}) => {
    const entry: LedgerEntryView = {
      id: id(9, ledger.length + 1), memberId, type, amountPaise, postedOn: date, sourceKey: `demo:${ledger.length + 1}`, reversesEntryId: null,
      reversedByEntryId: null, paymentId: null, refundId: null, reason: null, recordedBy: OWNER_NAME, postedCycleId: cycleId, serviceDate: null, mealTypeId: null,
      createdAt: at(date, "10:30"), ...extra,
    };
    ledger.push(entry);
    return entry;
  };
  const pay = (memberId: string, amountPaise: number, date: string, cycleId: string) => {
    const paymentId = id(10, payments.length + 1);
    const method: PaymentMethod = chance(0.7) ? "UPI" : chance(0.6) ? "CASH" : "BANK_TRANSFER";
    const entry = post(memberId, "PAYMENT", -amountPaise, date, cycleId, { paymentId });
    payments.push({ id: paymentId, memberId, amountPaise, method, reference: method === "UPI" ? `DEMO-UPI-${1000 + payments.length}` : null, receivedOn: date, possibleDuplicateOf: null, entryId: entry.id, reversed: false, reversalEntryId: null, refundedPaise: 0, recordedBy: OWNER_NAME, createdAt: entry.createdAt });
  };
  cycles.forEach((cycle, c) => {
    active.forEach((s, i) => {
      const plan = PLANS[s.planIndex]!;
      post(s.id, "PLAN_FEE", plan.pricePaise, cycle.periodStart, cycle.id);
      if (chance(0.3)) post(s.id, "SKIP_CREDIT", -plan.ratePaise * (1 + Math.floor(rand() * 3)), `${cycle.month}-02`, cycle.id, { serviceDate: `${cycle.month}-02` });
      if (chance(0.12)) post(s.id, "ADDON_CHARGE", 6_000, `${cycle.month}-03`, cycle.id, { reason: "Guest meal" });
      // Older months are mostly paid; the current month has more dues.
      const current = c === 2;
      const roll = rand();
      const amount = roll < (current ? 0.55 : 0.88) ? plan.pricePaise : roll < (current ? 0.75 : 0.95) ? 150_000 : 0;
      const date = addDays(cycle.periodStart, 1 + (i % 9));
      if (amount && date <= today) pay(s.id, amount, date, cycle.id);
    });
  });
  // A few payments today, for the dashboards.
  active.slice(0, 3).forEach((s) => pay(s.id, 100_000, today, cycles[2]!.id));

  const subscriptions: SubscriptionView[] = active.map((s, i) => {
    const plan = PLANS[s.planIndex]!;
    return {
      id: id(11, i + 1), memberId: s.id, studentName: s.name,
      plan: { planId: plan.planId, planName: plan.name, planVersionId: plan.versionId, version: 1, pricePaise: plan.pricePaise },
      startsOn: `${months[0]}-01`, endsOn: null, status: "ACTIVE", replacesSubscriptionId: null, replacedBySubscriptionId: null, createdAt: enrolledAt, endedAt: null, itemChanges: [],
    };
  });

  // ── Meals: two weeks of collections, today's skips ─────────────────────────────────────────────────
  const collections: MealCollectionView[] = [];
  const nowIso = new Date().toISOString();
  for (let back = 13; back >= 0; back -= 1) {
    const date = addDays(today, -back);
    MEALS.forEach((meal, mi) => {
      active.forEach((s) => {
        const when = at(date, meal.starts);
        if (!PLANS[s.planIndex]!.mealIdx.includes(mi) || when > nowIso || !chance(back === 0 ? 0.6 : 0.82)) return;
        collections.push({
          id: id(12, collections.length + 1), attempt: 1, memberId: s.id, studentName: s.name, date, mealTypeId: meal.id, mealName: meal.name, publishedVersion: 1,
          collectedAt: new Date(Math.min(Date.parse(when) + Math.floor(rand() * 90) * 60_000, Date.now())).toISOString(),
          collectedByName: STAFF_NAMES[mi]!, void: null,
        });
      });
    });
  }
  const skips: MealAdjustmentView[] = [active[3]!, active[11]!, active[18]!].map((s, i) => ({
    id: id(13, i + 1), memberId: s.id, studentName: s.name, kind: "SKIP", date: today, mealTypeId: MEALS[2]!.id, mealName: "Dinner", quantity: 1,
    itemVersionId: null, itemName: null, unitPricePaise: null, requestedVia: "WHATSAPP_MESSAGE", requestedAt: at(today, "08:00"), recordedByName: OWNER_NAME,
    createdAt: at(today, "08:05"), cutoffAt: at(today, "17:30"), timeliness: "ON_TIME", overrideReason: null, cancellation: null,
  }));

  // ── Inventory, attendance, shortages ──────────────────────────────────────────────────────────────
  const items: DemoItem[] = [];
  const movements: DemoMovement[] = [];
  STOCK.forEach(([name, unit, balance, low, rupees], i) => {
    const itemId = id(14, i + 1);
    const used = 4 + Math.floor(rand() * 8);
    const wasted = i % 4 === 0 ? 1 : 0;
    const bought = balance + used + wasted;
    items.push({ id: itemId, name, unit, balance, low });
    const add = (kind: StockMovementKind, quantity: number, balanceAfter: number, daysAgo: number, extra: Partial<DemoMovement> = {}) =>
      movements.push({ id: id(15, movements.length + 1), itemId, kind, quantity, balanceAfter, occurredOn: addDays(today, -daysAgo), costPaise: null, supplier: null, reason: null, createdAt: at(addDays(today, -daysAgo), "11:00"), ...extra });
    add("PURCHASE", bought, bought, 9 + (i % 4), { costPaise: bought * rupees * 100, supplier: i % 2 ? "Demo Wholesale Traders" : "Demo Market Yard" });
    add("USAGE", -used, balance + wasted, 2 + (i % 3), { reason: "Daily cooking" });
    if (wasted) add("WASTAGE", -wasted, balance, 1, { reason: "Spoiled" });
  });

  const attendance: AttendanceRecordView[] = [];
  for (let back = 13; back >= 0; back -= 1) {
    const date = addDays(today, -back);
    staff.slice(1).forEach((m) => {
      if (back === 0 && m.id === id(6, 3)) return; // one still to mark today
      const roll = rand();
      attendance.push({ id: id(16, attendance.length + 1), memberId: m.id, name: m.name, date, status: roll < 0.88 ? "PRESENT" : roll < 0.94 ? "ON_LEAVE" : "ABSENT", markedByName: OWNER_NAME, updatedAt: at(date, "08:00"), corrected: false });
    });
  }

  const shortages: ShortageView[] = [
    { id: id(17, 1), date: today, mealTypeId: MEALS[1]!.id, mealName: "Lunch", itemNames: [dishes(today, 1)[1]?.name ?? "Dal"], status: "REPORTED", reportedByName: STAFF_NAMES[1]!, reportedAt: nowIso, decidedByName: null, decidedAt: null, targetCount: null, notices: null },
  ];

  // ── WhatsApp (simulated) and notifications ────────────────────────────────────────────────────────
  const messages: WhatsAppMessageView[] = [];
  const message = (student: DemoStudent, kind: WhatsAppMessageKind, status: WhatsAppMessageStatus, date: string, mealName: string | null, time: string) => {
    const when = at(date, time);
    const done = status === "DELIVERED" || status === "READ";
    messages.push({
      id: id(18, messages.length + 1), memberId: student.id, studentName: student.name, kind, status, date: mealName ? date : null, mealName, detail: null, attempts: 1,
      lastError: status === "FAILED" ? "INVALID_RECIPIENT" : null, createdAt: when, sentAt: status === "FAILED" || status === "QUEUED" ? null : when,
      deliveredAt: done ? when : null, readAt: status === "READ" ? when : null, failedAt: status === "FAILED" ? when : null, cancelledAt: null,
    });
  };
  active.filter((s) => s.whatsappConfirmed).slice(0, 18).forEach((s, i) => {
    message(s, i % 3 === 0 ? "MEAL_PASS" : "COLLECTION_CONFIRMED", i === 7 ? "FAILED" : i % 2 ? "READ" : "DELIVERED", addDays(today, -1), i % 2 ? "Lunch" : "Dinner", "13:00");
  });

  const notice = (n: number, kind: string, severity: NotificationView["severity"], title: string, body: string, link: string | null, hoursAgo: number): NotificationView => ({
    id: id(19, n), kind, severity, important: severity !== "INFO", title, body, link, createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), read: n > 3,
  });
  const notifications: NotificationView[] = [
    notice(1, "shortage_reported", "WARNING", "Shortage reported at lunch", "Demo data: the kitchen reported a dish running short.", `/m/${MESS_ID}/shortages`, 1),
    notice(2, "low_stock", "WARNING", "Low stock: Tomato, Toor Dal, Poha", "These are at or below their low-stock level.", `/m/${MESS_ID}/inventory`, 3),
    notice(3, "payment_recorded", "SUCCESS", "3 payments recorded today", "₹3,000 received (simulated).", `/m/${MESS_ID}/billing`, 4),
    notice(4, "menu_published", "INFO", "This week's menu is published", "Seven days of breakfast, lunch and dinner.", `/m/${MESS_ID}/menu`, 26),
    notice(5, "cycle_closed", "INFO", "Last month's billing is closed", "Statements are ready.", `/m/${MESS_ID}/billing/cycles`, 50),
  ];
  const activity: ActivityEntry[] = [
    ["meal.collected", STAFF_NAMES[1]!], ["inventory.stock_recorded", OWNER_NAME], ["menu.published", OWNER_NAME], ["attendance.marked", OWNER_NAME],
    ["billing_cycle.opened", OWNER_NAME], ["billing_cycle.closed", OWNER_NAME], ["member.added", OWNER_NAME],
  ].map(([action, actorName], i) => ({ id: id(20, i + 1), at: new Date(Date.now() - (i + 1) * 7 * 3_600_000).toISOString(), action: action!, actorName: actorName!, targetType: null, targetId: null, studentId: null, studentName: null, details: {} }));

  return {
    today,
    students,
    staff,
    plans: PLANS,
    cycles,
    ledger,
    payments,
    subscriptions,
    collections,
    skips,
    items,
    movements,
    attendance,
    shortages,
    messages,
    notifications,
    activity,
    passes: new Map<string, DemoPass>(),
    cooking: new Map<string, CookingStatus>(),
  };
}

export type DemoState = ReturnType<typeof buildDemo>;
