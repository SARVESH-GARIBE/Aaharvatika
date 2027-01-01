import { createClosureRequestSchema, createWeeklyOffRequestSchema, liftClosureRequestSchema, PERMISSIONS, recordMealAdjustmentRequestSchema, studentPagePath } from "@aaharvatika/shared";
import { z } from "zod";
import { createAdjustmentService } from "../../billing/adjustment.service.js";
import { createClosureService } from "../../closures/closure.service.js";
import { addDays } from "../../menus/domain/calendar.js";
import { createMenuDayService } from "../../menus/menu-day.service.js";
import { createMenuShareService } from "../../menus/menu-share.service.js";
import { createPublicationService } from "../../menus/publication.service.js";
import { createPublishedMenuService, getPublishedMenus } from "../../menus/published-menu.service.js";
import { createClosureLookup } from "../../closures/closure-lookup.js";
import { createFeedbackService } from "../../student-page/feedback.service.js";
import type { OwnerAccess } from "../../whatsapp/owner-info.js";
import type { OwnerToolOptions } from "./context.js";
import { Ask, askMeal, askReason, askStudent, clean, DAY_HINT, dateLabel, dayText, list, name, none, WEEKDAYS, weekdayName, type Feature, type Kit } from "./kit.js";

const reason = z.string().trim().min(3).max(200).optional();
const askDay = { key: "day", ask: "Which day? For example tomorrow, Monday or 15 Jan." } as const;
const askWeekday = { key: "weekday", ask: "Which day of the week?", choices: WEEKDAYS.map((d, n) => ({ label: weekdayName(n + 1), value: d })) } as const;
const MAX_DAYS = 31;

