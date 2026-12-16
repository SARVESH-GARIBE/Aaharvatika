/**
 * Creates (or tops up) the demo tenant through the ordinary services, so every rule and audit entry applies. Safe to
 * run again: what exists is left alone. It writes ONLY to the demo mess and fictional identities.
 * No billing is seeded: ledger entries are append-only, so invented money could never be removed again.
 */
import { randomBytes } from "node:crypto";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { createAttendanceService } from "../attendance/attendance.service.js";
import { hashPassword, type ScryptParams } from "../auth/password.js";
import { createInventoryService } from "../inventory/inventory.service.js";
import { DEFAULT_MEAL_TYPES } from "../menus/default-meal-types.js";
import { createMealTypeService } from "../menus/meal-type.service.js";
import { createPublicationService } from "../menus/publication.service.js";
import { createTemplateService } from "../menus/template.service.js";
import { createMessService } from "../mess/mess.service.js";
import { DEMO_EMAIL, DEMO_MESS_ID, DEMO_MESS_NAME } from "./demo-account.js";

const STAFF = ["Sunita Kamble (demo)", "Ramesh Gaikwad (demo)", "Meena Sawant (demo)"];
const FIRST = ["Aarav", "Ananya", "Rohan", "Sneha", "Vivek", "Priya", "Aditya", "Kavya", "Omkar", "Neha"];
const LAST = ["Deshmukh", "Kulkarni", "Patil", "Joshi"];
const WINDOWS = { BREAKFAST: ["07:30", "09:30"], LUNCH: ["12:30", "14:30"], DINNER: ["19:30", "21:30"] } as const;
const DISHES = {
  BREAKFAST: ["Kanda Poha", "Upma", "Idli Sambar", "Sabudana Khichdi", "Misal Pav", "Medu Vada", "Thalipeeth"],
  LUNCH: ["Chapati, Matki Usal, Dal Tadka, Jeera Rice", "Chapati, Chole, Dal Fry, Rice", "Chapati, Aloo Gobi, Amti, Rice", "Chapati, Bhendi Fry, Varan, Rice", "Puri, Batata Bhaji, Shrikhand", "Chapati, Veg Kolhapuri, Jeera Rice", "Puran Poli, Katachi Amti, Rice"],
  DINNER: ["Chapati, Bharli Vangi, Varan, Rice", "Jowar Bhakri, Pithla, Masale Bhat", "Chapati, Paneer Butter Masala, Jeera Rice", "Chapati, Rajma, Rice", "Dal Khichdi, Kadhi", "Veg Pulao, Raita", "Chapati, Mixed Veg, Curd Rice"],
} as const;
const STOCK = [
  ["Basmati Rice", "KG", "62", "25"], ["Wheat Flour", "KG", "80", "30"], ["Toor Dal", "KG", "14", "15"], ["Sunflower Oil", "LITRE", "22", "10"],
  ["Onion", "KG", "35", "20"], ["Potato", "KG", "41", "20"], ["Tomato", "KG", "6", "10"], ["Paneer", "KG", "9", "4"],
  ["Milk", "LITRE", "28", "15"], ["Curd", "KG", "12", "6"], ["Sugar", "KG", "24", "10"], ["Salt", "KG", "15", "5"],
  ["Red Chilli Powder", "KG", "4", "2"], ["Turmeric", "KG", "3", "1"], ["Poha", "KG", "7", "8"],
] as const;

