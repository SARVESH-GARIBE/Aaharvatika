import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Turns events the app already records into in-app notifications, in the SAME transaction as the event.
 *
 * - Audited events reach here through `recordAudit` (one place, every service): a rolled-back event leaves no
 *   notification, and `audit:<audit id>` makes each event notify each audience at most once.
 * - AUDIENCES are fixed per event. Kitchen staff only ever get operational facts (menus, closures, shortages):
 *   never money, balances, student names or counts of students. Students get nothing here (they use WhatsApp).
 * - The person who acted gets the notification already READ: it is in their history, never an alert to themselves.
 */

export type NotifyDb = Pick<Prisma.TransactionClient, "notification" | "notificationRead" | "messMember" | "mealType">;

export type Audience = "MESSWALA" | "KITCHEN_STAFF" | "DELIVERY_PARTNER";
export type Severity = "INFO" | "SUCCESS" | "WARNING" | "CRITICAL";

export interface NotificationDraft {
  audience: Audience;
  kind: string;
  severity: Severity;
  important?: boolean;
  title: string;
  body?: string | null;
  /** Path inside the app; must start with /m/ (messwala), /kitchen/ (kitchen) or /trip/ (a delivery partner's own trip). */
  link?: string | null;
  /** The one person it is for (always set for DELIVERY_PARTNER, never for the others). */
  recipientUserId?: string | null;
}

/** Writes drafts for one event; duplicates of an already-notified event are skipped. Marks them read for the actor. */
export async function createNotifications(db: NotifyDb, messId: string, sourceKey: string, drafts: NotificationDraft[], actorUserId?: string | null): Promise<void> {
  if (drafts.length === 0) return;
  const rows = await db.notification.createManyAndReturn({
    data: drafts.map((d) => ({
      messId,
      audience: d.audience,
      kind: d.kind,
      severity: d.severity,
      important: d.important ?? false,
      title: d.title.slice(0, 160),
      body: d.body ? d.body.slice(0, 300) : null,
      link: d.link ?? null,
      recipientUserId: d.recipientUserId ?? null,
      sourceKey,
    })),
    skipDuplicates: true,
    select: { id: true },
  });
  if (actorUserId && rows.length > 0) {
    await db.notificationRead.createMany({ data: rows.map((r) => ({ notificationId: r.id, userId: actorUserId })), skipDuplicates: true });
  }
}

// ── Wording (server-side, so every client says the same) ────────────────────────────────────────────

/** 100000 → "₹1,000.00" (Indian grouping). */
export function inr(paise: number): string {
  const abs = Math.abs(paise);
  const whole = Math.trunc(abs / 100).toLocaleString("en-IN");
  return `${paise < 0 ? "−" : ""}₹${whole}.${String(abs % 100).padStart(2, "0")}`;
}

/** "2026-12-08" → "Tue, 8 Dec". */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
}

