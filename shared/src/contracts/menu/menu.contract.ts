import { z } from "zod";
import { timeZoneSchema } from "../mess/mess.contract.js";

/**
 * Menu Management contracts (see docs/features/02-menu-management.md).
 *
 * Only contracts, limits and the small pure helpers that Zod validation needs live here;
 * business rules (resolution, locking, hashing) stay in the backend.
 */

// ── Constants ────────────────────────────────────────────────────────────────

/** Meal types every mess starts with. There is no default snack. Other meals are custom types. */
export const DEFAULT_MEAL_TYPE_KEYS = ["BREAKFAST", "LUNCH", "DINNER"] as const;
export type DefaultMealTypeKey = (typeof DEFAULT_MEAL_TYPE_KEYS)[number];

/**
 * A meal's published menu becomes permanently immutable this long before its service starts.
 * A fixed constant, not configurable per mess.
 */
export const LOCK_LEAD_MINUTES = 30;

export const MENU_LIMITS = {
  activeMealTypes: 12,
  templates: 50,
  itemsPerMeal: 30,
  mealTypeName: 60,
  templateName: 80,
  templateDescription: 300,
  itemName: 120,
  itemDescription: 500,
  itemNote: 500,
  mealNote: 500,
  changeNote: 300,
  /** Days per preview, publish or withdraw. */
  rangeDays: 62,
  /** Days per published-menu read. */
  readRangeDays: 31,
  /** How far ahead a date may be, counted from the business date. */
  horizonDays: 365,
} as const;

/** Where one meal on one date stands in time. Only OPEN permits any write. */
export const MEAL_PHASES = ["OPEN", "LOCKED", "IN_SERVICE", "ENDED"] as const;
export type MealPhase = (typeof MEAL_PHASES)[number];

/** Per (date, meal) result of a preview. */
export const MEAL_STATUSES = ["NEW", "CHANGED", "UNCHANGED", "EMPTY", "CLOSED", "LOCKED", "NO_WINDOW"] as const;
export type MealStatus = (typeof MEAL_STATUSES)[number];

export const CLOSED_DAYS_POLICIES = ["skip", "include"] as const;
export const CLOSURE_KINDS = ["HOLIDAY", "WEEKLY_OFF", "EMERGENCY"] as const;
export type ClosureKind = (typeof CLOSURE_KINDS)[number];

// ── Calendar and text helpers (pure) ─────────────────────────────────────────

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

/** Parses "YYYY-MM-DD" and returns null unless it is a REAL calendar date ("2026-02-30" is not). */
export function parseCalendarDate(value: string): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function isRealCalendarDate(value: string): boolean {
  return parseCalendarDate(value) !== null;
}

/** Whole days since 1970-01-01 for a real calendar date, or null. Calendar arithmetic only. */
export function calendarDayNumber(value: string): number | null {
  const parsed = parseCalendarDate(value);
  if (!parsed) return null;
  return Math.round(Date.UTC(parsed.year, parsed.month - 1, parsed.day) / 86_400_000);
}

/** Inclusive number of days in [from, to], or null if either is not a real date. */
export function inclusiveDayCount(from: string, to: string): number | null {
  const a = calendarDayNumber(from);
  const b = calendarDayNumber(to);
  return a === null || b === null ? null : b - a + 1;
}

/**
 * Canonical text: Unicode NFC, trimmed, every run of whitespace collapsed to one space.
 * Used both when validating input and before hashing/storing, so the same text always hashes
 * the same (precomposed and combining forms are equal).
 */
export function normalizeMenuText(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

/** Control characters and text-direction overrides (which can disguise text) are refused. */
const FORBIDDEN_TEXT = /[\p{Cc}‪-‮⁦-⁩]/u;

function textSchema(max: number, label: string) {
  return z
    .string()
    // Control characters are checked on the RAW input: normalization would turn a tab or newline
    // into a space and hide them.
    .refine((value) => !FORBIDDEN_TEXT.test(value.replace(/[\t\n\r]/g, " ")), `${label} contains invalid characters`)
    .transform(normalizeMenuText)
    .pipe(z.string().min(1, `${label} is required`).max(max, `${label} is too long (max ${max})`));
}

/** Optional text: missing, null, "" and whitespace-only all become null. */
function optionalText(max: number, label: string) {
  return z
    .preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? null : value),
      textSchema(max, label).nullable().optional(),
    )
    .transform((value) => value ?? null);
}

