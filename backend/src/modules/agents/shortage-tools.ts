import { PERMISSIONS, SHORTAGE_REPORT_STATUSES } from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { addDays } from "../menus/domain/calendar.js";
import { createShortageReportService, reportLine } from "../shortage-reports/shortage-report.service.js";
import type { AgentTool } from "./tool-gate.js";

/**
 * Shortage reports over chat. Kitchen staff can record one and read their own; the messwala reads the open ones.
 * Nothing here messages a student or touches stock. A missing detail is asked for, never guessed.
 */

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const STATUS_WORD: Record<(typeof SHORTAGE_REPORT_STATUSES)[number], string> = { OPEN: "waiting", ACKNOWLEDGED: "seen by the messwala", RESOLVED: "resolved", REJECTED: "rejected" };

const reportInput = z.strictObject({
  kind: z.enum(["ingredient", "food"]).optional(),
  item: z.string().trim().min(2).max(80).optional(),
  quantity: z.number().positive().max(100_000).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  quantity_is: z.enum(["needed", "remaining"]).optional(),
  meal: z.string().trim().min(2).max(40).optional(),
  day: z.enum(["today", "tomorrow"]).optional(),
  urgent: z.boolean().optional(),
});

export function createShortageTools(prisma: PrismaClient, options: BillingOptions = {}): AgentTool[] {
  const reports = createShortageReportService(prisma, options.clock ? { clock: options.clock } : {});

  return [
    {
      role: "KITCHEN_STAFF",
      permission: PERMISSIONS.SHORTAGES_REPORT,
      name: "report_shortage",
      description:
        "Tell the messwala something is running short. kind is ingredient (raw stock such as dal or rice) or food (a cooked dish or meal). Give only what the person said: never invent an item, quantity, unit or meal.",
      input: reportInput,
      run: async (own, raw, caller) => {
        const i = raw as z.infer<typeof reportInput>;
        const example = 'Send it in one message, for example "Dal is low, we need 5 kg" or "Only 20 servings of paneer curry left for lunch".';
        if (!i.item) return `What is running short? ${example}`;
        if (!i.kind) return `Is "${tidy(i.item)}" a raw ingredient or cooked food? ${example}`;
        const meals = await prisma.mealType.findMany({ where: { messId: own.messId, archivedAt: null }, select: { id: true, name: true }, orderBy: { sortOrder: "asc" } });
        const meal = i.meal ? meals.find((m) => m.name.toLowerCase() === i.meal!.toLowerCase()) : undefined;
        if (i.kind === "food" && !meal) return `Which meal is the ${tidy(i.item)} for: ${meals.map((m) => m.name).join(", ")}? Send the whole report again with the meal.`;
        if (i.quantity !== undefined && !i.unit) return `${i.quantity} of what unit (kg, litres, servings, packets)? Send the whole report again with the unit.`;
        const today = (await readMessToday(prisma, own.messId, options)).businessDate;
        const { report, duplicate } = await reports.report(
          { messId: own.messId, membershipId: own.membershipId, role: "KITCHEN_STAFF", permissions: [] },
          {
            kind: i.kind === "food" ? "FOOD" : "INGREDIENT",
            item: i.item,
            quantity: i.quantity ?? null,
            unit: i.unit ?? null,
            quantityKind: i.quantity === undefined ? null : i.quantity_is === "remaining" || (i.quantity_is === undefined && i.kind === "food") ? "REMAINING" : "NEEDED",
            mealTypeId: meal?.id ?? null,
            date: i.day === "tomorrow" ? addDays(today, 1) : today,
            urgency: i.urgent ? "URGENT" : "NORMAL",
          },
          { userId: caller.userId, ipAddress: undefined },
        );
        return duplicate
          ? `${own.messName}: that is already reported and ${STATUS_WORD[report.status]}: ${reportLine(report)}. Nothing new was added.`
          : `${own.messName}: reported to the messwala: ${reportLine(report)}.`;
      },
    },
    {
      role: "KITCHEN_STAFF",
      permission: PERMISSIONS.SHORTAGES_REPORT,
      name: "my_shortage_reports",
      description: "The shortage reports the person asking has made, and their status.",
      input: z.strictObject({}),
      run: async (own, _input, caller) => {
        const rows = await reports.list({ messId: own.messId, membershipId: own.membershipId, role: "KITCHEN_STAFF", permissions: [] }, { reportedBy: caller.userId, limit: 8 });
        return rows.length ? `${own.messName} · your reports\n${rows.map((r) => `${r.date}: ${reportLine(r)} — ${STATUS_WORD[r.status]}`).join("\n")}` : `${own.messName}: you have not reported any shortage.`;
      },
    },
    {
      role: "MESSWALA",
      permission: PERMISSIONS.SHORTAGES_AUTHORIZE,
      name: "shortage_reports",
      description: "Open ingredient and prepared-food shortage reports made by the kitchen.",
      input: z.strictObject({}),
      run: async (access) => {
        const rows = await reports.list(access.tenant, { openOnly: true, limit: 10 });
        return rows.length
          ? `${access.messName} · open shortage reports\n${rows.map((r) => `${reportLine(r)} — ${r.reportedByName}, ${r.status === "OPEN" ? "new" : "acknowledged"}${r.inventory ? ` (stock ${r.inventory.balance} ${r.inventory.unit.toLowerCase()})` : ""}`).join("\n")}`
          : `${access.messName}: no open shortage reports.`;
      },
    },
  ];
}
