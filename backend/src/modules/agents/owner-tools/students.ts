import { enrollStudentRequestSchema, listStudentsQuerySchema, PERMISSIONS, studentNameSchema } from "@aaharvatika/shared";
import { z } from "zod";
import { AppError } from "../../../shared/errors/app-error.js";
import { createCatalogueService } from "../../billing/catalogue.service.js";
import { createLedgerService } from "../../billing/ledger.service.js";
import { createSubscriptionService } from "../../billing/subscription.service.js";
import { createDeliveryService } from "../../delivery/delivery.service.js";
import { createJoinService } from "../../join/join.service.js";
import { createMessService } from "../../mess/mess.service.js";
import { createStudentService } from "../../students/student.service.js";
import { rupees } from "../../whatsapp/info-text.js";
import type { OwnerAccess } from "../../whatsapp/owner-info.js";
import type { OwnerToolOptions } from "./context.js";
import { Ask, askStudent, clean, DAY_HINT, dateLabel, dayText, list, maskPhone, name, none, one, type Feature, type Kit } from "./kit.js";

const NO_PLAN = "No plan yet";
const noPlan = (said: string) => /^(?:no\b|none|without|later)/i.test(said.trim());
const newName = z.string().trim().min(1).max(100);

/** Students, joining requests, and which plan each one is on. */
export function createStudentTools(
  kit: Kit,
  options: OwnerToolOptions,
): Feature<"STUDENT_ADD" | "STUDENT_RENAME" | "STUDENT_DEACTIVATE" | "STUDENT_REACTIVATE" | "STUDENT_WRONG_NUMBER" | "JOIN_DECISION" | "PLAN_ASSIGN" | "PLAN_CHANGE" | "PLAN_END"> {
  const { prisma, read, write, today, onDay, people, student } = kit;
  const students = createStudentService(prisma, createMessService(prisma), options);
  const join = createJoinService(prisma, students, options.clock ? { clock: options.clock } : {});
  const catalogue = createCatalogueService(prisma, options);
  const subscriptions = createSubscriptionService(prisma, options);
  const ledger = createLedgerService(prisma, options);
  const delivery = createDeliveryService(prisma, options.clock ? { clock: options.clock } : {});

  const plans = async (access: OwnerAccess) => (await catalogue.listPlans(access.tenant, { archived: "exclude" })).plans;
  const plan = async (access: OwnerAccess, query: string) => one(await plans(access), (p) => p.name, query, "plan", { field: "plan" });
  const planChoices = async (access: OwnerAccess) => (await plans(access)).map((p) => p.name);
  const currentPlan = async (access: OwnerAccess, memberId: string) => {
    const mine = (await subscriptions.list(access.tenant, { memberId, status: "current" })).subscriptions;
    return mine.find((s) => s.status === "ACTIVE") ?? mine[0] ?? null;
  };
  const askPlan = { key: "plan", ask: async (access: OwnerAccess) => {
    const choices = await planChoices(access);
    if (choices.length === 0) throw new Ask("There are no meal plans yet. Create one on the dashboard first (Billing, then Plans).");
    return { text: "Which plan?", choices };
  } } as const;

  /** The same person rules as the dashboard: an inactive student is brought back, never added twice. */
  const inactive = async (access: OwnerAccess, query: string) => one(await people(access.messId, "STUDENT", false), (p) => p.name, query, "deactivated student", { field: "student" });

  const tools = [
    read(
      "student_list",
      PERMISSIONS.STUDENTS_VIEW,
      "Lists students. show: active, inactive, no_plan (active without a plan), no_whatsapp (WhatsApp not connected), newest.",
      z.strictObject({ show: z.enum(["active", "inactive", "no_plan", "no_whatsapp", "newest"]).default("active") }),
      async (access, { show }) => {
        const query = { active: {}, inactive: { status: "inactive" }, no_plan: { subscription: "none" }, no_whatsapp: { whatsapp: "unconfirmed" }, newest: { sort: "enrolled", order: "desc" } }[show];
        const found = await students.list(access.tenant, listStudentsQuerySchema.parse({ ...query, limit: 15 }));
        const title = { active: "active students", inactive: "deactivated students", no_plan: "active students without a plan", no_whatsapp: "active students not connected on WhatsApp", newest: "newest students" }[show];
        const more = found.total > found.items.length ? `\n…and ${found.total - found.items.length} more on the dashboard.` : "";
        return `${clean(access.messName)} · ${title}: ${found.total}\n${list(found.items.map((s) => `• ${clean(s.name)}${show === "newest" ? `, since ${dateLabel(s.enrolledAt.slice(0, 10))}` : ""}`), "None.", 15)}${more}`;
      },
    ),
    read("student_details", PERMISSIONS.STUDENTS_VIEW, "Everything about one student: mobile number, status, plan, dues, WhatsApp, delivery.", z.strictObject({ student: name }), async (access, i) => {
      const who = one(await people(access.messId, "STUDENT", "any"), (p) => p.name, i.student, "student", { describe: (p) => `${p.name}${p.active ? "" : " (deactivated)"}` });
      const [s, sub, account, address] = await Promise.all([students.get(access.tenant, who.id), currentPlan(access, who.id), ledger.getAccount(access.tenant, who.id), delivery.getAddress(access.tenant, who.id)]);
      const money = account.duePaise > 0 ? `owes ${rupees(account.duePaise)}` : account.creditPaise > 0 ? `credit of ${rupees(account.creditPaise)}` : "nothing due";
      return [
        `${clean(s.name)} (${s.status === "ACTIVE" ? "active" : "deactivated"})`,
        `Mobile: ${s.phone}`,
        `Joined: ${dateLabel(s.enrolledAt.slice(0, 10))}`,
        `Plan: ${sub ? `${clean(sub.plan.planName)} ${rupees(sub.plan.pricePaise)}, ${sub.status === "UPCOMING" ? "starts" : "since"} ${dateLabel(sub.startsOn)}${sub.endsOn ? `, until ${dateLabel(sub.endsOn)}` : ""}` : "none"}`,
        `Dues: ${money}`,
        `WhatsApp: ${s.whatsappConfirmed ? "connected" : "not connected"}`,
        `Delivery: ${address.preference === "HOME_DELIVERY" ? `home delivery, ${[address.line1, address.area].filter(Boolean).map((x) => clean(x!)).join(", ")}` : "collects at the mess"}`,
      ].join("\n");
    }),
    write({
      name: "add_student",
      description: "Add (enrol) a new student. plan is the meal plan's name if they said one. Never include a phone number: the system has it.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "STUDENT_ADD",
      input: z.strictObject({ student: newName.optional(), plan: name.optional() }),
      steps: [
        { key: "student", ask: "What is the student's name?" },
        { key: "mobile", ask: "What is their 10-digit mobile number?", kind: "phone" },
        { key: "plan", ask: async (access) => ({ text: "Which meal plan, starting today?", choices: [...(await planChoices(access)), NO_PLAN] }), when: async (access) => (await plans(access)).length > 0 },
      ],
      prepare: async (access, i) => {
        const { name: who, phone } = enrollStudentRequestSchema.parse({ name: i.student, phone: i.mobile });
        const known = await prisma.messMember.findFirst({ where: { messId: access.messId, user: { phone } }, select: { role: true, displayName: true, deactivatedAt: true, wrongNumberAt: true } });
        if (known?.role === "STUDENT" && !known.wrongNumberAt) {
          throw new Ask(known.deactivatedAt ? `This number belongs to ${clean(known.displayName ?? "a student")}, who is deactivated. To bring them back say "reactivate ${clean(known.displayName ?? "")}".` : `${clean(known.displayName ?? "A student")} is already enrolled with this number.`);
        }
        const chosen = i.plan && !noPlan(i.plan) ? await plan(access, i.plan) : null;
        const startsOn = await today(access.messId);
        return {
          params: { name: who, phone, ...(chosen ? { planVersionId: chosen.currentVersion.id, startsOn } : {}) },
          summary: `Add ${clean(who)} as a student (${maskPhone(phone)}), ${chosen ? `on ${clean(chosen.name)} (${rupees(chosen.currentVersion.pricePaise)} a month) from ${dateLabel(startsOn)}` : "without a plan for now"}.`,
          shown: `Mobile: ${phone}`,
        };
      },
    }),
    write({
      name: "rename_student",
      description: "Correct a student's name.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "STUDENT_RENAME",
      input: z.strictObject({ student: name.optional(), new_name: newName.optional() }),
      steps: [askStudent, { key: "new_name", ask: "What should the name be?" }],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const to = studentNameSchema.parse(i.new_name);
        return { params: { memberId: s.id, name: to }, summary: `Rename the student ${clean(s.name)} to ${clean(to)}.` };
      },
    }),
    write({
      name: "deactivate_student",
      description: "Deactivate (remove) a student who left. Their history is kept.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "STUDENT_DEACTIVATE",
      input: z.strictObject({ student: name.optional() }),
      steps: [askStudent],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const sub = await currentPlan(access, s.id);
        if (sub && (sub.endsOn === null || sub.endsOn >= (await today(access.messId)))) throw new Ask(`${clean(s.name)} is still on ${clean(sub.plan.planName)}. End the plan first: say "end ${clean(s.name)}'s plan today". They can be deactivated once it is over.`);
        const account = await ledger.getAccount(access.tenant, s.id);
        return { params: { memberId: s.id }, summary: `DEACTIVATE ${clean(s.name)}. They can no longer collect meals. Their records stay${account.duePaise > 0 ? `, and so do their dues of ${rupees(account.duePaise)}` : ""}.` };
      },
    }),
    write({
      name: "reactivate_student",
      description: "Bring back a deactivated student.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "STUDENT_REACTIVATE",
      input: z.strictObject({ student: name.optional() }),
      steps: [askStudent],
      prepare: async (access, i) => {
        const s = await inactive(access, i.student);
        return { params: { memberId: s.id }, summary: `Bring back ${clean(s.name)}. They have no plan until you give them one, and must connect WhatsApp again.` };
      },
    }),
    write({
      name: "mark_wrong_number",
      description: "Mark that a student was added with a wrong phone number. Permanent.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "STUDENT_WRONG_NUMBER",
      input: z.strictObject({ student: name.optional() }),
      steps: [askStudent],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        return { params: { memberId: s.id }, summary: `Mark ${clean(s.name)}'s number as WRONG. This cannot be undone: the record is frozen with its history, and the student must be added again with the right number.` };
      },
    }),
    read("join_requests", PERMISSIONS.STUDENTS_VIEW, "People who asked to join and are waiting for approval.", none, async (access) => {
      const { items, unverified } = await join.list(access.tenant);
      return `${clean(access.messName)} · joining requests: ${items.length}\n${list(items.map((r) => `• ${clean(r.name)}, ${r.phone}`), "Nobody is waiting.")}${unverified ? `\n${unverified} more have not verified their number yet.` : ""}`;
    }),
    write({
      name: "decide_join_request",
      description: "Approve or reject someone who asked to join.",
      permission: PERMISSIONS.STUDENTS_MANAGE,
      kind: "JOIN_DECISION",
      input: z.strictObject({ student: name.optional(), action: z.enum(["approve", "reject"]).optional() }),
      steps: [
        { key: "student", ask: async (access) => {
          const waiting = (await join.list(access.tenant)).items;
          if (!waiting.length) throw new Ask("Nobody is waiting to join.");
          return { text: "Whose request?", choices: waiting.slice(0, 10).map((r) => r.name) };
        } },
        { key: "action", ask: "Approve or reject it?", choices: [{ label: "Approve", value: "approve" }, { label: "Reject", value: "reject" }] },
      ],
      prepare: async (access, i) => {
        const r = one((await join.list(access.tenant)).items, (x) => x.name, i.student, "joining request", { field: "student" });
        return { params: { requestId: r.id, approve: i.action === "approve" ? "yes" : "no" }, summary: `${i.action === "approve" ? "APPROVE" : "REJECT"} the request of ${clean(r.name)} (${maskPhone(r.phone)}) to join.` };
      },
    }),
    read("joining_link", PERMISSIONS.STUDENTS_VIEW, "The link students use to ask to join the mess.", none, async (access) => {
      const link = await join.link(access.tenant);
      if (!link.token) return "The joining link is off. Turn it on from the dashboard (Student joining).";
      return options.appBaseUrl ? `Students can ask to join here:\n${new URL(`/join/${link.token}`, options.appBaseUrl).href}\nYou approve each request.` : "The joining link is on. Its QR code is on the dashboard (Student joining).";
    }),

    read("plan_list", PERMISSIONS.BILLING_VIEW, "The mess's meal plans with price and number of students.", none, async (access) =>
      `${clean(access.messName)} · meal plans\n${list((await plans(access)).map((p) => `• ${clean(p.name)}: ${rupees(p.currentVersion.pricePaise)} a month, ${p.currentVersion.meals.map((m) => clean(m.mealName)).join(" + ") || "no meals"}, ${p.currentSubscriptions} students`), "No plans yet. Create them on the dashboard.")}`,
    ),
    read("subscription_list", PERMISSIONS.BILLING_VIEW, "Which students are on which plan. plan limits it to one plan.", z.strictObject({ plan: name.optional() }), async (access, i) => {
      const only = i.plan ? await plan(access, i.plan) : null;
      const rows = (await subscriptions.list(access.tenant, { status: "current" })).subscriptions.filter((s) => !only || s.plan.planId === only.id);
      return `${clean(access.messName)} · on ${only ? clean(only.name) : "a plan"}: ${rows.length}\n${list(rows.map((s) => `• ${clean(s.studentName)}: ${clean(s.plan.planName)}${s.status === "UPCOMING" ? `, starts ${dateLabel(s.startsOn)}` : ""}${s.endsOn ? `, until ${dateLabel(s.endsOn)}` : ""}`), "Nobody.")}`;
    }),
    read("renewals", PERMISSIONS.BILLING_VIEW, "Plans ending soon or recently ended, and students without a plan.", none, async (access) => {
      const r = await subscriptions.renewals(access.tenant);
      return [
        `${clean(access.messName)} · ${r.summary.activeStudents} active students, ${r.summary.activeSubscriptions} on a plan, ${r.summary.withoutSubscription} without`,
        `Ending in ${r.windowDays} days:\n${list(r.endingSoon.map((x) => `• ${clean(x.studentName)}: ${clean(x.planName)}, ${dateLabel(x.endsOn)}`), "None.")}`,
        `Ended in the last ${r.windowDays} days:\n${list(r.endedRecently.map((x) => `• ${clean(x.studentName)}: ${clean(x.planName)}, ${dateLabel(x.endsOn)}`), "None.")}`,
      ].join("\n");
    }),
    write({
      name: "assign_plan",
      description: `Put a student who has no plan on a meal plan (also to renew). starts is the first day, today if not said. ${DAY_HINT.replace("day is", "starts is")}`,
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "PLAN_ASSIGN",
      input: z.strictObject({ student: name.optional(), plan: name.optional(), starts: dayText.optional() }),
      steps: [askStudent, askPlan],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const p = await plan(access, i.plan);
        const startsOn = await onDay(access, i.starts);
        const has = (await subscriptions.list(access.tenant, { memberId: s.id, status: "current" })).subscriptions.find((x) => x.endsOn === null || x.endsOn >= startsOn);
        if (has) throw new Ask(`${clean(s.name)} is already on ${clean(has.plan.planName)}${has.endsOn ? ` until ${dateLabel(has.endsOn)}` : ""}. To move them say "change ${clean(s.name)} to ${clean(p.name)} from tomorrow".`);
        return { params: { memberId: s.id, planVersionId: p.currentVersion.id, startsOn }, summary: `Put ${clean(s.name)} on ${clean(p.name)}, ${rupees(p.currentVersion.pricePaise)} a month, from ${dateLabel(startsOn)}. They will be billed for it.` };
      },
    }),
    write({
      name: "change_plan",
      description: "Move a student from their current plan to another. starts is the first day of the new plan, tomorrow if not said.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "PLAN_CHANGE",
      input: z.strictObject({ student: name.optional(), plan: name.optional(), starts: dayText.optional() }),
      steps: [askStudent, askPlan],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const now = await currentPlan(access, s.id);
        if (!now) throw new Ask(`${clean(s.name)} has no plan to change. Say "put ${clean(s.name)} on ${clean(i.plan)}" instead.`);
        const p = await plan(access, i.plan);
        const effectiveFrom = await onDay(access, i.starts ?? "tomorrow");
        return { params: { subscriptionId: now.id, planVersionId: p.currentVersion.id, effectiveFrom }, summary: `Move ${clean(s.name)} from ${clean(now.plan.planName)} (${rupees(now.plan.pricePaise)}) to ${clean(p.name)} (${rupees(p.currentVersion.pricePaise)}) from ${dateLabel(effectiveFrom)}. The bill changes accordingly.` };
      },
    }),
    write({
      name: "end_plan",
      description: "End a student's plan. last_day is the last day covered, today if not said.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "PLAN_END",
      input: z.strictObject({ student: name.optional(), last_day: dayText.optional() }),
      steps: [askStudent],
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student, "student");
        const now = await currentPlan(access, s.id);
        if (!now) throw new Ask(`${clean(s.name)} has no plan.`);
        const endsOn = await onDay(access, i.last_day);
        return { params: { subscriptionId: now.id, endsOn }, summary: `END ${clean(s.name)}'s plan ${clean(now.plan.planName)}. Last day: ${dateLabel(endsOn)}.` };
      },
    }),
  ];

  return {
    tools,
    execute: {
      STUDENT_ADD: async ({ access, params, need, actor }) => {
        const added = await students.enroll(access.tenant, enrollStudentRequestSchema.parse({ name: need("name"), phone: need("phone") }), actor);
        if (!params["planVersionId"]) return "DONE";
        try {
          await subscriptions.create(access.tenant, { memberId: added.id, planVersionId: params["planVersionId"], startsOn: need("startsOn") }, actor);
          return "DONE";
        } catch (err) {
          // The student exists now: saying that nothing changed would be wrong.
          if (err instanceof AppError) return "ADDED_WITHOUT_PLAN";
          throw err;
        }
      },
      STUDENT_RENAME: async ({ access, need, actor }) => (await students.rename(access.tenant, need("memberId"), need("name"), actor), "DONE"),
      STUDENT_DEACTIVATE: async ({ access, need, actor }) => (await students.deactivate(access.tenant, need("memberId"), actor), "DONE"),
      STUDENT_REACTIVATE: async ({ access, need, actor }) => (await students.reactivate(access.tenant, need("memberId"), actor), "DONE"),
      STUDENT_WRONG_NUMBER: async ({ access, need, actor }) => (await students.markWrongNumber(access.tenant, need("memberId"), actor), "DONE"),
      JOIN_DECISION: async ({ access, need, actor }) => {
        if (need("approve") === "yes") await join.approve(access.tenant, need("requestId"), actor);
        else await join.reject(access.tenant, need("requestId"), actor);
        return "DONE";
      },
      PLAN_ASSIGN: async ({ access, need, actor }) => (await subscriptions.create(access.tenant, { memberId: need("memberId"), planVersionId: need("planVersionId"), startsOn: need("startsOn") }, actor), "DONE"),
      PLAN_CHANGE: async ({ access, need, actor }) => (await subscriptions.changePlan(access.tenant, need("subscriptionId"), { planVersionId: need("planVersionId"), effectiveFrom: need("effectiveFrom") }, actor), "DONE"),
      PLAN_END: async ({ access, need, actor }) => (await subscriptions.end(access.tenant, need("subscriptionId"), need("endsOn"), actor), "DONE"),
    },
  };
}