export async function seedDemoTenant(prisma: PrismaClient, options: { password: string; passwordHashing: ScryptParams }): Promise<void> {
  // The fixed id must be ours, or nothing is touched.
  const existing = await prisma.mess.findUnique({ where: { id: DEMO_MESS_ID }, select: { name: true } });
  if (existing && existing.name !== DEMO_MESS_NAME) throw new Error("The demo mess id belongs to another mess; nothing was changed");

  const passwordHash = await hashPassword(options.password, options.passwordHashing);
  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    create: { email: DEMO_EMAIL, name: "Demo Messwala", passwordHash },
    update: { name: "Demo Messwala", passwordHash, status: "ACTIVE" },
    select: { id: true },
  });
  if (await prisma.messMember.count({ where: { userId: user.id, messId: { not: DEMO_MESS_ID } } })) {
    throw new Error("The demo account is a member of another mess; nothing more was changed");
  }
  if (!existing) {
    await prisma.mess.create({ data: { id: DEMO_MESS_ID, name: DEMO_MESS_NAME, status: "ACTIVE", city: "Pune" } });
  }
  const membership =
    (await prisma.messMember.findFirst({ where: { messId: DEMO_MESS_ID, userId: user.id }, select: { id: true } })) ??
    (await prisma.messMember.create({ data: { messId: DEMO_MESS_ID, userId: user.id, role: "MESSWALA" }, select: { id: true } }));
  const tenant: TenantContext = { messId: DEMO_MESS_ID, membershipId: membership.id, role: "MESSWALA", permissions: ROLE_PERMISSIONS.MESSWALA };
  const actor = { userId: user.id, ipAddress: undefined };

  // Students (never opted in to WhatsApp, so nothing can be sent) and kitchen staff (nobody knows their password).
  const messService = createMessService(prisma);
  for (let i = 0; i < 40; i += 1) {
    const phone = `+9100000${20001 + i}`; // no Indian mobile starts with 0
    if (await prisma.messMember.count({ where: { messId: DEMO_MESS_ID, user: { phone } } })) continue;
    await messService.addMember(tenant, { role: "STUDENT", name: `${FIRST[i % 10]} ${LAST[Math.floor(i / 10)]}`, phone }, actor);
  }
  for (const [i, name] of STAFF.entries()) {
    const email = `kitchen${i + 1}@demo.aaharvatika.invalid`;
    const staff = await prisma.user.upsert({
      where: { email },
      create: { email, name, passwordHash: await hashPassword(randomBytes(32).toString("hex"), options.passwordHashing) },
      update: {},
      select: { id: true },
    });
    if (await prisma.messMember.count({ where: { messId: DEMO_MESS_ID, userId: staff.id } })) continue;
    await messService.addMember(tenant, { role: "KITCHEN_STAFF", email }, actor);
  }

  // Meal types, service times, a weekly template and the next week's menus.
  const mealTypes = createMealTypeService(prisma);
  for (const t of DEFAULT_MEAL_TYPES) {
    await prisma.mealType.upsert({
      where: { messId_defaultKey: { messId: DEMO_MESS_ID, defaultKey: t.defaultKey } },
      create: { messId: DEMO_MESS_ID, ...t },
      update: {},
    });
  }
  const types = await mealTypes.list(tenant, { includeArchived: false });
  // Service times start TOMORROW: starting today could lock a meal already due, which the database forbids.
  const tomorrow = new Date(Date.parse(`${types.businessDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  for (const type of types.items) {
    const window = type.defaultKey ? WINDOWS[type.defaultKey] : null;
    if (!window || type.currentWindow || type.upcomingWindows.length) continue;
    await mealTypes.setServiceWindow(tenant, type.id, { startsAt: window[0], endsAt: window[1], effectiveFrom: tomorrow }, actor);
  }
  const templates = createTemplateService(prisma);
  const found = (await templates.list(tenant, { includeArchived: false })).items[0];
  const template = found ?? (await templates.create(tenant, { name: "Standard Week", description: "The demo mess's weekly menu" }, actor));
  if (!found) {
    await templates.update(
      tenant,
      template.id,
      {
        name: template.name,
        description: template.description,
        expectedRevision: template.revision,
        meals: Array.from({ length: 7 }, (_, day) =>
          types.items.flatMap((type) =>
            type.defaultKey ? [{ weekday: day + 1, mealTypeId: type.id, note: null, items: DISHES[type.defaultKey][day]!.split(", ").map((name) => ({ name, description: null, note: null })) }] : [],
          ),
        ).flat(),
      },
      actor,
    );
    await mealTypes.setSettings(tenant, { defaultTemplateId: template.id }, actor);
  }
  const today = (await mealTypes.list(tenant, { includeArchived: false })).businessDate;
  const plus = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const publications = createPublicationService(prisma);
  const range = { from: today, to: plus(6), templateId: template.id, closedDays: "skip" as const };
  const preview = await publications.preview(tenant, range);
  await publications.publish(tenant, { ...range, digest: preview.digest }, actor);

  // Stock and the last two weeks of staff attendance.
  const inventory = createInventoryService(prisma);
  const have = new Set((await inventory.list(tenant, "include")).items.map((i) => i.name));
  for (const [name, unit, quantity, lowStockLevel] of STOCK) {
    if (have.has(name)) continue;
    const item = await inventory.create(tenant, { name, unit, lowStockLevel }, actor);
    await inventory.record(tenant, item.id, { kind: "PURCHASE", quantity, occurredOn: today, costPaise: null, supplier: "Demo Market Yard", reason: null }, actor);
  }
  const attendance = createAttendanceService(prisma);
  const staff = await prisma.messMember.findMany({ where: { messId: DEMO_MESS_ID, role: "KITCHEN_STAFF" }, select: { id: true } });
  for (let back = 13; back >= 0; back -= 1) {
    for (const [i, member] of staff.entries()) {
      const date = plus(-back);
      if (await prisma.staffAttendance.count({ where: { messId: DEMO_MESS_ID, memberId: member.id, date: new Date(`${date}T00:00:00Z`) } })) continue;
      await attendance.mark(tenant, { memberId: member.id, date, status: (back + i) % 9 === 0 ? "ON_LEAVE" : "PRESENT" }, actor);
    }
  }
}
