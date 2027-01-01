import { createInventoryItemSchema, createTripSchema, PERMISSIONS, recordStockMovementSchema, STOCK_UNIT_LABELS, STOCK_UNITS, updateInventoryItemSchema, type StockUnit } from "@aaharvatika/shared";
import { z } from "zod";
import { createAttendanceService } from "../../attendance/attendance.service.js";
import { createAnnouncementService } from "../../announcements/announcement.service.js";
import { createDeliveryService } from "../../delivery/delivery.service.js";
import { createInventoryService } from "../../inventory/inventory.service.js";
import { addDays } from "../../menus/domain/calendar.js";
import { createMessService } from "../../mess/mess.service.js";
import { createTodayService } from "../../operations/today.service.js";
import { createShortageService } from "../../shortages/shortage.service.js";
import { createStaffInvitationService } from "../../staff-invitations/staff-invitation.service.js";
import { rupees } from "../../whatsapp/info-text.js";
import { reportedShortages, type OwnerAccess } from "../../whatsapp/owner-info.js";
import type { OwnerToolOptions } from "./context.js";
import { Ask, askMeal, askReason, clean, DAY_HINT, dateLabel, dayText, list, name, none, one, toPaise, words, type Feature, type Kit } from "./kit.js";

const number = z.number().nonnegative().max(1_000_000);
const unitOf = (i: { unit: string }) => STOCK_UNIT_LABELS[i.unit as StockUnit];

