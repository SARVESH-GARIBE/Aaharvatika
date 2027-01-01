import { GUEST_PAYMENT_METHODS, PERMISSIONS, cancelGuestMealSchema, createGuestMealSchema, recordGuestPaymentSchema, setGuestPriceSchema } from "@aaharvatika/shared";
import { z } from "zod";
import { createCycleService } from "../../billing/cycle.service.js";
import { createLedgerService } from "../../billing/ledger.service.js";
import { createFeeReminderService } from "../../fee-reminders/fee-reminders.service.js";
import { createGuestMealService } from "../../guest-meals/guest-meals.service.js";
import { createPlatformBillingService } from "../../platform-billing/platform-billing.service.js";
import { rupees } from "../../whatsapp/info-text.js";
import type { OwnerAccess } from "../../whatsapp/owner-info.js";
import { addDays } from "../../menus/domain/calendar.js";
import type { OwnerToolOptions } from "./context.js";
import { amount, Ask, askAmount, askMeal, askReason, clean, DAY_HINT, dateLabel, dayText, lastDay, list, monthArgs, monthLabel, name, none, one, toPaise, words, type Feature, type Kit } from "./kit.js";

/** Student money beyond single payments, and guest meals (kept apart from students and from the AaharVatika invoice). */
export function createMoneyTools(kit: Kit, options: OwnerToolOptions): Feature<"FEE_REMINDERS" | "GUEST_ADD" | "GUEST_SERVED" | "GUEST_PAYMENT" | "GUEST_CANCEL" | "GUEST_PRICE"> {
  const { prisma, read, write, today, onDay, monthOf, student, mealType, mealNames } = kit;
  const ledger = createLedgerService(prisma, options);
  const cycles = createCycleService(prisma, options);
  const guests = createGuestMealService(prisma, options);
  const platform = createPlatformBillingService(prisma, { client: undefined });
  const reminders = createFeeReminderService(prisma, { connected: options.deliveryEnabled ?? false, templateConfigured: options.templates?.feeReminder ?? false });

  /** An entry of the last week or the coming one, by the guest's name. */
  async function guest(access: OwnerAccess, query: string, usable: (g: Awaited<ReturnType<typeof guests.list>>["items"][number]) => boolean) {
    const now = await today(access.messId);
    const items = (await guests.list(access.tenant, { from: addDays(now, -7), to: addDays(now, 7), limit: 200 })).items.filter(usable);
    return one(items, (g) => g.guestName, query, "such guest entry (last or next 7 days)", { field: "guest_name", describe: (g) => `${g.guestName}: ${g.quantity} ${g.mealName}, ${dateLabel(g.serviceDate)}` });
  }
  const askGuest = { key: "guest_name", ask: "Which guest? Send the name on the entry." } as const;

  const tools = [
    read("dues_list", PERMISSIONS.BILLING_VIEW, "Every student who owes money, largest first, with totals.", none, async (access) => {
      const { accounts, totals } = await ledger.listAccounts(access.tenant, "due");
      const owing = [...accounts].sort((a, b) => b.balancePaise - a.balancePaise);
      return `${clean(access.messName)} · pending dues: ${rupees(totals.duePaise)} from ${owing.length}\n${list(owing.map((a) => `• ${clean(a.studentName)}: ${rupees(a.balancePaise)}`), "Nobody owes anything.", 25)}`;
    }),
    read("recent_payments", PERMISSIONS.BILLING_VIEW, "The latest payments received from students.", none, async (access) => {
      const { entries } = await ledger.recentEntries(access.tenant, 50);
      const paid = entries.filter((e) => e.type === "PAYMENT");
      return `${clean(access.messName)} · latest payments\n${list(paid.slice(0, 12).map((e) => `• ${dateLabel(e.postedOn)} ${clean(e.studentName)}: ${rupees(Math.abs(e.amountPaise))}${e.reversedByEntryId ? " (reversed)" : ""}`), "None recorded.")}`;
    }),
    read("billing_months", PERMISSIONS.BILLING_VIEW, "Billing months: which are open or closed and the totals of the latest.", none, async (access) => {
      const all = await cycles.list(access.tenant);
      const latest = [...all.cycles].sort((a, b) => b.month.localeCompare(a.month));
      const head = latest[0];
      const totals = head ? (await cycles.summary(access.tenant, head.id)).accounts.length : 0;
      return [
        `${clean(access.messName)} · billing months`,
        list(latest.slice(0, 6).map((c) => `• ${monthLabel(c.month)}: ${words(c.state)}`), "None opened yet."),
        ...(head ? [`${monthLabel(head.month)} covers ${totals} students.`] : []),
        ...(all.nextMonthToOpen ? [`Next to open: ${monthLabel(all.nextMonthToOpen)}.`] : []),
        "Months are opened and closed on the dashboard, where the bills can be checked first.",
      ].join("\n");
    }),
    read("platform_invoice", PERMISSIONS.PLATFORM_BILLING_MANAGE, "What the mess itself owes AaharVatika (the software's monthly invoice).", none, async (access) => {
      const b = await platform.summary(access.tenant);
      return [
        `${clean(access.messName)} · AaharVatika invoice`,
        `Outstanding: ${rupees(b.outstandingPaise)} (${words(b.subscriptionStatus)})`,
        `This month so far: ${b.currentMonth.billableStudents} active students × ${rupees(b.ratePaise)} = ${rupees(b.currentMonth.estimatedAmountPaise)}. Guests are not counted.`,
        "To pay, open Billing on the dashboard.",
      ].join("\n");
    }),
    write({
      name: "send_fee_reminders",
      description: "Send a WhatsApp fee reminder to students who owe, or to one named student.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "FEE_REMINDERS",
      input: z.strictObject({ student: name.optional() }),
      prepare: async (access, i) => {
        const only = i.student ? await student(access.messId, i.student) : null;
        const due = await reminders.list(access.tenant, only ? { memberId: only.id } : {});
        if (!due.items.length) throw new Ask(only ? `${clean(only.name)} has nothing pending for ${monthLabel(due.month)}.` : `Nobody has fees pending for ${monthLabel(due.month)}.`);
        const to = due.items.filter((r) => r.canSend);
        if (!to.length) throw new Ask(due.whatsapp.connected ? "None of them can be reached on WhatsApp: they have not connected it or opted out." : "WhatsApp is not connected, so no reminder can be sent.");
        const without = due.items.length - to.length;
        return {
          params: { month: due.month, memberIds: JSON.stringify(to.slice(0, 300).map((r) => r.memberId)) },
          summary: `Send a fee reminder for ${monthLabel(due.month)} to ${to.length === 1 ? clean(to[0]!.studentName) : `${Math.min(300, to.length)} students`}, pending ${rupees(to.reduce((n, r) => n + r.outstandingPaise, 0))} in all.${without ? ` ${without} more cannot be reached on WhatsApp.` : ""}${due.whatsapp.templateConfigured ? "" : " NOTE: no approved reminder template is set up, so only students who wrote in the last 24 hours will get it."}`,
        };
      },
    }),

    // ── Guests ────────────────────────────────────────────────────────────────────────────────────────────
    read("guest_meals", PERMISSIONS.BILLING_VIEW, `Guest entries of one day with their payment. ${DAY_HINT}`, z.strictObject({ day: dayText.optional() }), async (access, i) => {
      const date = await onDay(access, i.day);
      const items = (await guests.list(access.tenant, { from: date, to: date, limit: 200 })).items.filter((g) => g.status !== "CANCELLED");
      return `${clean(access.messName)} · guests ${dateLabel(date)}: ${items.reduce((n, g) => n + g.quantity, 0)} meals\n${list(items.map((g) => `• ${clean(g.guestName)}: ${g.quantity} ${clean(g.mealName)}, ${rupees(g.amountPaise)}, ${g.duePaise > 0 ? `${rupees(g.duePaise)} due` : "paid"}, ${g.status === "COLLECTED" ? "served" : "not served yet"}`), "No guests.")}`;
    }),
    read("guest_revenue", PERMISSIONS.BILLING_VIEW, "Guest meals and money for a month. month_number is 1-12; omit for this month.", monthArgs, async (access, i) => {
      const month = await monthOf(access.messId, i);
      const r = await guests.report(access.tenant, `${month}-01`, lastDay(month));
      return [`${clean(access.messName)} · guests in ${monthLabel(month)}`, `Meals: ${r.meals} (${r.entries} entries)`, `Billed ${rupees(r.billedPaise)}, received ${rupees(r.collectedPaise)}, due ${rupees(r.outstandingPaise)}`, ...r.byMeal.map((m) => `• ${clean(m.mealName)}: ${m.meals}, ${rupees(m.billedPaise)}`)].join("\n");
    }),
    read("guest_prices", PERMISSIONS.BILLING_VIEW, "What a guest pays for each meal.", none, async (access) =>
      `${clean(access.messName)} · guest prices\n${list((await guests.prices(access.tenant)).items.filter((p) => !p.archived).map((p) => `• ${clean(p.mealName)}: ${p.pricePaise === null ? "not set" : rupees(p.pricePaise)}`), "No meals set up.")}`,
    ),
    write({
      name: "add_guest_meal",
      description: `Register a guest (not a student) for a meal. quantity is how many plates, 1 if not said. ${DAY_HINT}`,
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "GUEST_ADD",
      input: z.strictObject({ guest_name: name.optional(), meal: name.optional(), quantity: z.number().int().positive().max(50).optional(), day: dayText.optional() }),
      steps: [{ key: "guest_name", ask: "What is the guest's name?" }, askMeal(mealNames)],
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal, "meal");
        const serviceDate = await onDay(access, i.day);
        const quantity = i.quantity ?? 1;
        const price = (await guests.prices(access.tenant)).items.find((p) => p.mealTypeId === type.id)?.pricePaise;
        if (!price) throw new Ask(`There is no guest price for ${clean(type.name)}. Set it first: say "guest ${clean(type.name)} price 80".`);
        createGuestMealSchema.parse({ guestName: i.guest_name, serviceDate, mealTypeId: type.id, quantity });
        return { params: { guestName: i.guest_name, serviceDate, mealTypeId: type.id, quantity: String(quantity) }, summary: `Register guest ${clean(i.guest_name)}: ${quantity} ${clean(type.name)} on ${dateLabel(serviceDate)}, ${rupees(price * quantity)} to pay. Guests are not counted as students.` };
      },
    }),
    write({
      name: "guest_served",
      description: "Mark that a registered guest was served today.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "GUEST_SERVED",
      input: z.strictObject({ guest_name: name.optional() }),
      steps: [askGuest],
      prepare: async (access, i) => {
        const now = await today(access.messId);
        const g = await guest(access, i.guest_name, (x) => x.status === "REGISTERED" && x.serviceDate === now);
        return { params: { guestMealId: g.id }, summary: `Mark ${clean(g.guestName)}'s ${g.quantity} ${clean(g.mealName)} as served.` };
      },
    }),
    write({
      name: "guest_payment",
      description: "Record money already received from a guest. amount is in rupees. Never guess the method.",
      permission: PERMISSIONS.PAYMENTS_RECORD,
      kind: "GUEST_PAYMENT",
      input: z.strictObject({ guest_name: name.optional(), amount: amount.optional(), method: z.enum(GUEST_PAYMENT_METHODS).optional() }),
      steps: [askGuest, askAmount, { key: "method", ask: "How did they pay: cash, UPI, bank transfer or other?", choices: [{ label: "Cash", value: "CASH" }, { label: "UPI", value: "UPI" }, { label: "Bank transfer", value: "BANK_TRANSFER" }, { label: "Other", value: "OTHER" }] }],
      prepare: async (access, i) => {
        const g = await guest(access, i.guest_name, (x) => x.status !== "CANCELLED" && x.duePaise > 0);
        const amountPaise = toPaise(i.amount);
        if (amountPaise > g.duePaise) throw new Ask(`${clean(g.guestName)} owes only ${rupees(g.duePaise)}. How much did they pay?`, "amount");
        const receivedOn = await today(access.messId);
        recordGuestPaymentSchema.parse({ amountPaise, method: i.method, receivedOn });
        return { params: { guestMealId: g.id, amountPaise: String(amountPaise), method: i.method, receivedOn }, summary: `Record ${rupees(amountPaise)} (${words(i.method)}) received today from guest ${clean(g.guestName)} for ${dateLabel(g.serviceDate)}. Due before this: ${rupees(g.duePaise)}.` };
      },
    }),
    write({
      name: "cancel_guest_meal",
      description: "Cancel a guest's entry that was not served or paid.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "GUEST_CANCEL",
      input: z.strictObject({ guest_name: name.optional(), reason: z.string().trim().min(3).max(200).optional() }),
      steps: [askGuest, askReason("Why is it cancelled?")],
      prepare: async (access, i) => {
        const g = await guest(access, i.guest_name, (x) => x.status === "REGISTERED");
        if (g.paidPaise > 0) throw new Ask(`${clean(g.guestName)} has already paid ${rupees(g.paidPaise)}. Cancel that payment on the dashboard first.`);
        cancelGuestMealSchema.parse({ reason: i.reason });
        return { params: { guestMealId: g.id, reason: i.reason }, summary: `CANCEL the entry of guest ${clean(g.guestName)}: ${g.quantity} ${clean(g.mealName)} on ${dateLabel(g.serviceDate)}. Reason: ${clean(i.reason)}.` };
      },
    }),
    write({
      name: "set_guest_price",
      description: "Set what a guest pays for one meal. amount is in rupees.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "GUEST_PRICE",
      input: z.strictObject({ meal: name.optional(), amount: amount.optional() }),
      steps: [askMeal(mealNames), askAmount],
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal, "meal");
        const { pricePaise } = setGuestPriceSchema.parse({ pricePaise: toPaise(i.amount) });
        const was = (await guests.prices(access.tenant)).items.find((p) => p.mealTypeId === type.id)?.pricePaise;
        return { params: { mealTypeId: type.id, pricePaise: String(pricePaise) }, summary: `Set the guest price of ${clean(type.name)} to ${rupees(pricePaise)} (now ${was ? rupees(was) : "not set"}). Entries already made keep their price.` };
      },
    }),
  ];

  return {
    tools,
    execute: {
      FEE_REMINDERS: async ({ access, need, actor }) => {
        const memberIds = z.array(z.uuid()).min(1).max(300).parse(JSON.parse(need("memberIds")));
        return `DONE:${(await reminders.send(access.tenant, { month: need("month"), memberIds }, actor.userId)).totals.queued}`;
      },
      // The action id is the idempotency key: one confirmation makes one entry or payment, however often it is retried.
      GUEST_ADD: async ({ access, need, actor, actionId }) => {
        await guests.create(access.tenant, createGuestMealSchema.parse({ guestName: need("guestName"), serviceDate: need("serviceDate"), mealTypeId: need("mealTypeId"), quantity: Number(need("quantity")), note: "Registered over WhatsApp" }), `whatsapp-action:${actionId}`, actor);
        return "DONE";
      },
      GUEST_SERVED: async ({ access, need, actor }) => (await guests.collect(access.tenant, need("guestMealId"), actor), "DONE"),
      GUEST_PAYMENT: async ({ access, need, actor, actionId }) => {
        await guests.recordPayment(access.tenant, need("guestMealId"), recordGuestPaymentSchema.parse({ amountPaise: Number(need("amountPaise")), method: need("method"), receivedOn: need("receivedOn") }), `whatsapp-action:${actionId}`, actor);
        return "DONE";
      },
      GUEST_CANCEL: async ({ access, need, actor }) => (await guests.cancel(access.tenant, need("guestMealId"), need("reason"), actor), "DONE"),
      GUEST_PRICE: async ({ access, need, actor }) => (await guests.setPrice(access.tenant, need("mealTypeId"), Number(need("pricePaise")), actor), "DONE"),
    },
  };
}
