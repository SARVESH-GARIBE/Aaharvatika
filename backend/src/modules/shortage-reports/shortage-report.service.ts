import { formatQuantity, SHORTAGE_REPORT_STATUSES, type ShortageQuantityKind, type ShortageReportKind, type ShortageReportStatus, type ShortageReportView, type ShortageUrgency, type UpdateShortageReportRequest } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import type { Actor } from "../mess/mess.service.js";

/**
 * Kitchen staff reports that something is running short. A report is a message to the messwala: it never creates an
 * inventory item, never changes stock and never writes to a student.
 */

/** From → to. A resolved or rejected report is finished. */
const NEXT: Record<ShortageReportStatus, readonly ShortageReportStatus[]> = {
  OPEN: ["ACKNOWLEDGED", "RESOLVED", "REJECTED"],
  ACKNOWLEDGED: ["RESOLVED", "REJECTED"],
  RESOLVED: [],
  REJECTED: [],
};
const OPEN_STATUSES = ["OPEN", "ACKNOWLEDGED"];

export interface NewShortageReport {
  kind: ShortageReportKind;
  item: string;
  quantity: number | null;
  unit: string | null;
  quantityKind: ShortageQuantityKind | null;
  mealTypeId: string | null;
  date: string;
  urgency: ShortageUrgency;
}

const select = {
  id: true,
  kind: true,
  status: true,
  item: true,
  quantity: true,
  unit: true,
  quantityKind: true,
  mealTypeId: true,
  date: true,
  urgency: true,
  note: true,
  createdAt: true,
  handledAt: true,
  mealType: { select: { name: true } },
  inventoryItem: { select: { id: true, name: true, balanceMilli: true, unit: true } },
  reporter: { select: { name: true } },
  handler: { select: { name: true } },
} satisfies Prisma.ShortageReportSelect;

function view(r: Prisma.ShortageReportGetPayload<{ select: typeof select }>): ShortageReportView {
  return {
    id: r.id,
    kind: r.kind as ShortageReportKind,
    status: r.status as ShortageReportStatus,
    item: r.item,
    quantity: r.quantity === null ? null : Number(r.quantity),
    unit: r.unit,
    quantityKind: r.quantityKind as ShortageQuantityKind | null,
    mealTypeId: r.mealTypeId,
    mealName: r.mealType?.name ?? null,
    date: fromDbDate(r.date),
    urgency: r.urgency as ShortageUrgency,
    note: r.note,
    reportedByName: r.reporter.name,
    reportedAt: r.createdAt.toISOString(),
    handledByName: r.handler?.name ?? null,
    handledAt: r.handledAt?.toISOString() ?? null,
    inventory: r.inventoryItem ? { itemId: r.inventoryItem.id, name: r.inventoryItem.name, balance: formatQuantity(Number(r.inventoryItem.balanceMilli)), unit: r.inventoryItem.unit } : null,
  };
}