/** Menus over several days, closures, meal names, and skipping a student's meal. */
export function createMenuTools(
  kit: Kit,
  options: OwnerToolOptions,
): Feature<"DAY_CLOSE" | "CLOSURE_LIFT" | "WEEKLY_OFF" | "WEEKLY_OFF_END" | "MEAL_TYPE_ADD" | "MEAL_TYPE_RENAME" | "MEAL_TYPE_ARCHIVE" | "MENU_PUBLISH" | "MENU_WITHDRAW" | "MEAL_SKIP"> {
  const { prisma, read, write, today, onDay, student, mealType, mealNames, mealTypes } = kit;
  const closures = createClosureService(prisma, options);
  const lookup = createClosureLookup(prisma);
  const menuDays = createMenuDayService(prisma, options);
  const publications = createPublicationService(prisma, options);
  const share = createMenuShareService(prisma, createPublishedMenuService(prisma, options), options);
  const adjustments = createAdjustmentService(prisma, options);
  const feedback = createFeedbackService(prisma, options);

  async function span(access: OwnerAccess, from: string | undefined, to: string | undefined) {
    const first = await onDay(access, from ?? "today", "future", "from");
    const last = to === undefined ? first : await onDay(access, to, "future", "to");
    if (last < first) throw new Ask("The last day is before the first day. Send the days again.");
    if (last > addDays(first, MAX_DAYS - 1)) throw new Ask(`Choose at most ${MAX_DAYS} days at a time.`);
    return { from: first, to: last, label: first === last ? dateLabel(first) : `${dateLabel(first)} to ${dateLabel(last)}` };
  }
  const weeklyOff = async (access: OwnerAccess, weekday: string, mealTypeId: string | null) => {
    const { weeklyOffs, businessDate } = await closures.list(access.tenant, {});
    const n = WEEKDAYS.findIndex((d) => d === weekday) + 1;
    return { n, businessDate, found: weeklyOffs.filter((o) => o.weekday === n && !o.effectiveUntil && (mealTypeId === null || o.mealTypeId === mealTypeId)) };
  };
  const range = { from: dayText.optional(), to: dayText.optional() };
  const RANGE_HINT = "from and to are the first and last day as said: today, monday, 15 jan. Leave to out for one day.";

  const tools = [
    read("menu_for_days", PERMISSIONS.MENUS_MANAGE, `The published menu of any day or several days. ${RANGE_HINT}`, z.strictObject(range), async (access, i) => {
      const s = await span(access, i.from, i.to);
      const view = await getPublishedMenus(prisma, access.messId, { from: s.from, to: s.to }, { closures: lookup, clock: options });
      const days = view.days.map((d) => `${dateLabel(d.date)}${d.closure?.wholeDay ? `: CLOSED${d.closure.reason ? ` (${clean(d.closure.reason)})` : ""}` : d.meals.length ? `\n${d.meals.map((m) => `  ${clean(m.name)}: ${m.items.map((x) => clean(x.name)).join(", ") || "no dishes"}`).join("\n")}` : ": nothing published"}`);
      return `${clean(access.messName)} · menu\n${list(days, "Nothing published.", 7)}`;
    }),
    write({
      name: "publish_menus",
      description: `Publish the saved weekly menu (template) for several days so students see it. ${RANGE_HINT}`,
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MENU_PUBLISH",
      input: z.strictObject(range),
      steps: [{ key: "from", ask: "From which day?" }],
      prepare: async (access, i) => {
        const s = await span(access, i.from, i.to);
        const { template } = await menuDays.calendar(access.tenant, { from: s.from, to: s.from });
        const input = { from: s.from, to: s.to, templateId: template?.id ?? null, closedDays: "skip" as const };
        const p = await publications.preview(access.tenant, input);
        const n = p.totals.new + p.totals.changed;
        if (n === 0) throw new Ask(`There is nothing to publish for ${s.label}: ${p.totals.unchanged} meals are already published, ${p.totals.empty} have no menu, ${p.totals.closed} are closed, ${p.totals.locked + p.totals.noWindow} can no longer change or have no timing.`);
        return {
          params: { ...input, templateId: input.templateId ?? "", digest: p.digest },
          summary: `PUBLISH the menu for ${s.label}${template ? ` from "${clean(template.name)}"` : ""}: ${p.totals.new} new meals, ${p.totals.changed} changed. Students will see them.${p.totals.empty ? ` ${p.totals.empty} meals have no menu and are left out.` : ""}`,
        };
      },
    }),
    write({
      name: "withdraw_menus",
      description: `Take back published menus so students no longer see them. ${RANGE_HINT}`,
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MENU_WITHDRAW",
      input: z.strictObject(range),
      steps: [{ key: "from", ask: "From which day?" }],
      prepare: async (access, i) => {
        const s = await span(access, i.from, i.to);
        const view = await getPublishedMenus(prisma, access.messId, { from: s.from, to: s.to }, { closures: lookup, clock: options });
        const n = view.days.reduce((sum, d) => sum + d.meals.length, 0);
        if (n === 0) throw new Ask(`No menu is published for ${s.label}.`);
        return { params: { from: s.from, to: s.to }, summary: `WITHDRAW the published menu for ${s.label} (${n} meals). Meals that have already locked stay. This does not close the mess: students can no longer see these menus or collect these meals.` };
      },
    }),
    read("menu_link", PERMISSIONS.MENUS_MANAGE, "The public link where students see the menu.", none, async (access) => {
      const link = await share.get(access.tenant);
      if (!link.token) return "The public menu link is off. Turn it on from the dashboard (Menus, then Student link).";
      return options.appBaseUrl ? `Students can see the menu here:\n${new URL(`/menu/${link.token}`, options.appBaseUrl).href}` : "The public menu link is on. Copy it from the dashboard (Menus, then Student link).";
    }),
    read("meal_feedback", PERMISSIONS.MENUS_MANAGE, "What students said about the food: ratings out of 5 and comments for the last 7 days, or 30 or 90.", z.strictObject({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional() }), async (access, i) => {
      const f = await feedback.list(access.tenant, i.days ?? 7);
      if (f.count === 0) return `${clean(access.messName)}: no student has rated a meal since ${dateLabel(f.from)}.`;
      const meals = f.meals.map((m) => `${clean(m.mealName)} ${m.average} (${m.count})`).join(", ");
      return `${clean(access.messName)} · feedback since ${dateLabel(f.from)}\n${f.average} of 5 from ${f.count} rating${f.count === 1 ? "" : "s"}: ${meals}\n${list(f.items.map((r) => `• ${r.rating}/5 ${clean(r.studentName)}, ${clean(r.mealName)} ${dateLabel(r.date)}${r.comment ? `: ${clean(r.comment)}` : ""}`), "")}`;
    }),
    read("student_page_link", PERMISSIONS.MENUS_MANAGE, "The QR code for the wall: the page where students see today's meal, customise it and give feedback.", none, (access) =>
      Promise.resolve(
        options.appBaseUrl
          ? `Students open their page here:\n${new URL(studentPagePath(access.messId), options.appBaseUrl).href}\nPrint its QR code for the wall from the dashboard:\n${new URL(`/m/${access.messId}/student-page`, options.appBaseUrl).href}`
          : "The QR code for the wall is on the dashboard (Students, then Student page).",
      ),
    ),
    write({
      name: "close_day",
      description: `Close the whole mess for a day (holiday). For one meal use close_meal. ${DAY_HINT} reason is why.`,
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "DAY_CLOSE",
      input: z.strictObject({ day: dayText.optional(), reason }),
      steps: [askDay, askReason("Why is the mess closed?")],
      prepare: async (access, i) => {
        const date = await onDay(access, i.day);
        const isToday = date === (await today(access.messId));
        const day = (await closures.list(access.tenant, { from: date, to: date })).closures.filter((c) => !c.lifted);
        if (day.length) throw new Ask(`${dateLabel(date)} already has a closure: ${day.map((c) => clean(c.mealName ?? "whole day")).join(", ")}.`);
        const meals = await menuDays.day(access.tenant, date);
        // Once a meal's menu has locked the day can only be recorded as an emergency (the closure service's own rule).
        const kind = isToday && meals.meals.some((m) => m.service && m.service.locksAt <= meals.now) ? "EMERGENCY" : "HOLIDAY";
        createClosureRequestSchema.parse({ date, kind, wholeDay: true, mealTypeIds: [], reason: i.reason });
        return { params: { date, kind, reason: i.reason }, summary: `CLOSE the whole mess on ${dateLabel(date)} (${kind === "HOLIDAY" ? "planned, students are credited per your billing policy" : "emergency, no closure credit"}). Reason: ${clean(i.reason)}. No meal can be collected that day. Students are not messaged: announce it separately.` };
      },
    }),
    write({
      name: "reopen_closed_day",
      description: `Reopen a closed day or meal. ${DAY_HINT} meal only if a single meal was closed.`,
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "CLOSURE_LIFT",
      input: z.strictObject({ day: dayText.optional(), meal: name.optional(), reason }),
      steps: [askDay, askReason("Why is it reopened?")],
      prepare: async (access, i) => {
        const date = await onDay(access, i.day);
        const type = i.meal ? await mealType(access, i.meal) : null;
        const open = (await closures.list(access.tenant, { from: date, to: date })).closures.filter((c) => !c.lifted && (!type || c.mealTypeId === type.id));
        if (open.length === 0) throw new Ask(`${type ? clean(type.name) : "Nothing"} is ${type ? "not " : ""}closed on ${dateLabel(date)}.${type ? "" : " A weekly off is ended separately."}`);
        if (open.length > 1) throw new Ask(`Several meals are closed on ${dateLabel(date)}: ${open.map((c) => clean(c.mealName ?? "whole day")).join(", ")}. Say which one to reopen.`);
        const c = open[0]!;
        liftClosureRequestSchema.parse({ reason: i.reason });
        return { params: { closureId: c.id, reason: i.reason }, summary: `REOPEN ${c.mealName ? clean(c.mealName) : "the mess"} on ${dateLabel(date)} (it was closed for: ${clean(c.reason)}). Students can collect again.` };
      },
    }),
    write({
      name: "add_weekly_off",
      description: "Close every week on one weekday, the whole day or one meal. starts is the first day, the next such weekday if not said.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "WEEKLY_OFF",
      input: z.strictObject({ weekday: z.enum(WEEKDAYS).optional(), meal: name.optional(), starts: dayText.optional(), reason }),
      steps: [askWeekday, askReason("What is the reason? For example: weekly holiday.")],
      prepare: async (access, i) => {
        const type = i.meal ? await mealType(access, i.meal) : null;
        const { n } = await weeklyOff(access, i.weekday, null);
        const effectiveFrom = await onDay(access, i.starts ?? "tomorrow", "future", "starts");
        const body = { weekday: n, wholeDay: type === null, mealTypeIds: type ? [type.id] : [], effectiveFrom, reason: i.reason };
        createWeeklyOffRequestSchema.parse(body);
        return { params: { weekday: String(n), mealTypeId: type?.id ?? "", effectiveFrom, reason: i.reason }, summary: `CLOSE ${type ? clean(type.name) : "the whole mess"} every ${weekdayName(n)} from ${dateLabel(effectiveFrom)}. Reason: ${clean(i.reason)}. Billed like a holiday.` };
      },
    }),
    write({
      name: "end_weekly_off",
      description: "Stop a weekly off. last_day is the last day it still applies, today if not said.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "WEEKLY_OFF_END",
      input: z.strictObject({ weekday: z.enum(WEEKDAYS).optional(), meal: name.optional(), last_day: dayText.optional() }),
      steps: [askWeekday],
      prepare: async (access, i) => {
        const type = i.meal ? await mealType(access, i.meal) : null;
        const { n, found } = await weeklyOff(access, i.weekday, type?.id ?? null);
        if (!found.length) throw new Ask(`There is no weekly off on ${weekdayName(n)}${type ? ` for ${clean(type.name)}` : ""}.`);
        if (found.length > 1) throw new Ask(`${weekdayName(n)} has several weekly offs: ${found.map((o) => clean(o.mealName ?? "whole day")).join(", ")}. Say which meal.`);
        const effectiveUntil = await onDay(access, i.last_day);
        return { params: { weeklyOffId: found[0]!.id, effectiveUntil }, summary: `STOP the weekly off on ${weekdayName(n)}${found[0]!.mealName ? ` (${clean(found[0]!.mealName)})` : ""} after ${dateLabel(effectiveUntil)}. Meals are served on that day again.` };
      },
    }),
    write({
      name: "add_meal_type",
      description: "Add a new meal to the mess, for example Evening snacks.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MEAL_TYPE_ADD",
      input: z.strictObject({ meal_name: name.optional() }),
      steps: [{ key: "meal_name", ask: "What is the new meal called?" }],
      prepare: async (_access, i) => ({ params: { name: i.meal_name }, summary: `Add the meal "${clean(i.meal_name)}". It needs a timing and a menu before it can be served, and plans do not include it until you add it there.` }),
    }),
    write({
      name: "rename_meal_type",
      description: "Rename a meal of the mess.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MEAL_TYPE_RENAME",
      input: z.strictObject({ meal: name.optional(), new_name: name.optional() }),
      steps: [askMeal(mealNames), { key: "new_name", ask: "What should it be called?" }],
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal, "meal");
        return { params: { mealTypeId: type.id, name: i.new_name }, summary: `Rename the meal ${clean(type.name)} to ${clean(i.new_name)}.` };
      },
    }),
    write({
      name: "archive_meal_type",
      description: "Stop serving a meal for good. To skip one day use close_meal.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MEAL_TYPE_ARCHIVE",
      input: z.strictObject({ meal: name.optional() }),
      steps: [askMeal(mealNames)],
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal, "meal");
        return { params: { mealTypeId: type.id }, summary: `STOP serving ${clean(type.name)} for good. It disappears from new menus; its history stays. It can be restored on the dashboard.` };
      },
    }),
    write({
      name: "skip_student_meal",
      description: `Record that a student will not eat one meal. ${DAY_HINT}`,
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "MEAL_SKIP",
      input: z.strictObject({ student: name.optional(), meal: name.optional(), day: dayText.optional() }),
      steps: [askStudent, askMeal(mealNames)],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const type = await mealType(access, i.meal, "meal");
        const date = await onDay(access, i.day);
        return { params: { memberId: s.id, mealTypeId: type.id, date }, summary: `Skip ${clean(type.name)} on ${dateLabel(date)} for ${clean(s.name)}. Credited per your billing policy if it is before the cut-off.` };
      },
    }),
  ];

  return {
    tools,
    execute: {
      MENU_PUBLISH: async ({ access, need, actor }) => {
        const r = await publications.publish(access.tenant, { from: need("from"), to: need("to"), templateId: need("templateId") || null, closedDays: "skip", digest: need("digest"), changeNote: "Published over WhatsApp" }, actor);
        return `DONE:${r.created.length}`;
      },
      MENU_WITHDRAW: async ({ access, need, actor }) => `DONE:${(await publications.withdraw(access.tenant, { from: need("from"), to: need("to"), changeNote: "Withdrawn over WhatsApp" }, actor)).withdrawn.length}`,
      DAY_CLOSE: async ({ access, need, actor }) => (await closures.create(access.tenant, createClosureRequestSchema.parse({ date: need("date"), kind: need("kind"), wholeDay: true, mealTypeIds: [], reason: need("reason") }), actor), "DONE"),
      CLOSURE_LIFT: async ({ access, need, actor }) => (await closures.lift(access.tenant, need("closureId"), need("reason"), actor), "DONE"),
      WEEKLY_OFF: async ({ access, need, actor }) => {
        const mealTypeId = need("mealTypeId");
        await closures.createWeeklyOff(access.tenant, createWeeklyOffRequestSchema.parse({ weekday: Number(need("weekday")), wholeDay: !mealTypeId, mealTypeIds: mealTypeId ? [mealTypeId] : [], effectiveFrom: need("effectiveFrom"), reason: need("reason") }), actor);
        return "DONE";
      },
      WEEKLY_OFF_END: async ({ access, need, actor }) => (await closures.endWeeklyOff(access.tenant, need("weeklyOffId"), need("effectiveUntil"), actor), "DONE"),
      MEAL_TYPE_ADD: async ({ access, need, actor }) => (await mealTypes.create(access.tenant, { name: need("name") }, actor), "DONE"),
      MEAL_TYPE_RENAME: async ({ access, need, actor }) => (await mealTypes.rename(access.tenant, need("mealTypeId"), { name: need("name") }, actor), "DONE"),
      MEAL_TYPE_ARCHIVE: async ({ access, need, actor }) => (await mealTypes.archive(access.tenant, need("mealTypeId"), actor), "DONE"),
      MEAL_SKIP: async ({ access, need, actor }) => (await adjustments.record(access.tenant, recordMealAdjustmentRequestSchema.parse({ memberId: need("memberId"), kind: "SKIP", date: need("date"), mealTypeId: need("mealTypeId"), requestedVia: "MESSWALA_INITIATED" }), actor), "DONE"),
    },
  };
}
