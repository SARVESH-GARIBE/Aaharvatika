import type { PrismaClient } from "../../config/database.js";
import { createNotifications, type NotificationDraft } from "../notifications/notify.js";
import { currentMonth, readFees } from "./fee-reminders.service.js";
import { monthLabel, rupees, safeName } from "./text.js";

const MAX_STUDENT_NOTICES = 40;

/** "2026-W52": a summary reminder at most once a week while fees stay outstanding. */
function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Turns real balances into notifications for the messwala, once per event: a student's pending fee is announced once
 * per month, an overdue one once per month, and the summary once per week. The stable key (mess, audience, source)
 * makes every repeat of this sweep, or of a dashboard load, a no-op. Fully paid students never appear.
 * Returns how many messes were looked at.
 */
export async function generateFeeNotifications(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const messes = await prisma.mess.findMany({ where: { status: { not: "SUSPENDED" } }, select: { id: true } });
  for (const { id: messId } of messes) {
    const { month } = await currentMonth(prisma, messId);
    const owing = await readFees(prisma, messId, month);
    if (owing.length === 0) continue;
    const base = `/m/${messId}/fees`;
    const label = monthLabel(month);
    for (const r of owing.slice(0, MAX_STUDENT_NOTICES)) {
      const overdue = r.before > 0n;
      const draft: NotificationDraft = {
        audience: "MESSWALA",
        kind: overdue ? "fee_overdue" : "fee_pending",
        severity: overdue ? "WARNING" : "INFO",
        important: overdue,
        title: overdue ? `${safeName(r.display_name ?? "A student")}'s fee is overdue` : `${safeName(r.display_name ?? "A student")}'s ${label} fee is pending`,
        body: `${rupees(Number(r.balance))} outstanding${overdue ? ` (${rupees(Number(r.before))} from earlier months)` : ""}`,
        link: `${base}?memberId=${r.id}`,
      };
      await createNotifications(prisma, messId, `${overdue ? "fee-overdue" : "fee-pending"}:${r.id}:${month}`, [draft]);
    }
    if (owing.length >= 2) {
      const total = owing.reduce((s, r) => s + Number(r.balance), 0);
      const overdue = owing.filter((r) => r.before > 0n).length;
      await createNotifications(prisma, messId, `fee-summary:${isoWeek(now)}`, [
        {
          audience: "MESSWALA",
          kind: "fee_summary",
          severity: overdue ? "WARNING" : "INFO",
          title: `${owing.length} students have outstanding fees`,
          body: `${rupees(total)} remains to be collected${overdue ? `; ${overdue} overdue` : ""}.`,
          link: base,
        },
      ]);
    }
  }
  return messes.length;
}