export function createShortageReportService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const now = () => options.clock?.() ?? new Date();

  const find = async (messId: string, id: string) => {
    const row = await prisma.shortageReport.findFirst({ where: { messId, id }, select });
    if (!row) throw AppError.notFound("Report not found");
    return view(row);
  };

  return {
    get: (tenant: TenantContext, id: string) => find(tenant.messId, id),

    /** Newest first: everything still open, then the recently finished. */
    async list(tenant: TenantContext, filter: { reportedBy?: string; openOnly?: boolean; limit?: number } = {}): Promise<ShortageReportView[]> {
      const rows = await prisma.shortageReport.findMany({
        where: { messId: tenant.messId, ...(filter.reportedBy ? { reportedBy: filter.reportedBy } : {}), ...(filter.openOnly ? { status: { in: OPEN_STATUSES } } : {}) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: filter.limit ?? 50,
        select,
      });
      return rows.map(view);
    },

    /**
     * Records a report and alerts the mess's messwalas (dashboard notification, and WhatsApp for linked numbers). The
     * same thing reported again while it is still open returns the open one and alerts nobody a second time.
     */
    async report(tenant: TenantContext, input: NewShortageReport, actor: Actor): Promise<{ report: ShortageReportView; duplicate: boolean }> {
      const { messId } = tenant;
      const item = input.item.trim().replace(/\s+/g, " ").slice(0, 80);
      const same = { messId, kind: input.kind, item: { equals: item, mode: "insensitive" as const }, date: toDbDate(input.date), mealTypeId: input.mealTypeId, status: { in: OPEN_STATUSES } };
      const open = await prisma.shortageReport.findFirst({ where: same, select: { id: true } });
      if (open) return { report: await find(messId, open.id), duplicate: true };
      const stock = input.kind === "INGREDIENT" ? await prisma.inventoryItem.findFirst({ where: { messId, archivedAt: null, name: { equals: item, mode: "insensitive" } }, select: { id: true } }) : null;
      const at = now();
      try {
        const id = await prisma.$transaction(async (tx) => {
          const created = await tx.shortageReport.create({
            data: {
              messId,
              kind: input.kind,
              item,
              inventoryItemId: stock?.id ?? null,
              quantity: input.quantity,
              unit: input.unit,
              quantityKind: input.quantity === null ? null : input.quantityKind,
              mealTypeId: input.mealTypeId,
              date: toDbDate(input.date),
              urgency: input.urgency,
              reportedBy: actor.userId,
              createdAt: at,
            },
            select: { id: true },
          });
          await recordAudit(tx, {
            action: "shortage_report.created",
            actorUserId: actor.userId,
            messId,
            targetType: "shortage_report",
            targetId: created.id,
            metadata: { kind: input.kind, item, urgency: input.urgency },
            ipAddress: actor.ipAddress,
          });
          const owners = await tx.whatsAppOwnerLink.findMany({
            where: { revokedAt: null, user: { status: "ACTIVE", memberships: { some: { messId, role: "MESSWALA", deactivatedAt: null } } } },
            select: { id: true },
          });
          await tx.whatsAppOwnerMessage.createMany({
            data: owners.map((o) => ({ linkId: o.id, messId, topic: "SHORTAGE_ALERT", arg: created.id, dedupeKey: `shortage-alert:${created.id}:${o.id}`, nextAttemptAt: at, createdAt: at })),
            skipDuplicates: true,
          });
          return created.id;
        });
        return { report: await find(messId, id), duplicate: false };
      } catch (err) {
        // Another message got there between the look and the insert.
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
        const other = await prisma.shortageReport.findFirstOrThrow({ where: same, select: { id: true } });
        return { report: await find(messId, other.id), duplicate: true };
      }
    },

    async update(tenant: TenantContext, id: string, input: UpdateShortageReportRequest, actor: Actor): Promise<ShortageReportView> {
      const { messId } = tenant;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM shortage_reports WHERE mess_id = ${messId}::uuid AND id = ${id}::uuid FOR UPDATE`;
        const row = await tx.shortageReport.findFirst({ where: { messId, id }, select: { status: true } });
        if (!row) throw AppError.notFound("Report not found");
        const from = SHORTAGE_REPORT_STATUSES.find((s) => s === row.status) as ShortageReportStatus;
        if (NEXT[from].length === 0 || (input.status && !NEXT[from].includes(input.status))) {
          throw AppError.conflict("REPORT_ALREADY_HANDLED", "This report has already been handled");
        }
        await tx.shortageReport.update({
          where: { id },
          data: {
            ...(input.status ? { status: input.status, handledBy: actor.userId, handledAt: now() } : {}),
            ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
            ...(input.unit !== undefined ? { unit: input.unit } : {}),
            ...(input.urgency ? { urgency: input.urgency } : {}),
            ...(input.note !== undefined ? { note: input.note || null } : {}),
          },
        });
        await recordAudit(tx, {
          action: "shortage_report.updated",
          actorUserId: actor.userId,
          messId,
          targetType: "shortage_report",
          targetId: id,
          metadata: { from, to: input.status ?? from },
          ipAddress: actor.ipAddress,
        });
      });
      return find(messId, id);
    },
  };
}

export type ShortageReportService = ReturnType<typeof createShortageReportService>;

/** One line a person can read: "Ingredient · Dal · need 5 kg · urgent". */
export function reportLine(r: ShortageReportView): string {
  const amount = r.quantity === null ? "" : ` · ${r.quantityKind === "REMAINING" ? "left" : "need"} ${r.quantity}${r.unit ? ` ${r.unit}` : ""}`;
  return `${r.kind === "FOOD" ? "Prepared food" : "Ingredient"} · ${r.item}${amount}${r.mealName ? ` · ${r.mealName}` : ""}${r.urgency === "URGENT" ? " · URGENT" : ""}`;
}