const dateString = z
  .string()
  .refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");

export const calendarDateSchema = dateString;

const timeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time as HH:mm (24-hour)");

export function timeOfDayMinutes(value: string): number {
  const [h, m] = value.split(":");
  return Number(h) * 60 + Number(m);
}

// ── Items and meal content ───────────────────────────────────────────────────

export const menuItemSchema = z.object({
  name: textSchema(MENU_LIMITS.itemName, "Item name"),
  description: optionalText(MENU_LIMITS.itemDescription, "Description"),
  note: optionalText(MENU_LIMITS.itemNote, "Note"),
});
export type MenuItemInput = z.output<typeof menuItemSchema>;

const itemsSchema = z
  .array(menuItemSchema)
  .min(1, "Add at least one item")
  .max(MENU_LIMITS.itemsPerMeal, `A meal can have at most ${MENU_LIMITS.itemsPerMeal} items`)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = item.name.toLocaleLowerCase("en");
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", path: [index, "name"], message: "This item is listed twice" });
      }
      seen.add(key);
    });
  });

export const mealContentSchema = z.object({
  note: optionalText(MENU_LIMITS.mealNote, "Meal note"),
  items: itemsSchema,
});
export type MealContentInput = z.output<typeof mealContentSchema>;

// ── Meal types and service windows ───────────────────────────────────────────

const idSchema = (label: string) => z.uuid({ message: `Invalid ${label} id` });

export const messParamsSchema = z.object({ messId: idSchema("mess") });
export const mealTypeParamsSchema = messParamsSchema.extend({ mealTypeId: idSchema("meal type") });

export const createMealTypeRequestSchema = z.object({
  name: textSchema(MENU_LIMITS.mealTypeName, "Name"),
});
export const renameMealTypeRequestSchema = createMealTypeRequestSchema;
export const reorderMealTypesRequestSchema = z.object({
  ids: z
    .array(idSchema("meal type"))
    .min(1)
    .max(MENU_LIMITS.activeMealTypes)
    .refine((ids) => new Set(ids).size === ids.length, "Each meal type may appear once"),
});

export const serviceWindowRequestSchema = z
  .object({
    startsAt: timeOfDay,
    endsAt: timeOfDay,
    /** First date the new times apply to. */
    effectiveFrom: dateString,
  })
  .refine((v) => timeOfDayMinutes(v.endsAt) > timeOfDayMinutes(v.startsAt), {
    path: ["endsAt"],
    message: "Service must end after it starts, on the same day",
  });
export type ServiceWindowRequest = z.output<typeof serviceWindowRequestSchema>;

export const listMealTypesQuerySchema = z.object({
  /** Include archived meal types (default: active only). */
  includeArchived: z.enum(["true", "false"]).default("false"),
});

/** One row of a meal type's service-window history. Times are the mess's local wall-clock times. */
export interface ServiceWindowResponse {
  id: string;
  /** Local wall-clock time in the mess's time zone, HH:mm. */
  startsAt: string;
  endsAt: string;
  /** First date (YYYY-MM-DD) these times apply to. */
  effectiveFrom: string;
  createdAt: string;
  createdByName: string | null;
}

export interface MealTypeResponse {
  id: string;
  name: string;
  /** BREAKFAST, LUNCH or DINNER for the defaults; null for a custom meal type. Survives renaming. */
  defaultKey: DefaultMealTypeKey | null;
  sortOrder: number;
  archived: boolean;
  /** The window in force on the business date, or null when none has been set (nothing is assumed). */
  currentWindow: ServiceWindowResponse | null;
  /** Windows that start applying after the business date, soonest first. */
  upcomingWindows: ServiceWindowResponse[];
}

export interface MealTypeListResponse {
  /** The mess's IANA time zone: every window time is local to it. */
  timeZone: string;
  /** The database clock and today's date in the mess's time zone. */
  now: string;
  businessDate: string;
  items: MealTypeResponse[];
}

