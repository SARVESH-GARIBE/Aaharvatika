import { ACTIVITY_CATEGORIES, ANALYTICS_LIMITS, ANNOUNCEMENT_KINDS, MAX_ANNOUNCEMENT_LENGTH, notificationQuerySchema, PERMISSIONS, previewAnnouncementSchema, sendAnnouncementSchema } from "@aaharvatika/shared";
import type { Logger } from "pino";
import { z } from "zod";
import { createActivityService } from "../../audit/activity.service.js";
import { createAnalyticsService } from "../../analytics/analytics.service.js";
import { createAnnouncementService } from "../../announcements/announcement.service.js";
import { createLedgerService } from "../../billing/ledger.service.js";
import { addDays } from "../../menus/domain/calendar.js";
import { createNotificationService } from "../../notifications/notification.service.js";
import { createUpiService } from "../../upi/upi.service.js";
import { createConnectionService } from "../../whatsapp/connection.service.js";
import { createInboxService } from "../../whatsapp/inbox.service.js";
import { rupees } from "../../whatsapp/info-text.js";
import { createWhatsAppService } from "../../whatsapp/whatsapp.service.js";
import type { OwnerToolOptions } from "./context.js";
import { clearDraft } from "./drafts.js";
import { Ask, clean, DAY_HINT, dateLabel, dayText, list, name, none, words, type Feature, type Kit } from "./kit.js";

/**
 * Screens a chat cannot replace safely (long forms, files, maps, private links, reversals). The assistant sends the
 * link; the person signs in there as always. The link itself gives no access.
 */
export const DASHBOARD_PAGES = {
  today: ["today", "Today"],
  students: ["students", "Students"],
  import_students: ["students/import", "Import students from a file"],
  joining: ["join", "Student joining link and QR"],
  student_page: ["student-page", "Wall QR code for students, and meal feedback"],
  plans: ["billing/plans", "Meal plans and prices"],
  billing_items: ["billing/items", "Billing items"],
  billing_policy: ["billing/policy", "Billing policy"],
  billing_months: ["billing/cycles", "Open or close a billing month"],
  student_accounts: ["billing/accounts", "Student accounts: statements, refunds, reversals and adjustments"],
  adjustments: ["billing/adjustments", "Meal adjustments"],
  platform_billing: ["billing/platform", "AaharVatika invoice and payment"],
  menus: ["menus", "Menus"],
  menu_templates: ["menus/templates", "Weekly menu templates"],
  meal_requests: ["meal-requests", "Meal requests and alternatives"],
  closures: ["closures", "Closures and weekly offs"],
  collections: ["collections", "Meal collections"],
  expenses: ["expenses", "Expenses and bills"],
  inventory: ["inventory", "Inventory and batches"],
  shortages: ["shortages", "Shortages"],
  deliveries: ["delivery", "Deliveries, maps and addresses"],
  staff: ["staff", "Staff and invitations"],
  announcements: ["announcements", "Announcements"],
  whatsapp: ["whatsapp", "WhatsApp connection"],
  whatsapp_inbox: ["whatsapp/inbox", "WhatsApp messages"],
  reports: ["reports", "Reports and downloads"],
  analytics: ["analytics", "Analytics"],
  activity: ["activity", "Activity log"],
  profile: ["profile", "Profile, mess name and UPI"],
} as const satisfies Record<string, readonly [string, string]>;
type Page = keyof typeof DASHBOARD_PAGES;
const PAGES = Object.keys(DASHBOARD_PAGES) as [Page, ...Page[]];