/** Stock beyond adding and using it, the kitchen, deliveries and the staff. */
export function createOperationTools(
  kit: Kit,
  options: OwnerToolOptions,
): Feature<"STOCK_PURCHASE" | "STOCK_WASTE" | "STOCK_COUNT" | "STOCK_ITEM_ADD" | "STOCK_LOW_LEVEL" | "TRIP_CREATE" | "TRIP_CANCEL" | "TRIP_COMPLETE" | "STOP_CONFIRM" | "STAFF_REMOVE" | "STAFF_RESTORE"> {
  const { prisma, read, write, today, onDay, people, student, mealType, mealNames } = kit;
  const clocked = options.clock ? { clock: options.clock } : {};
  const inventory = createInventoryService(prisma, clocked);
  const day = createTodayService(prisma, options);
  const shortages = createShortageService(prisma, options);
  const announcements = createAnnouncementService(prisma, options);
  const delivery = createDeliveryService(prisma, clocked);
  const messes = createMessService(prisma);
  const invitations = createStaffInvitationService(prisma, clocked);
  const attendance = createAttendanceService(prisma, clocked);

  const item = async (access: OwnerAccess, query: string) => one((await inventory.list(access.tenant, "exclude")).items, (i) => i.name, query, "stock item", { field: "item" });
  const askItem = { key: "item", ask: "Which stock item?" } as const;
  const askQuantity = { key: "quantity", kind: "amount", ask: async (access: OwnerAccess, v: Record<string, unknown>) => `How many ${unitOf(await item(access, String(v["item"])))}?` } as const;

  // ── Deliveries: a trip is named by its partner; only today's planned or running ones can be changed here ────
  async function trip(access: OwnerAccess, partner: string | undefined, states: readonly string[]) {
    const date = await today(access.messId);
    const open = (await delivery.listTrips(access.tenant, { date, limit: 100 })).items.filter((t) => states.includes(t.status));
    if (open.length === 0) throw new Ask(`There is no ${states.map(words).join(" or ")} delivery trip today.`);
    if (partner === undefined && open.length === 1) return open[0]!;
    if (partner === undefined) throw new Ask("Whose trip?", "partner", [...new Set(open.map((t) => t.partnerName))]);
    return one(open, (t) => t.partnerName, partner, "trip today", { field: "partner", describe: (t) => `${t.partnerName}: ${t.stopCount} stops, ${words(t.status)}` });
  }
  const askPartner = { key: "partner", ask: async (access: OwnerAccess) => {
    const active = (await delivery.listPartners(access.tenant)).items.filter((p) => p.active);
    if (!active.length) throw new Ask("There is no active delivery partner. Invite one from the dashboard (Staff).");
    return { text: "Which delivery partner?", choices: active.map((p) => p.name ?? "").filter(Boolean) };
  } } as const;

  const team = async (access: OwnerAccess, active: boolean) => [
    ...(await people(access.messId, "KITCHEN_STAFF", active)).map((p) => ({ ...p, role: "KITCHEN_STAFF" as const })),
    ...(await people(access.messId, "DELIVERY_PARTNER", active)).map((p) => ({ ...p, role: "DELIVERY_PARTNER" as const })),
  ];
  const ROLE = { KITCHEN_STAFF: "kitchen staff", DELIVERY_PARTNER: "delivery partner" } as const;

  const tools = [
    // ── Stock ─────────────────────────────────────────────────────────────────────────────────────────────
    read("stock_history", PERMISSIONS.INVENTORY_MANAGE, "Recent stock movements: purchases with supplier and cost, usage, wastage. kind and item limit it.", z.strictObject({ item: name.optional(), kind: z.enum(["PURCHASE", "STOCK_IN", "USAGE", "WASTAGE", "ADJUSTMENT"]).optional() }), async (access, i) => {
      const only = i.item ? await item(access, i.item) : null;
      const { items } = await inventory.movements(access.tenant, { limit: 12, ...(only ? { itemId: only.id } : {}), ...(i.kind ? { kind: i.kind } : {}) });
      return `${clean(access.messName)} · stock history${only ? `: ${clean(only.name)}` : ""}\n${list(items.map((m) => `• ${dateLabel(m.occurredOn)} ${clean(m.itemName)}: ${words(m.kind)} ${m.quantity} ${unitOf(m)}${m.costPaise ? `, ${rupees(m.costPaise)}` : ""}${m.supplier ? `, from ${clean(m.supplier)}` : ""}`), "Nothing recorded.")}`;
    }),
    write({
      name: "record_purchase",
      description: "Record stock bought, with its total cost in rupees and the supplier. For stock that just arrived use add_stock.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_PURCHASE",
      input: z.strictObject({ item: name.optional(), quantity: number.optional(), cost: number.optional(), supplier: name.optional(), expires_in_days: z.number().int().min(0).max(1000).optional() }),
      steps: [askItem, askQuantity, { key: "cost", ask: "What did it cost in all, in rupees?", kind: "amount" }],
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        const occurredOn = await today(access.messId);
        const expiresOn = i.expires_in_days === undefined ? "" : addDays(occurredOn, i.expires_in_days);
        const params = { itemId: found.id, quantity: String(i.quantity), occurredOn, expiresOn, costPaise: String(toPaise(i.cost)), supplier: i.supplier ?? "" };
        recordStockMovementSchema.parse({ kind: "PURCHASE", quantity: params.quantity, occurredOn, costPaise: toPaise(i.cost) });
        return { params, summary: `Record a purchase of ${i.quantity} ${unitOf(found)} of ${clean(found.name)} for ${rupees(toPaise(i.cost))}${i.supplier ? ` from ${clean(i.supplier)}` : ""}${expiresOn ? `, expiring ${dateLabel(expiresOn)}` : ""} (now ${found.balance}). This is stock only: the expense book is separate.` };
      },
    }),
    write({
      name: "waste_stock",
      description: "Record stock thrown away, spoiled or expired. reason is why.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_WASTE",
      input: z.strictObject({ item: name.optional(), quantity: number.optional(), reason: z.string().trim().min(3).max(200).optional() }),
      steps: [askItem, askQuantity, askReason("Why was it wasted?")],
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        const params = { itemId: found.id, quantity: String(i.quantity), occurredOn: await today(access.messId), reason: i.reason };
        recordStockMovementSchema.parse({ kind: "WASTAGE", ...params });
        return { params, summary: `Record ${i.quantity} ${unitOf(found)} of ${clean(found.name)} as WASTED (now ${found.balance}). Reason: ${clean(i.reason)}.` };
      },
    }),
    write({
      name: "count_stock",
      description: "Correct the stock of an item to what was counted.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_COUNT",
      input: z.strictObject({ item: name.optional(), quantity: number.optional() }),
      steps: [askItem, askQuantity],
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        const params = { itemId: found.id, countedQuantity: String(i.quantity), occurredOn: await today(access.messId) };
        recordStockMovementSchema.parse({ kind: "ADJUSTMENT", ...params, reason: "Counted" });
        return { params, summary: `Correct ${clean(found.name)} from ${found.balance} to ${i.quantity} ${unitOf(found)} (counted).` };
      },
    }),
    write({
      name: "add_stock_item",
      description: "Add a new item to the inventory. low_level is when to warn, only if they said one.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_ITEM_ADD",
      input: z.strictObject({ item_name: name.optional(), unit: z.enum(STOCK_UNITS).optional(), low_level: number.optional() }),
      steps: [{ key: "item_name", ask: "What is the item called?" }, { key: "unit", ask: "In which unit is it counted?", choices: STOCK_UNITS.map((u) => ({ label: STOCK_UNIT_LABELS[u], value: u })) }],
      prepare: async (_access, i) => {
        createInventoryItemSchema.parse({ name: i.item_name, unit: i.unit, lowStockLevel: i.low_level === undefined ? null : String(i.low_level) });
        return { params: { name: i.item_name, unit: i.unit, lowStockLevel: i.low_level === undefined ? "" : String(i.low_level) }, summary: `Add the stock item ${clean(i.item_name)}, counted in ${STOCK_UNIT_LABELS[i.unit]}${i.low_level === undefined ? "" : `, warn at ${i.low_level}`}. The unit cannot change later. It starts at 0.` };
      },
    }),
    write({
      name: "set_low_stock_level",
      description: "Set at how much of an item to warn that stock is low.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_LOW_LEVEL",
      input: z.strictObject({ item: name.optional(), quantity: number.optional() }),
      steps: [askItem, askQuantity],
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        updateInventoryItemSchema.parse({ lowStockLevel: String(i.quantity) });
        return { params: { itemId: found.id, lowStockLevel: String(i.quantity) }, summary: `Warn when ${clean(found.name)} falls to ${i.quantity} ${unitOf(found)} (now: ${found.lowStockLevel ?? "no warning"}).` };
      },
    }),

    // ── Kitchen and collection ────────────────────────────────────────────────────────────────────────────
    read("kitchen_status", PERMISSIONS.MEALS_VIEW, "Cooking status and how many plates to cook for each of today's meals.", none, async (access) => {
      const view = await day.today(access.tenant, "MESSWALA");
      return `${clean(access.messName)} · kitchen ${dateLabel(view.date)}\n${list(view.meals.map((m) => `• ${clean(m.name)}: ${m.closed ? "closed" : `${words(m.cooking.status)}, cook ${m.counts.expectedTotal}${m.counts.guests ? ` (${m.counts.guests} guests)` : ""}, ${m.counts.collected} collected${m.items.length ? `; ${m.items.slice(0, 4).map((x) => clean(x.name)).join(", ")} need extra or fewer portions` : ""}`}`), "No meals set up.")}`;
    }),
    read("not_collected", PERMISSIONS.MEALS_VIEW, "Which students are expected for one of today's meals but have not collected it yet.", z.strictObject({ meal: name }), async (access, i) => {
      const type = await mealType(access, i.meal);
      const date = await today(access.messId);
      // The announcement preview already sorts every student for a meal (collected, skipped, not on the plan…).
      const view = await announcements.preview(access.tenant, { kind: "MEAL_CANCELLED", date, mealTypeId: type.id, message: "not sent", includeReview: false });
      const waiting = view.students.filter((s) => ["SEND", "REVIEW", "OPTED_OUT", "NO_WHATSAPP"].includes(s.group));
      return `${clean(type.name)} today: ${view.counts.COLLECTED} collected, ${waiting.length} not yet, ${view.counts.SKIPPED} skipped${view.mealClosed ? ". The meal is closed" : ""}\n${list(waiting.map((s) => `• ${clean(s.studentName)}`), "Nobody is waiting.", 25)}`;
    }),
    write({
      name: "decide_shortage",
      description: "For a food shortage the kitchen reported today: notify (tell students who have not collected) or dismiss. meal is the meal it is about.",
      permission: PERMISSIONS.SHORTAGES_AUTHORIZE,
      kind: "REPORT_STATUS", // never used: prepare always names the decision itself
      input: z.strictObject({ meal: name.optional(), action: z.enum(["notify", "dismiss"]).optional() }),
      steps: [askMeal(mealNames), { key: "action", ask: "Tell the students who have not collected, or dismiss it?", choices: [{ label: "Notify", value: "notify" }, { label: "Dismiss", value: "dismiss" }] }],
      prepare: async (access, i) => {
        const waiting = (await reportedShortages(prisma, access.messId, options)).map((s) => ({ ...s, name: s.mealType.name }));
        if (!waiting.length) throw new Ask("No shortage is waiting for a decision today.");
        const s = one(waiting, (x) => x.name, i.meal, "waiting shortage", { field: "meal", describe: (x) => `${x.name}: ${x.itemNames.join(", ") || "the meal"}` });
        const what = `${clean(s.name)}${s.itemNames.length ? ` (${s.itemNames.map(clean).join(", ")})` : ""}`;
        if (i.action === "dismiss") return { kind: "SHORTAGE_DISMISS", params: { shortageId: s.id }, summary: `DISMISS the shortage of ${what}. Nothing is sent to students.` };
        const { students } = await shortages.recipients(access.tenant, s.id).catch(() => ({ students: [] as unknown[] }));
        return { kind: "SHORTAGE_AUTHORIZE", params: { shortageId: s.id }, summary: `NOTIFY the students who have not collected ${what} that it ran short.${students.length ? ` ${students.length} cannot be reached on WhatsApp and must be told in person.` : ""}` };
      },
    }),

    // ── Deliveries ────────────────────────────────────────────────────────────────────────────────────────
    read("delivery_trips", PERMISSIONS.DELIVERY_MANAGE, `Delivery trips of a day and how far they are. ${DAY_HINT}`, z.strictObject({ day: dayText.optional() }), async (access, i) => {
      const date = await onDay(access, i.day, i.day && /yesterday|last/i.test(i.day) ? "past" : "future");
      const { items } = await delivery.listTrips(access.tenant, { date, limit: 50 });
      const lines = await Promise.all(items.slice(0, 10).map(async (t) => {
        const late = t.status === "ACTIVE" ? (await delivery.listDelays(access.tenant, t.id)).items[0] : undefined;
        return `• ${clean(t.partnerName)}: ${words(t.status)}, ${t.confirmedCount} of ${t.stopCount} confirmed${late ? `, delay: ${words(late.reason)}` : ""}`;
      }));
      return `${clean(access.messName)} · deliveries ${dateLabel(date)}: ${items.length}\n${list(lines, "No trips.")}`;
    }),
    read("delivery_partners", PERMISSIONS.DELIVERY_MANAGE, "The mess's delivery partners.", none, async (access) => {
      const { items } = await delivery.listPartners(access.tenant);
      return `${clean(access.messName)} · delivery partners\n${list(items.map((p) => `• ${clean(p.name ?? "No name")}${p.active ? "" : " (removed)"}`), "None yet. Invite one from the dashboard (Staff).")}`;
    }),
    write({
      name: "create_delivery_trip",
      description: `Plan a delivery trip for a partner. students is a comma-separated list of names, or all for every student with home delivery. ${DAY_HINT}`,
      permission: PERMISSIONS.DELIVERY_MANAGE,
      kind: "TRIP_CREATE",
      input: z.strictObject({ partner: name.optional(), meal: name.optional(), students: z.string().trim().min(2).max(400).optional(), day: dayText.optional() }),
      steps: [askPartner, askMeal(mealNames), { key: "students", ask: "Which students? Send their names separated by commas, or All for everyone with home delivery.", choices: [{ label: "All", value: "all" }] }],
      prepare: async (access, i) => {
        const partner = one((await delivery.listPartners(access.tenant)).items.filter((p) => p.active), (p) => p.name ?? "", i.partner, "active delivery partner", { field: "partner" });
        const type = await mealType(access, i.meal, "meal");
        const serviceDate = await onDay(access, i.day);
        const atHome = new Set((await prisma.studentDeliveryAddress.findMany({ where: { messId: access.messId, preference: "HOME_DELIVERY" }, select: { memberId: true } })).map((a) => a.memberId));
        let chosen: { id: string; name: string }[];
        if (/^(?:all|everyone|sab|sagle)$/i.test(i.students)) {
          chosen = (await people(access.messId, "STUDENT")).filter((p) => atHome.has(p.id));
          if (!chosen.length) throw new Ask("No active student has chosen home delivery.");
        } else {
          chosen = [];
          for (const n of i.students.split(/[,\n]| and /i).map((x) => x.trim()).filter(Boolean)) chosen.push(await student(access.messId, n, "students"));
          const without = chosen.filter((c) => !atHome.has(c.id));
          if (without.length) throw new Ask(`${without.map((c) => clean(c.name)).join(", ")} ${without.length === 1 ? "has" : "have"} not chosen home delivery. Set the address on the dashboard (Deliveries), or send the other names.`, "students");
        }
        const studentIds = [...new Set(chosen.map((c) => c.id))];
        createTripSchema.parse({ partnerMemberId: partner.memberId, mealTypeId: type.id, serviceDate, studentIds });
        return { params: { partnerMemberId: partner.memberId, mealTypeId: type.id, serviceDate, studentIds: JSON.stringify(studentIds) }, summary: `Plan a delivery trip for ${clean(partner.name ?? "the partner")}: ${clean(type.name)} on ${dateLabel(serviceDate)}, ${studentIds.length} stops in this order: ${list(chosen.map((c) => clean(c.name)), "", 15).replaceAll("\n", ", ")}.` };
      },
    }),
    write({
      name: "cancel_delivery_trip",
      description: "Cancel today's planned or running delivery trip of a partner.",
      permission: PERMISSIONS.DELIVERY_MANAGE,
      kind: "TRIP_CANCEL",
      input: z.strictObject({ partner: name.optional() }),
      steps: [{ ...askPartner, when: async (access) => (await delivery.listTrips(access.tenant, { date: await today(access.messId), limit: 100 })).items.filter((t) => t.status === "PLANNED" || t.status === "ACTIVE").length > 1 }],
      prepare: async (access, i) => {
        const t = await trip(access, i.partner, ["PLANNED", "ACTIVE"]);
        return { params: { tripId: t.id }, summary: `CANCEL ${clean(t.partnerName)}'s ${words(t.status)} trip of today (${t.stopCount} stops, ${t.confirmedCount} confirmed). Stops not confirmed yet are cancelled too.` };
      },
    }),
    write({
      name: "complete_delivery_trip",
      description: "End a partner's running delivery trip by hand.",
      permission: PERMISSIONS.DELIVERY_MANAGE,
      kind: "TRIP_COMPLETE",
      input: z.strictObject({ partner: name.optional() }),
      steps: [{ ...askPartner, when: async (access) => (await delivery.listTrips(access.tenant, { date: await today(access.messId), status: "ACTIVE", limit: 100 })).items.length > 1 }],
      prepare: async (access, i) => {
        const t = await trip(access, i.partner, ["ACTIVE"]);
        return { params: { tripId: t.id }, summary: `END ${clean(t.partnerName)}'s running trip (${t.confirmedCount} of ${t.stopCount} stops confirmed).` };
      },
    }),
    write({
      name: "confirm_delivery",
      description: "Confirm that one student got today's delivery.",
      permission: PERMISSIONS.DELIVERY_MANAGE,
      kind: "STOP_CONFIRM",
      input: z.strictObject({ student: name.optional() }),
      steps: [{ key: "student", ask: "Which student got their delivery?" }],
      prepare: async (access, i) => {
        const date = await today(access.messId);
        const open = (await delivery.listTrips(access.tenant, { date, limit: 100 })).items.filter((t) => t.status === "ACTIVE" || t.status === "COMPLETED");
        const stops = (await Promise.all(open.map((t) => delivery.getTrip(access.tenant, t.id)))).flatMap((t) => t.stops.map((s) => ({ ...s, tripId: t.id, partnerName: t.partnerName }))).filter((s) => s.status === "ASSIGNED" || s.status === "DELIVERED");
        const s = one(stops, (x) => x.studentName, i.student, "open delivery today", { field: "student", describe: (x) => `${x.studentName} (${x.partnerName})` });
        return { params: { tripId: s.tripId, stopId: s.id }, summary: `Confirm that ${clean(s.studentName)} received today's delivery from ${clean(s.partnerName)}.` };
      },
    }),

    // ── Staff ─────────────────────────────────────────────────────────────────────────────────────────────
    read("staff_list", PERMISSIONS.MEMBERS_VIEW, "Kitchen staff, delivery partners and open invitations.", none, async (access) => {
      const [now, gone, invited, marked] = await Promise.all([team(access, true), team(access, false), invitations.list(access.tenant), attendance.day(access.tenant)]);
      const status = new Map(marked.staff.map((s) => [s.memberId, s.record?.status]));
      return [
        `${clean(access.messName)} · staff: ${now.length}`,
        list(now.map((p) => `• ${clean(p.name)}, ${ROLE[p.role]}${status.get(p.id) ? `, ${words(status.get(p.id)!)} today` : ""}`), "Nobody yet."),
        ...(gone.length ? [`Removed: ${gone.slice(0, 8).map((p) => clean(p.name)).join(", ")}`] : []),
        ...(invited.items.length ? [`Invited: ${invited.items.map((x) => `${clean(x.name)} (${words(x.status)})`).join(", ")}`] : []),
        "New staff are invited from the dashboard, because the invitation link is private to them.",
      ].join("\n");
    }),
    write({
      name: "remove_staff",
      description: "Remove (deactivate) a kitchen staff member or delivery partner who left.",
      permission: PERMISSIONS.MEMBERS_MANAGE,
      kind: "STAFF_REMOVE",
      input: z.strictObject({ name: name.optional() }),
      steps: [{ key: "name", ask: "Who left? Send their name." }],
      prepare: async (access, i) => {
        const p = one(await team(access, true), (x) => x.name, i.name, "staff member", { field: "name", describe: (x) => `${x.name}, ${ROLE[x.role]}` });
        return { params: { memberId: p.id }, summary: `REMOVE ${clean(p.name)} (${ROLE[p.role]}). They lose access at once. Their attendance and history stay.` };
      },
    }),
    write({
      name: "restore_staff",
      description: "Bring back a removed staff member or delivery partner.",
      permission: PERMISSIONS.MEMBERS_MANAGE,
      kind: "STAFF_RESTORE",
      input: z.strictObject({ name: name.optional() }),
      steps: [{ key: "name", ask: "Who is coming back? Send their name." }],
      prepare: async (access, i) => {
        const p = one(await team(access, false), (x) => x.name, i.name, "removed staff member", { field: "name", describe: (x) => `${x.name}, ${ROLE[x.role]}` });
        return { params: { memberId: p.id, role: p.role }, summary: `Bring back ${clean(p.name)} as ${ROLE[p.role]}. They get their access again.` };
      },
    }),
  ];

  const stock = async (access: OwnerAccess, itemId: string, body: Record<string, unknown>, actor: Parameters<typeof inventory.record>[3]) => {
    await inventory.record(access.tenant, itemId, recordStockMovementSchema.parse(body), actor);
    return "DONE";
  };
  return {
    tools,
    execute: {
      STOCK_PURCHASE: ({ access, need, actor }) => stock(access, need("itemId"), { kind: "PURCHASE", quantity: need("quantity"), occurredOn: need("occurredOn"), expiresOn: need("expiresOn") || null, costPaise: Number(need("costPaise")), supplier: need("supplier") || null, reason: "Recorded over WhatsApp" }, actor),
      STOCK_WASTE: ({ access, need, actor }) => stock(access, need("itemId"), { kind: "WASTAGE", quantity: need("quantity"), occurredOn: need("occurredOn"), reason: need("reason") }, actor),
      STOCK_COUNT: ({ access, need, actor }) => stock(access, need("itemId"), { kind: "ADJUSTMENT", countedQuantity: need("countedQuantity"), occurredOn: need("occurredOn"), reason: "Counted, recorded over WhatsApp" }, actor),
      STOCK_ITEM_ADD: async ({ access, need, actor }) => (await inventory.create(access.tenant, createInventoryItemSchema.parse({ name: need("name"), unit: need("unit"), lowStockLevel: need("lowStockLevel") || null }), actor), "DONE"),
      STOCK_LOW_LEVEL: async ({ access, need, actor }) => (await inventory.update(access.tenant, need("itemId"), updateInventoryItemSchema.parse({ lowStockLevel: need("lowStockLevel") }), actor), "DONE"),
      TRIP_CREATE: async ({ access, need, actor }) => (await delivery.createTrip(access.tenant, createTripSchema.parse({ partnerMemberId: need("partnerMemberId"), mealTypeId: need("mealTypeId"), serviceDate: need("serviceDate"), studentIds: JSON.parse(need("studentIds")) as unknown }), actor), "DONE"),
      TRIP_CANCEL: async ({ access, need, actor }) => (await delivery.cancelTrip(access.tenant, need("tripId"), actor), "DONE"),
      TRIP_COMPLETE: async ({ access, need, actor }) => (await delivery.completeTrip(access.tenant, need("tripId"), actor), "DONE"),
      STOP_CONFIRM: async ({ access, need, actor }) => (await delivery.confirmStop(access.tenant, need("tripId"), need("stopId"), actor), "DONE"),
      STAFF_REMOVE: async ({ access, need, actor }) => (await messes.deactivateMember(access.tenant, need("memberId"), actor), "DONE"),
      STAFF_RESTORE: async ({ access, need, actor }) => (await messes.reactivateMember(access.tenant, need("memberId"), { role: z.enum(["KITCHEN_STAFF", "DELIVERY_PARTNER"]).parse(need("role")) }, actor), "DONE"),
    },
  };
}