export interface ServiceWindowHistoryResponse {
  mealTypeId: string;
  timeZone: string;
  /** Newest change first. */
  items: ServiceWindowResponse[];
}

export const setTimeZoneRequestSchema = z.object({ timeZone: timeZoneSchema });

export interface MessTimeZoneResponse {
  timeZone: string;
}

export interface MenuSettingsResponse {
  /** null when none is chosen, including when the mess has never saved any settings. */
  defaultTemplateId: string | null;
  updatedAt: string | null;
}

// ── Templates ────────────────────────────────────────────────────────────────

export const templateMealSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  mealTypeId: idSchema("meal type"),
  note: optionalText(MENU_LIMITS.mealNote, "Meal note"),
  items: itemsSchema,
});

export const saveTemplateRequestSchema = z.object({
  expectedRevision: z.number().int().min(1),
  name: textSchema(MENU_LIMITS.templateName, "Template name"),
  description: optionalText(MENU_LIMITS.templateDescription, "Description"),
  meals: z
    .array(templateMealSchema)
    .max(7 * MENU_LIMITS.activeMealTypes)
    .superRefine((meals, ctx) => {
      const seen = new Set<string>();
      meals.forEach((meal, index) => {
        const key = `${meal.weekday}:${meal.mealTypeId}`;
        if (seen.has(key)) {
          ctx.addIssue({ code: "custom", path: [index], message: "Only one entry per weekday and meal type" });
        }
        seen.add(key);
      });
    }),
});
export type SaveTemplateRequest = z.output<typeof saveTemplateRequestSchema>;

export const createTemplateRequestSchema = z.object({
  name: textSchema(MENU_LIMITS.templateName, "Template name"),
  description: optionalText(MENU_LIMITS.templateDescription, "Description"),
  copyFromTemplateId: idSchema("template").optional(),
});

export const setDefaultTemplateRequestSchema = z.object({
  defaultTemplateId: idSchema("template").nullable(),
});

export const templateParamsSchema = messParamsSchema.extend({ templateId: idSchema("template") });

export const listTemplatesQuerySchema = z.object({
  /** Include archived templates (default: active only). */
  includeArchived: z.enum(["true", "false"]).default("false"),
});

/** One food item as stored in a template or override. Optional fields are null when absent. */
export interface MenuItemResponse {
  name: string;
  description: string | null;
  note: string | null;
}

export interface TemplateSummaryResponse {
  id: string;
  name: string;
  description: string | null;
  /** +1 on every change. Send it back as `expectedRevision` when saving. */
  revision: number;
  archived: boolean;
  /** Whether this is the mess's default template (a convenience for the publish dialog; never applied automatically). */
  isDefault: boolean;
  /** Number of filled cells (weekday × meal type) in the grid. */
  mealCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateListResponse {
  defaultTemplateId: string | null;
  items: TemplateSummaryResponse[];
}

/** One filled cell of the weekly grid. A cell that is absent means nothing is planned. */
export interface TemplateMealResponse {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
  mealTypeId: string;
  mealTypeName: string;
  /**
   * The meal type is archived. Such a cell is kept (so restoring the meal type brings it back) but is
   * read-only: it cannot be sent in a save, a save leaves it untouched, and it is never published.
   */
  mealTypeArchived: boolean;
  note: string | null;
  items: MenuItemResponse[];
}

export interface TemplateResponse extends TemplateSummaryResponse {
  /** Ordered by weekday, then by the meal types' display order. */
  meals: TemplateMealResponse[];
}

// ── Overrides ────────────────────────────────────────────────────────────────

export const setOverrideRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("CONTENT"), note: mealContentSchema.shape.note, items: itemsSchema }),
  z.object({ kind: z.literal("NOT_SERVED") }),
]);
export type SetOverrideRequest = z.output<typeof setOverrideRequestSchema>;

export const copyFromVersionRequestSchema = z.object({
  mealTypeId: idSchema("meal type"),
  version: z.number().int().min(1),
});
export type CopyFromVersionRequest = z.output<typeof copyFromVersionRequestSchema>;