/** Messages to students, what happened in the mess, settings that can be shown, and the way to the dashboard. */
export function createOverviewTools(kit: Kit, options: OwnerToolOptions): Feature<"ANNOUNCEMENT"> {
  const { prisma, read, write, now, onDay, mealType } = kit;
  const announcements = createAnnouncementService(prisma, { ...options, templateConfigured: options.templates?.announcement ?? false });
  const notifications = createNotificationService(prisma);
  const ledger = createLedgerService(prisma, options);
  const analytics = createAnalyticsService(prisma, ledger, options);
  const activity = createActivityService(prisma);
  const messages = createWhatsAppService(prisma, options);
  const inbox = createInboxService(prisma, options.clock ? { clock: options.clock } : {});
  const connections = createConnectionService(prisma, null);
  const upi = createUpiService(prisma, ledger, { cipher: options.upiCipher ?? null, logger: options.logger ?? ({ error: () => undefined, warn: () => undefined } as unknown as Logger) });

  const at = async (messId: string) => {
    const { timeZone } = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } });
    return (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  };

  const tools = [
    write({
      name: "send_announcement",
      description: `Send a WhatsApp message to students. message is exactly what they should read. For one meal also give meal (${DAY_HINT}): then only students expected for that meal who have not collected it get it. Without meal it goes to all active students. It never cancels a meal.`,
      permission: PERMISSIONS.SHORTAGES_AUTHORIZE,
      kind: "ANNOUNCEMENT",
      input: z.strictObject({ message: z.string().trim().min(5).max(MAX_ANNOUNCEMENT_LENGTH).optional(), meal: name.optional(), day: dayText.optional(), about: z.enum(ANNOUNCEMENT_KINDS).optional() }),
      steps: [{ key: "message", ask: "What should the message say? Write it exactly as students should read it.", kind: "verbatim" }],
      prepare: async (access, i) => {
        const type = i.meal ? await mealType(access, i.meal) : null;
        const about = i.about ?? "MEAL_UPDATE";
        const spec = previewAnnouncementSchema.parse({
          kind: type ? (about === "GENERAL" ? "MEAL_UPDATE" : about) : "GENERAL",
          date: type ? await onDay(access, i.day) : null,
          mealTypeId: type?.id ?? null,
          message: i.message,
        });
        const p = await announcements.preview(access.tenant, spec);
        if (!p.deliveryEnabled) throw new Ask("WhatsApp is not connected for sending, so no announcement can go out. Open WhatsApp on the dashboard.");
        if (p.counts.SEND === 0) throw new Ask(`Nobody would receive this: ${p.counts.NO_WHATSAPP} have not connected WhatsApp, ${p.counts.OPTED_OUT} opted out${type ? `, ${p.counts.COLLECTED} already collected, ${p.counts.SKIPPED} skipped` : ""}.`);
        const left = p.counts.NO_WHATSAPP + p.counts.OPTED_OUT;
        return {
          params: { kind: spec.kind, date: spec.date ?? "", mealTypeId: spec.mealTypeId ?? "", message: spec.message, digest: p.digest },
          summary: [
            `Send this to ${p.counts.SEND} student${p.counts.SEND === 1 ? "" : "s"}:`,
            `"${p.messageText}"`,
            ...(left ? [`${left} cannot be reached on WhatsApp.`] : []),
            ...(type && !p.plansConfigured ? ["No meal plans are in force, so this goes to every active student."] : []),
            ...p.warnings,
          ].join("\n"),
        };
      },
    }),
    read("announcement_history", PERMISSIONS.SHORTAGES_AUTHORIZE, "The latest announcements and how many were delivered or failed.", none, async (access) => {
      const { items } = await announcements.list(access.tenant);
      const when = await at(access.messId);
      return `${clean(access.messName)} · announcements\n${list(items.slice(0, 8).map((a) => {
        const d = a.deliveries;
        const failed = (d.FAILED ?? 0) + (d.UNCERTAIN ?? 0) + (d.TEMPLATE_REQUIRED ?? 0);
        return `• ${when(a.createdAt)}${a.mealName ? `, ${clean(a.mealName)}` : ""}: "${clean(a.message)}" to ${a.targetCount}, delivered ${(d.DELIVERED ?? 0) + (d.READ ?? 0)}${failed ? `, not delivered ${failed}` : ""}`;
      }), "None sent yet.")}`;
    }),
    read("notifications", PERMISSIONS.MESS_VIEW, "The messwala's own notifications from the app.", none, async (access, _i, caller) => {
      const r = await notifications.list(access.tenant, caller.userId, notificationQuerySchema.parse({ limit: 10 }));
      const when = await at(access.messId);
      return `${clean(access.messName)} · ${r.unread} unread\n${list(r.items.map((n) => `${n.read ? "•" : "🔵"} ${when(n.createdAt)}: ${clean(n.title)}${n.body ? `. ${n.body.replace(/\s+/g, " ").slice(0, 140)}` : ""}`), "No notifications.")}`;
    }),
    // Marking as read is the messwala's own view and changes nothing in the mess, so it is done at once.
    read("mark_notifications_read", PERMISSIONS.MESS_VIEW, "Mark all of the messwala's notifications as read.", none, async (access, _i, caller) => {
      const { unread } = await notifications.markRead(access.tenant, caller.userId, { all: true });
      return unread === 0 ? "All your notifications are marked as read." : `${unread} notifications arrived meanwhile and are still unread.`;
    }),
    read("whatsapp_status", PERMISSIONS.STUDENTS_MANAGE, "Whether the mess's WhatsApp is connected, and messages that did not reach students.", none, async (access) => {
      const [{ connection }, sent] = await Promise.all([connections.view(access.tenant), messages.messages(access.tenant, { limit: 1 })]);
      const s = sent.summary;
      return [
        `${clean(access.messName)} · WhatsApp`,
        connection ? `${connection.displayPhoneNumber}: ${words(connection.status)}${connection.problem ? `. ${clean(connection.problem)}` : ""}` : "No number of its own is connected.",
        `Sending to students: ${sent.deliveryEnabled ? "on" : "off"}`,
        `Last 7 days: ${s.SENT + s.DELIVERED + s.READ} sent, ${s.DELIVERED + s.READ} of them delivered, ${s.QUEUED + s.SENDING} waiting, ${s.FAILED + s.UNCERTAIN} failed or unsure, ${s.TEMPLATE_REQUIRED} need an approved template.`,
        "To connect, replace or disconnect a number, use WhatsApp on the dashboard.",
      ].join("\n");
    }),
    read("recent_chats", PERMISSIONS.STUDENTS_VIEW, "Who wrote to the mess's WhatsApp lately, with their last message.", none, async (access) => {
      const { items } = await inbox.chats(access.tenant);
      const when = await at(access.messId);
      return `${clean(access.messName)} · messages received\n${list(items.slice(0, 10).map((c) => `• ${clean(c.name ?? c.phone)}, ${when(c.lastAt)}: ${clean(c.lastBody || words(c.lastType))}`), "No messages yet.")}\nAnswer them in the WhatsApp Business app or read them on the dashboard.`;
    }),

    read("period_report", PERMISSIONS.BILLING_VIEW, "Billed, received, meals and new students between two days, compared with the period before. from and to are as said: 1 jan, yesterday. Without them: the last 30 days.", z.strictObject({ from: dayText.optional(), to: dayText.optional() }), async (access, i) => {
      const to = await onDay(access, i.to, "past", "to");
      const from = i.from ? await onDay(access, i.from, "past", "from") : addDays(to, 1 - ANALYTICS_LIMITS.defaultDays);
      if (from > to) throw new Ask("The first day is after the last day. Send the days again.");
      const a = await analytics.read(access.tenant, { from, to });
      const change = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : ""}${pct}% on the period before)`);
      return [
        `${clean(access.messName)} · ${dateLabel(a.range.from)} to ${dateLabel(a.range.to)}`,
        `Billed: ${rupees(a.totals.billedPaise)}${change(a.growth.billed)}`,
        `Received: ${rupees(a.totals.receivedPaise)}${change(a.growth.received)}${a.totals.refundedPaise ? `, refunded ${rupees(a.totals.refundedPaise)}` : ""}`,
        `Meals served: ${a.totals.mealsServed}${change(a.growth.mealsServed)}`,
        ...a.mealTypes.filter((m) => m.served > 0).slice(0, 8).map((m) => `• ${clean(m.name)}: ${m.served}`),
        `New students: ${a.totals.newStudents}. Active now: ${a.students.active}, on a plan: ${a.students.onPlanNow}`,
        `Dues now: ${rupees(a.accounts.duePaise)} from ${a.accounts.owing}`,
        "Guest meals are reported separately. Charts and CSV files are on the dashboard (Analytics).",
      ].join("\n");
    }),
    read("activity_log", PERMISSIONS.AUDIT_VIEW, "Who did what in the mess lately. about limits it to one subject.", z.strictObject({ about: z.enum(ACTIVITY_CATEGORIES).optional() }), async (access, i) => {
      const { items } = await activity.list(access.tenant, { limit: 12, ...(i.about ? { category: i.about } : {}) });
      const when = await at(access.messId);
      return `${clean(access.messName)} · activity\n${list(items.map((e) => `• ${when(e.at)} ${clean(e.actorName ?? "System")}: ${words(e.action.replaceAll(".", " "))}${e.studentName ? ` (${clean(e.studentName)})` : ""}`), "Nothing yet.")}`;
    }),
    read("upi_accounts", PERMISSIONS.BILLING_VIEW, "The UPI IDs students pay to, partly hidden.", none, async (access) => {
      const { accounts } = await upi.settings(access.tenant);
      return `${clean(access.messName)} · UPI\n${list(accounts.map((a) => `• ${a.upiId ?? "cannot be read"}${a.primary ? " (main)" : ""}`), "No UPI ID is saved.")}\nFor safety they are changed only on the dashboard (Profile).`;
    }),

    read("dashboard_link", PERMISSIONS.MESS_VIEW, "A link to a dashboard page for things not possible in this chat: refunds, reversing a payment, opening or closing a billing month, plan prices, importing students, inviting staff, menu templates, delivery addresses, UPI, connecting WhatsApp, downloads.", z.strictObject({ page: z.enum(PAGES) }), async (access, { page }) => {
      const [path, title] = DASHBOARD_PAGES[page];
      return options.appBaseUrl ? `${title}: open it on the dashboard and sign in.\n${new URL(`/m/${access.messId}/${path}`, options.appBaseUrl).href}` : `${title}: open the AaharVatika dashboard or app and go to this page.`;
    }),
    // Stopping changes nothing in the mess, so it needs no confirmation of its own.
    read("cancel_request", PERMISSIONS.MESS_VIEW, "Stop the change being prepared, when they say cancel, stop or leave it.", none, async (access, _i, caller) => {
      const draft = await prisma.whatsAppOwnerDraft.findUnique({ where: { linkId_messId: { linkId: caller.linkId, messId: access.messId } }, select: { tool: true } });
      await clearDraft(prisma, caller.linkId, access.messId);
      const waiting = await prisma.whatsAppOwnerAction.updateMany({ where: { linkId: caller.linkId, messId: access.messId, consumedAt: null, cancelledAt: null }, data: { cancelledAt: await now(), result: "CANCELLED", code: null } });
      return draft || waiting.count ? "Cancelled. Nothing was changed." : "Nothing is waiting, so there is nothing to cancel.";
    }),
  ];

  return {
    tools,
    execute: {
      ANNOUNCEMENT: async ({ access, need, actor, actionId }) => {
        // The action id is the request id: a retry returns the first announcement instead of sending again.
        const { announcement } = await announcements.send(
          access.tenant,
          sendAnnouncementSchema.parse({ kind: need("kind"), date: need("date") || null, mealTypeId: need("mealTypeId") || null, message: need("message"), confirmAllStudents: true, digest: need("digest"), requestId: actionId }),
          actor,
        );
        return `DONE:${announcement.targetCount}`;
      },
    },
  };
}
