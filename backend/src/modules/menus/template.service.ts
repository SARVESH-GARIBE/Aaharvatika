import {
  MENU_LIMITS,
  type SaveTemplateRequest,
  type TemplateListResponse,
  type TemplateMealResponse,
  type TemplateResponse,
  type TemplateSummaryResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { parseStoredItems, planGridSave, sortCells, toStoredItems, type TemplateCell } from "./domain/templates.js";
import { assertClockSeamAllowed, withMessLock, type MenuTxContext, type MenuTxOptions } from "./menu-tx.js";

const TEMPLATE_NOT_FOUND = () => AppError.notFound("Template not found");
const TEMPLATE_NAME_EXISTS = () => AppError.conflict("TEMPLATE_NAME_EXISTS", "A template with this name already exists");
const TEMPLATE_ARCHIVED = () => AppError.conflict("TEMPLATE_ARCHIVED", "This template is archived. Restore it first");
const TEMPLATE_LIMIT = () =>
  AppError.conflict("TEMPLATE_LIMIT", `A mess can have at most ${MENU_LIMITS.templates} templates that are not archived`);

type Db = Pick<Prisma.TransactionClient, "menuTemplate" | "menuTemplateMeal" | "menuSettings" | "mealType">;

interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  revision: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const templateSelect = {
  id: true,
  name: true,
  description: true,
  revision: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

function summaryOf(row: TemplateRow, mealCount: number, defaultTemplateId: string | null): TemplateSummaryResponse {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    revision: row.revision,
    archived: row.archivedAt !== null,
    isDefault: row.id === defaultTemplateId,
    mealCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Every stored cell of one template, read back into the domain shape. */
async function cellsOf(db: Db, messId: string, templateId: string): Promise<TemplateCell[]> {
  const rows = await db.menuTemplateMeal.findMany({
    where: { messId, templateId },
    select: { weekday: true, mealTypeId: true, note: true, items: true },
  });
  return rows.map((r) => ({ weekday: r.weekday, mealTypeId: r.mealTypeId, content: { note: r.note, items: parseStoredItems(r.items) } }));
}

async function insertCells(db: Db, messId: string, templateId: string, cells: readonly TemplateCell[]): Promise<void> {
  if (cells.length === 0) return;
  await db.menuTemplateMeal.createMany({
    data: cells.map((cell) => ({
      messId,
      templateId,
      weekday: cell.weekday,
      mealTypeId: cell.mealTypeId,
      note: cell.content.note,
      items: toStoredItems(cell.content) as unknown as Prisma.InputJsonValue,
    })),
  });
}

/**
 * Weekly menu templates of ONE mess at a time. A template is MUTABLE working data: editing, archiving or
 * restoring it never touches anything already published (snapshots are copies, and the database refuses
 * any change to them), and nothing here ever publishes or applies a template.
 *
 * Every query is scoped by `tenant.messId`; another mess's template or meal type is "not found". Writes run
 * under the mess lock, re-check the actor and the mess status there, and are one transaction each: a
 * failure part-way leaves the template exactly as it was. `revision` (+1 on every change) gives optimistic
 * concurrency: a save must name the revision it was based on.
 */
export function createTemplateService(prisma: PrismaClient, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);
  const lock = <T>(tenant: TenantContext, actor: Actor, work: (ctx: MenuTxContext) => Promise<T>) =>
    withMessLock(prisma, tenant, actor.userId, options, work);

  async function requireTemplate(db: Db, tenant: TenantContext, templateId: string): Promise<TemplateRow> {
    const row = await db.menuTemplate.findFirst({ where: { id: templateId, messId: tenant.messId }, select: templateSelect });
    if (!row) throw TEMPLATE_NOT_FOUND();
    return row;
  }

  function nameTaken(db: Db, tenant: TenantContext, name: string, exceptId?: string) {
    return db.menuTemplate.findFirst({
      where: {
        messId: tenant.messId,
        archivedAt: null,
        name: { equals: name, mode: "insensitive" },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
  }

  async function assertBelowLimit(db: Db, tenant: TenantContext): Promise<void> {
    const active = await db.menuTemplate.count({ where: { messId: tenant.messId, archivedAt: null } });
    if (active >= MENU_LIMITS.templates) throw TEMPLATE_LIMIT();
  }

  async function defaultTemplateIdOf(db: Db, messId: string): Promise<string | null> {
    const settings = await db.menuSettings.findUnique({ where: { messId }, select: { defaultTemplateId: true } });
    return settings?.defaultTemplateId ?? null;
  }

  /** The whole template as the client sees it, read with `db` (the transaction, when inside one). */
  async function view(db: Db, tenant: TenantContext, templateId: string): Promise<TemplateResponse> {
    // Sequential on purpose: `db` may be an interactive transaction, which runs one query at a time.
    const row = await requireTemplate(db, tenant, templateId);
    const cells = await cellsOf(db, tenant.messId, templateId);
    const types = await db.mealType.findMany({
      where: { messId: tenant.messId },
      select: { id: true, name: true, sortOrder: true, archivedAt: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
    });
    const defaultTemplateId = await defaultTemplateIdOf(db, tenant.messId);
    const typeById = new Map(types.map((t) => [t.id, t]));
    const order = new Map(types.map((t, index) => [t.id, index]));
    const meals: TemplateMealResponse[] = sortCells(cells, order).map((cell) => {
      const type = typeById.get(cell.mealTypeId);
      // The composite foreign key guarantees the meal type exists in this mess.
      if (!type) throw new Error("A template cell points at a meal type that does not exist");
      return {
        weekday: cell.weekday,
        mealTypeId: cell.mealTypeId,
        mealTypeName: type.name,
        mealTypeArchived: type.archivedAt !== null,
        note: cell.content.note,
        items: cell.content.items,
      };
    });
    return { ...summaryOf(row, cells.length, defaultTemplateId), meals };
  }

  /**
   * Validates the client's grid against this mess's meal types: every id must be a meal type of THIS mess
   * (else "not found", never "forbidden") and must be active (an archived type's cells are read-only).
   */
  async function incomingCells(ctx: MenuTxContext, tenant: TenantContext, meals: SaveTemplateRequest["meals"]) {
    const types = await ctx.tx.mealType.findMany({ where: { messId: tenant.messId }, select: { id: true, archivedAt: true } });
    const byId = new Map(types.map((t) => [t.id, t]));
    for (const meal of meals) {
      const type = byId.get(meal.mealTypeId);
      if (!type) throw AppError.notFound("Meal type not found");
      if (type.archivedAt !== null) {
        throw AppError.conflict("MEAL_TYPE_ARCHIVED", "This meal type is archived. Restore it before planning meals for it");
      }
    }
    const cells: TemplateCell[] = meals.map((m) => ({ weekday: m.weekday, mealTypeId: m.mealTypeId, content: { note: m.note, items: m.items } }));
    const active = new Set(types.filter((t) => t.archivedAt === null).map((t) => t.id));
    return { cells, active };
  }

  const audit = (ctx: MenuTxContext, tenant: TenantContext, actor: Actor, action: "created" | "updated" | "archived" | "restored", templateId: string, revision: number) =>
    recordAudit(ctx.tx, {
      action: `menu_template.${action}`,
      actorUserId: actor.userId,
      messId: tenant.messId,
      targetType: "menu_template",
      targetId: templateId,
      metadata: { templateId, revision },
      ipAddress: actor.ipAddress,
    });

  const service = {
    // ── Reads (no lock) ────────────────────────────────────────────────────────────────────────────

    async list(tenant: TenantContext, query: { includeArchived: boolean }): Promise<TemplateListResponse> {
      const [rows, counts, defaultTemplateId] = await Promise.all([
        prisma.menuTemplate.findMany({
          where: { messId: tenant.messId, ...(query.includeArchived ? {} : { archivedAt: null }) },
          select: templateSelect,
          orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { name: "asc" }, { id: "asc" }],
        }),
        prisma.menuTemplateMeal.groupBy({ by: ["templateId"], where: { messId: tenant.messId }, _count: { _all: true } }),
        defaultTemplateIdOf(prisma, tenant.messId),
      ]);
      const countOf = new Map(counts.map((c) => [c.templateId, c._count._all]));
      return { defaultTemplateId, items: rows.map((row) => summaryOf(row, countOf.get(row.id) ?? 0, defaultTemplateId)) };
    },

    async get(tenant: TenantContext, templateId: string): Promise<TemplateResponse> {
      return view(prisma, tenant, templateId);
    },

    // ── Writes (under the mess lock, one transaction each) ─────────────────────────────────────────

    /** A new, empty template; or a copy of another template of this mess (its whole grid, archived or not). */
    async create(
      tenant: TenantContext,
      input: { name: string; description: string | null; copyFromTemplateId?: string | undefined },
      actor: Actor,
    ): Promise<TemplateResponse> {
      return lock(tenant, actor, async (ctx) => {
        const source = input.copyFromTemplateId ? await requireTemplate(ctx.tx, tenant, input.copyFromTemplateId) : null;
        await assertBelowLimit(ctx.tx, tenant);
        if (await nameTaken(ctx.tx, tenant, input.name)) throw TEMPLATE_NAME_EXISTS();
        const created = await ctx.tx.menuTemplate.create({
          data: { messId: tenant.messId, name: input.name, description: input.description },
          select: { id: true, revision: true },
        });
        if (source) await insertCells(ctx.tx, tenant.messId, created.id, await cellsOf(ctx.tx, tenant.messId, source.id));
        await audit(ctx, tenant, actor, "created", created.id, created.revision);
        return view(ctx.tx, tenant, created.id);
      });
    },

    /**
     * Replaces the name, description and the editable grid. `expectedRevision` must be the current
     * revision (else 409 REVISION_CONFLICT with the current one). Cells of archived meal types are kept as
     * they are. Saving exactly what is stored changes nothing: same revision, no audit entry.
     */
    async update(tenant: TenantContext, templateId: string, input: SaveTemplateRequest, actor: Actor): Promise<TemplateResponse> {
      return lock(tenant, actor, async (ctx) => {
        const row = await requireTemplate(ctx.tx, tenant, templateId);
        if (row.archivedAt !== null) throw TEMPLATE_ARCHIVED();
        if (input.expectedRevision !== row.revision) {
          throw new AppError(409, "REVISION_CONFLICT", "This template was changed by someone else. Reload it and try again", {
            currentRevision: row.revision,
          });
        }
        if (input.name !== row.name && (await nameTaken(ctx.tx, tenant, input.name, row.id))) throw TEMPLATE_NAME_EXISTS();
        const { cells, active } = await incomingCells(ctx, tenant, input.meals);

        const plan = planGridSave({ existing: await cellsOf(ctx.tx, tenant.messId, row.id), incoming: cells, activeMealTypeIds: active });
        if (!plan.changed && input.name === row.name && input.description === row.description) {
          return view(ctx.tx, tenant, row.id);
        }

        if (plan.changed) {
          await ctx.tx.menuTemplateMeal.deleteMany({ where: { messId: tenant.messId, templateId: row.id, mealTypeId: { in: [...active] } } });
          await insertCells(ctx.tx, tenant.messId, row.id, cells);
        }
        const saved = await ctx.tx.menuTemplate.update({
          where: { id: row.id },
          data: { name: input.name, description: input.description, revision: { increment: 1 } },
          select: { revision: true },
        });
        await audit(ctx, tenant, actor, "updated", row.id, saved.revision);
        return view(ctx.tx, tenant, row.id);
      });
    },

    /**
     * Archived templates keep their grid and can be restored. If it was the mess's default, the default is
     * cleared in the same transaction (a default is never archived) and that change is audited too.
     * Archiving twice changes nothing.
     */
    async archive(tenant: TenantContext, templateId: string, actor: Actor): Promise<TemplateResponse> {
      return lock(tenant, actor, async (ctx) => {
        const row = await requireTemplate(ctx.tx, tenant, templateId);
        if (row.archivedAt !== null) return view(ctx.tx, tenant, row.id);
        const saved = await ctx.tx.menuTemplate.update({
          where: { id: row.id },
          data: { archivedAt: ctx.now, revision: { increment: 1 } },
          select: { revision: true },
        });
        await audit(ctx, tenant, actor, "archived", row.id, saved.revision);

        if ((await defaultTemplateIdOf(ctx.tx, tenant.messId)) === row.id) {
          await ctx.tx.menuSettings.update({ where: { messId: tenant.messId }, data: { defaultTemplateId: null } });
          await recordAudit(ctx.tx, {
            action: "menu_settings.changed",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "mess",
            targetId: tenant.messId,
            metadata: { from: row.id, to: null },
            ipAddress: actor.ipAddress,
          });
        }
        return view(ctx.tx, tenant, row.id);
      });
    },

    /** Restoring re-activates the template, so it must again have a free name and fit under the limit. */
    async restore(tenant: TenantContext, templateId: string, actor: Actor): Promise<TemplateResponse> {
      return lock(tenant, actor, async (ctx) => {
        const row = await requireTemplate(ctx.tx, tenant, templateId);
        if (row.archivedAt === null) return view(ctx.tx, tenant, row.id);
        await assertBelowLimit(ctx.tx, tenant);
        if (await nameTaken(ctx.tx, tenant, row.name, row.id)) throw TEMPLATE_NAME_EXISTS();
        const saved = await ctx.tx.menuTemplate.update({
          where: { id: row.id },
          data: { archivedAt: null, revision: { increment: 1 } },
          select: { revision: true },
        });
        await audit(ctx, tenant, actor, "restored", row.id, saved.revision);
        return view(ctx.tx, tenant, row.id);
      });
    },
  };
  return service;
}

export type TemplateService = ReturnType<typeof createTemplateService>;