export const menuDayParamsSchema = messParamsSchema.extend({ date: dateString });
export const overrideParamsSchema = menuDayParamsSchema.extend({ mealTypeId: idSchema("meal type") });

export const OVERRIDE_KINDS = ["CONTENT", "NOT_SERVED"] as const;
export type OverrideKind = (typeof OVERRIDE_KINDS)[number];

/** What one meal serves: a note and its items, in order. */
export interface MealContentView {
  note: string | null;
  items: MenuItemResponse[];
}

/** The override set for one meal on one date. NOT_SERVED has no note and no items. */
export interface OverrideView extends MealContentView {
  kind: OverrideKind;
  updatedAt: string;
}

/** The latest published version of a meal (a WITHDRAWN one counts as "nothing published"). */
export interface CurrentVersionView {
  version: number;
  state: "PUBLISHED" | "WITHDRAWN";
  publishedAt: string;
}

/** Service instants of a meal on a date. */
export interface MealServiceView {
  phase: MealPhase;
  startsAt: string;
  endsAt: string;
  /** Edits close here: service start minus 30 minutes. */
  locksAt: string;
}

/** One ACTIVE meal type on one date, as the day editor sees it. */
export interface MenuDayMealView {
  mealTypeId: string;
  name: string;
  key: DefaultMealTypeKey | null;
  sortOrder: number;
  /** null when the meal type has no service window on this date (it can be drafted, not published). */
  service: MealServiceView | null;
  /** Whether an override may be set or cleared now (date not past, and the meal is OPEN or has no window). */
  editable: boolean;
  override: OverrideView | null;
  /** The default template's cell for this weekday, or null. */
  templateMeal: MealContentView | null;
  /** What the date would serve now; null when nothing (no plan, or "not served"). */
  resolved: (MealContentView & { source: "TEMPLATE" | "OVERRIDE" }) | null;
  current: CurrentVersionView | null;
  /** The meal is OPEN and publishing now would create a new version. */
  pendingChanges: boolean;
}

/** An override kept for a meal type that is now archived: shown, never applied, not editable. */
export interface ArchivedOverrideView {
  mealTypeId: string;
  mealTypeName: string;
  kind: OverrideKind;
}

export interface MenuDayTemplateRef {
  id: string;
  name: string;
  revision: number;
}

export interface MenuDayResponse {
  now: string;
  businessDate: string;
  timeZone: string;
  date: string;
  weekday: number;
  /** The mess's default template, which "Revert to template" falls back to; null when none is set. */
  template: MenuDayTemplateRef | null;
  meals: MenuDayMealView[];
  archivedOverrides: ArchivedOverrideView[];
}

export interface MenuCalendarMealView {
  mealTypeId: string;
  phase: MealPhase | null;
  locksAt: string | null;
  /** The date would serve something for this meal now. */
  served: boolean;
  hasOverride: boolean;
  current: { version: number; state: "PUBLISHED" | "WITHDRAWN" } | null;
  pendingChanges: boolean;
}

export interface MenuCalendarResponse {
  now: string;
  businessDate: string;
  timeZone: string;
  template: MenuDayTemplateRef | null;
  /** Active meal types in display order; every day lists its meals in this order. */
  mealTypes: Array<{ id: string; name: string; key: DefaultMealTypeKey | null; sortOrder: number }>;
  days: Array<{ date: string; weekday: number; meals: MenuCalendarMealView[] }>;
}

// ── Ranges, preview, publish, withdraw ───────────────────────────────────────

function rangeRefinement(maxDays: number) {
  return (value: { from: string; to: string }, ctx: z.RefinementCtx) => {
    const days = inclusiveDayCount(value.from, value.to);
    if (days === null) return; // field errors already reported
    if (days < 1) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "The end date cannot be before the start date" });
    } else if (days > maxDays) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `Choose at most ${maxDays} days at a time`,
        params: { code: "RANGE_TOO_LARGE" },
      });
    }
  };
}

const rangeShape = { from: dateString, to: dateString };

export const dateRangeQuerySchema = z.object(rangeShape).superRefine(rangeRefinement(MENU_LIMITS.rangeDays));