const range = (from: unknown, to: unknown) => (typeof from === "string" && typeof to === "string" ? (from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`) : "");
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : 0);

interface AuditLike {
  action: string;
  messId?: string | null;
  targetId?: string | undefined;
  metadata?: Prisma.InputJsonObject | undefined;
}

/** The notifications an audited event produces (none for most events). */
export async function draftsForAudit(db: NotifyDb, e: AuditLike): Promise<NotificationDraft[]> {
  const messId = e.messId;
  if (!messId) return [];
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  const M = `/m/${messId}`;
  const studentName = async (memberId: unknown) =>
    typeof memberId === "string"
      ? ((await db.messMember.findFirst({ where: { id: memberId, messId }, select: { displayName: true } }))?.displayName ?? "A student")
      : "A student";
  const mealNames = async (ids: unknown) => {
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : typeof ids === "string" ? [ids] : [];
    if (list.length === 0) return "";
    const rows = await db.mealType.findMany({ where: { messId, id: { in: list } }, select: { name: true, sortOrder: true }, orderBy: { sortOrder: "asc" } });
    return rows.map((r) => r.name).join(", ");
  };
  const both = (d: Omit<NotificationDraft, "audience" | "link">, links: { m: string; k: string }, kitchen: Partial<NotificationDraft> = {}): NotificationDraft[] => [
    { ...d, audience: "MESSWALA", link: links.m },
    { ...d, ...kitchen, audience: "KITCHEN_STAFF", link: links.k },
  ];

  switch (e.action) {
    case "payment.recorded":
      return [{ audience: "MESSWALA", kind: "payment", severity: "SUCCESS", title: "Payment received", body: `${inr(num(m.amountPaise))} from ${await studentName(m.memberId)} (${str(m.method).replace("_", " ").toLowerCase()})`, link: `${M}/billing/accounts/${str(m.memberId)}` }];
    case "payment.flagged_possible_duplicate":
      return [{ audience: "MESSWALA", kind: "payment_duplicate", severity: "WARNING", important: true, title: "Possible duplicate payment", body: `${await studentName(m.memberId)}: check it against an earlier payment.`, link: `${M}/billing/accounts/${str(m.memberId)}` }];
    case "refund.recorded":
      return [{ audience: "MESSWALA", kind: "refund", severity: "INFO", title: "Refund paid", body: `${inr(num(m.amountPaise))} to ${await studentName(m.memberId)}`, link: `${M}/billing/accounts/${str(m.memberId)}` }];
    case "billing_cycle.closed":
      return [{ audience: "MESSWALA", kind: "cycle_closed", severity: "SUCCESS", title: "Billing month closed", body: `${str(m.month)}: statements are ready.`, link: `${M}/billing/cycles/${e.targetId ?? ""}` }];
    case "member.added":
      // A replacement for a wrong number is the same student, not a new enrollment; staff additions are not news.
      if (m.role !== "STUDENT" || m.replacesMemberId) return [];
      return [{ audience: "MESSWALA", kind: "student_enrolled", severity: "INFO", title: "New student enrolled", body: await studentName(e.targetId), link: `${M}/students/${e.targetId ?? ""}` }];
    case "students.imported":
      return [
        {
          audience: "MESSWALA",
          kind: "students_imported",
          severity: num(m.failed) > 0 ? "WARNING" : "SUCCESS",
          title: "Student import finished",
          body: `${num(m.enrolled)} enrolled, ${num(m.skipped)} skipped, ${num(m.failed)} failed.`,
          link: `${M}/students`,
        },
      ];
    case "menu.published":
      return both({ kind: "menu_published", severity: "SUCCESS", title: "Menus published", body: range(m.from, m.to) }, { m: `${M}/menus/publications/${str(m.publicationId)}`, k: "/kitchen/menu" });
    case "menu.withdrawn":
      return both({ kind: "menu_withdrawn", severity: "WARNING", title: "Menus withdrawn", body: range(m.from, m.to) }, { m: `${M}/menus/publications/${str(m.publicationId)}`, k: "/kitchen/menu" }, { important: true });
    case "shortage.reported": {
      const meal = await mealNames(m.mealTypeId);
      return [
        { audience: "MESSWALA", kind: "shortage_reported", severity: "WARNING", important: true, title: "Kitchen reported a shortage", body: `${meal}, ${dayLabel(str(m.date))}: decide whether to tell students.`, link: `${M}/shortages` },
        { audience: "KITCHEN_STAFF", kind: "shortage_reported", severity: "INFO", title: "Shortage reported", body: `${meal}, ${dayLabel(str(m.date))}`, link: "/kitchen/today" },
      ];
    }
    case "shortage_report.created":
      return [{ audience: "MESSWALA", kind: "shortage_reported", severity: m.urgency === "URGENT" ? "CRITICAL" : "WARNING", important: true, title: "Kitchen reported a shortage", body: `${str(m.item)} (${m.kind === "FOOD" ? "prepared food" : "ingredient"})`, link: `${M}/shortages` }];
    case "meal_request.submitted":
      // An approved alternative needs no decision, but someone has to cook it.
      return m.status === "PENDING_APPROVAL"
        ? [{ audience: "MESSWALA", kind: "meal_request_waiting", severity: "WARNING", important: true, title: "A student request needs your approval", body: dayLabel(str(m.date)), link: `${M}/meal-requests` }]
        : [{ audience: "MESSWALA", kind: "meal_request_approved", severity: "INFO", title: "A student chose a pre-approved option", body: dayLabel(str(m.date)), link: `${M}/meal-requests` }];
    case "shortage.authorized":
    case "shortage.dismissed": {
      const sent = e.action === "shortage.authorized";
      const meal = await mealNames(m.mealTypeId);
      return both(
        { kind: sent ? "shortage_authorized" : "shortage_dismissed", severity: "INFO", title: sent ? "Shortage notice sent to students" : "Shortage notice not sent", body: meal ? `${meal}${m.date ? `, ${dayLabel(str(m.date))}` : ""}` : null },
        { m: `${M}/shortages`, k: "/kitchen/today" },
      );
    }
    case "closure.created": {
      const meals = m.wholeDay ? "Whole day" : await mealNames(m.mealTypeIds);
      const what = m.kind === "EMERGENCY" ? "Emergency closure" : "Holiday";
      return both({ kind: "closure_created", severity: "WARNING", title: `${what}: ${dayLabel(str(m.date))}`, body: `${meals} — ${str(m.reason)}` }, { m: `${M}/closures`, k: "/kitchen/menu" }, { important: true });
    }
    case "closure.lifted": {
      const meals = m.mealTypeId ? await mealNames(m.mealTypeId) : "Whole day";
      return both({ kind: "closure_lifted", severity: "INFO", title: `Closure lifted: ${dayLabel(str(m.date))}`, body: `${meals} will be served as planned.` }, { m: `${M}/closures`, k: "/kitchen/menu" }, { important: true });
    }
    case "weekly_off.created": {
      const meals = m.wholeDay ? "Whole day" : await mealNames(m.mealTypeIds);
      return both({ kind: "weekly_off_created", severity: "INFO", title: `Weekly off: every ${str(m.weekdayName)}`, body: `${meals}, from ${dayLabel(str(m.effectiveFrom))} — ${str(m.reason)}` }, { m: `${M}/closures`, k: "/kitchen/menu" });
    }
    case "weekly_off.ended":
      return both({ kind: "weekly_off_ended", severity: "INFO", title: "Weekly off ended", body: `Last day ${dayLabel(str(m.effectiveUntil))}` }, { m: `${M}/closures`, k: "/kitchen/menu" });
    // The kitchen QR: facts about the dining counter's printout. No student, no money. Only the kitchen is told; the
    // messwala who acted already knows.
    case "kitchen_qr.shared":
      return [{ audience: "KITCHEN_STAFF", kind: "kitchen_qr_shared", severity: "INFO", important: true, title: "Kitchen QR ready", body: "Your Messwala has generated a Kitchen QR. Open it to view and print.", link: "/kitchen/qr" }];
    case "kitchen_qr.created":
      // A first QR waits for the messwala to share it; a REPLACEMENT makes every printed copy stale, so say so at once.
      return num(m.replaced) > 0
        ? [{ audience: "KITCHEN_STAFF", kind: "kitchen_qr_replaced", severity: "WARNING", important: true, title: "Kitchen QR replaced", body: "Your Messwala has replaced the Kitchen QR. Old printouts no longer work. Open the new one to view and print.", link: "/kitchen/qr" }]
        : [];
    case "kitchen_qr.revoked":
      return [{ audience: "KITCHEN_STAFF", kind: "kitchen_qr_revoked", severity: "WARNING", important: true, title: "Kitchen QR turned off", body: "Your Messwala has turned off the Kitchen QR. Printouts no longer work until a new one is made.", link: "/kitchen/qr" }];
    default:
      return [];
  }
}

/** Called by `recordAudit` with the audit row it just wrote. */
export async function notifyFromAudit(db: NotifyDb, e: AuditLike & { actorUserId?: string | null }, auditId: string): Promise<void> {
  if (!e.messId) return;
  const drafts = await draftsForAudit(db, e);
  await createNotifications(db, e.messId, `audit:${auditId}`, drafts, e.actorUserId);
}