/** Published-menu reads: at most 31 days. */
export const publishedMenusQuerySchema = z
  .object(rangeShape)
  .superRefine(rangeRefinement(MENU_LIMITS.readRangeDays));

export const publishedMenuDateParamsSchema = z.object({ date: dateString });

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/, "Invalid preview digest");

export const previewRequestSchema = z
  .object({
    ...rangeShape,
    /** null = overrides only. */
    templateId: idSchema("template").nullable(),
    closedDays: z.enum(CLOSED_DAYS_POLICIES).default("skip"),
  })
  .superRefine(rangeRefinement(MENU_LIMITS.rangeDays));
export type PreviewRequest = z.output<typeof previewRequestSchema>;

export const publishRequestSchema = z
  .object({
    ...rangeShape,
    templateId: idSchema("template").nullable(),
    closedDays: z.enum(CLOSED_DAYS_POLICIES).default("skip"),
    /** The digest returned by the preview being published. */
    digest: digestSchema,
    changeNote: optionalText(MENU_LIMITS.changeNote, "Change note"),
  })
  .superRefine(rangeRefinement(MENU_LIMITS.rangeDays));
export type PublishRequest = z.output<typeof publishRequestSchema>;

export const withdrawRequestSchema = z
  .object({
    ...rangeShape,
    changeNote: optionalText(MENU_LIMITS.changeNote, "Change note"),
  })
  .superRefine(rangeRefinement(MENU_LIMITS.rangeDays));

// ── Response shapes ──────────────────────────────────────────────────────────

export interface ServiceStatus {
  phase: MealPhase;
  /** Absolute instants (ISO-8601 UTC): clients never do time-zone arithmetic. */
  startsAt: string;
  endsAt: string;
  /** "Menu final from": service start minus 30 minutes. */
  locksAt: string;
}

export interface PublishedItemView {
  /** Stable id: later features (preferences, shortages) point at it. */
  id: string;
  name: string;
  description: string | null;
  note: string | null;
}

export interface PublishedMealView {
  mealTypeId: string;
  name: string;
  key: string | null;
  version: number;
  publishedAt: string;
  note: string | null;
  items: PublishedItemView[];
  service: ServiceStatus;
}

export interface ClosureView {
  kind: ClosureKind;
  wholeDay: boolean;
  reason: string | null;
  mealTypeIds: string[];
}

export interface PublishedDayView {
  date: string;
  closure: ClosureView | null;
  meals: PublishedMealView[];
}

/**
 * The ONLY published-menu shape, returned identically by the messwala route and the kitchen route.
 * It is an allow-list: no template, override, provenance, author, publication, hash, history,
 * unpublished or withdrawn data.
 */
export interface PublishedMenusResponse {
  mess: { id: string; name: string };
  /** The server's (database) clock reading and today's date in the mess's time zone. */
  now: string;
  businessDate: string;
  /** The mess's IANA time zone, so clients format the absolute instants as the mess's local times. */
  timeZone: string;
  days: PublishedDayView[];
}

/** Single-date read: the same fields, flattened. */
export type PublishedMenuView = Omit<PublishedMenusResponse, "days"> & PublishedDayView;

// ── Preview, publish, withdraw (Step 6) ─────────────────────────────────────

export type WithdrawRequest = z.output<typeof withdrawRequestSchema>;

export const PREVIEW_WARNINGS = ["ARCHIVED_MEAL_TYPE_IGNORED", "MEAL_CLOSED", "CLOSED_DAY_INCLUDED"] as const;
export type PreviewWarning = (typeof PREVIEW_WARNINGS)[number];
export type ContentChange = "NOTE_CHANGED" | "ITEMS_CHANGED";

/** One (date, meal type) in a preview. Content fields are present only when there is something to publish. */
export interface PreviewMealView {
  mealTypeId: string;
  name: string;
  status: MealStatus;
  /** Where the content comes from; null when nothing resolves. */
  source: "TEMPLATE" | "OVERRIDE" | null;
  /** The meal's latest version (published or withdrawn), or null. */
  currentVersion: number | null;
  /** The version publishing would create (NEW / CHANGED only), else null. */
  nextVersion: number | null;
  /** null when the meal type has no service window on this date. */
  phase: MealPhase | null;
  locksAt: string | null;
  note: string | null;
  items: MenuItemResponse[];
  /** NEW / CHANGED only: what differs from the current version. */
  changes: ContentChange[];
  warnings: PreviewWarning[];
  /** LOCKED only: whether a menu is published for this meal. */
  published?: boolean;
  /** LOCKED only: the resolved menu differs from what is published (so a change did NOT apply). */
  wouldDiffer?: boolean;
}

export interface PreviewDayView {
  date: string;
  weekday: number;
  closure: ClosureView | null;
  meals: PreviewMealView[];
  /** Archived meal types whose template cells or overrides were ignored on this date. */
  ignored: Array<{ mealTypeId: string; source: "TEMPLATE" | "OVERRIDE" }>;
}

export interface PreviewTotals {
  new: number;
  changed: number;
  unchanged: number;
  empty: number;
  closed: number;
  locked: number;
  noWindow: number;
}

export interface PreviewResponse {
  now: string;
  businessDate: string;
  timeZone: string;
  /** Send it back with the publish request: publishing refuses (PREVIEW_STALE) if anything changed meanwhile. */
  digest: string;
  template: MenuDayTemplateRef | null;
  closedDays: "skip" | "include";
  days: PreviewDayView[];
  totals: PreviewTotals;
}

export type SkipReason = "UNCHANGED" | "EMPTY" | "CLOSED" | "LOCKED" | "NO_WINDOW" | "NOT_PUBLISHED";

export interface PublishResponse {
  /** null when nothing needed publishing (nothing was written). */
  publicationId: string | null;
  created: Array<{ date: string; mealTypeId: string; version: number }>;
  unchanged: Array<{ date: string; mealTypeId: string }>;
  skipped: Array<{ date: string; mealTypeId: string; reason: Exclude<SkipReason, "UNCHANGED" | "NOT_PUBLISHED"> }>;
}

export interface WithdrawResponse {
  /** null when nothing could be withdrawn (nothing was written). */
  publicationId: string | null;
  withdrawn: Array<{ date: string; mealTypeId: string; version: number }>;
  skipped: Array<{ date: string; mealTypeId: string; reason: "LOCKED" | "NOT_PUBLISHED" }>;
}

// ── History (messwala only) ─────────────────────────────────────────────────

export const publicationParamsSchema = messParamsSchema.extend({ publicationId: idSchema("publication") });
export const listPublicationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export const mealVersionsParamsSchema = z.object({ date: dateString, mealTypeId: idSchema("meal type") });
export const mealVersionParamsSchema = mealVersionsParamsSchema.extend({
  version: z.coerce.number().int().min(1).max(1_000_000),
});

export interface PublicationSummaryResponse {
  id: string;
  kind: "PUBLISH" | "WITHDRAW";
  from: string;
  to: string;
  templateId: string | null;
  templateName: string | null;
  closedDays: "skip" | "include" | null;
  changeNote: string | null;
  createdCount: number;
  unchangedCount: number;
  skippedCount: number;
  publishedByName: string | null;
  createdAt: string;
}

export interface PublicationListResponse {
  items: PublicationSummaryResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface PublicationDetailResponse extends PublicationSummaryResponse {
  meals: Array<{ date: string; mealTypeId: string; mealTypeName: string; version: number; state: "PUBLISHED" | "WITHDRAWN" }>;
}

export interface MealVersionSummary {
  version: number;
  previousVersion: number | null;
  state: "PUBLISHED" | "WITHDRAWN";
  source: "TEMPLATE" | "OVERRIDE" | null;
  publishedAt: string;
  publishedByName: string | null;
  publicationId: string;
  changeNote: string | null;
  contentHash: string;
  itemCount: number;
}

export interface MealVersionListResponse {
  date: string;
  mealTypeId: string;
  /** Newest first. Empty when nothing was ever published for this meal. */
  items: MealVersionSummary[];
}

export interface MealVersionResponse extends MealVersionSummary {
  date: string;
  mealTypeId: string;
  /** Copied at publish time: renaming the meal type later does not change it. */
  mealTypeName: string;
  mealTypeKey: string | null;
  note: string | null;
  items: PublishedItemView[];
}
