import { z } from "zod";
import type { WhatsAppMessageStatus } from "../whatsapp/whatsapp.contract.js";

/**
 * Kitchen shortage reports (ingredients and prepared food) and the messwala's student notifications. A report never
 * changes stock and never messages a student: only a messwala's confirmed announcement reaches students.
 */

export const SHORTAGE_REPORT_KINDS = ["INGREDIENT", "FOOD"] as const;
export const SHORTAGE_REPORT_STATUSES = ["OPEN", "ACKNOWLEDGED", "RESOLVED", "REJECTED"] as const;
export const SHORTAGE_URGENCIES = ["NORMAL", "URGENT"] as const;
export type ShortageReportKind = (typeof SHORTAGE_REPORT_KINDS)[number];
export type ShortageReportStatus = (typeof SHORTAGE_REPORT_STATUSES)[number];
export type ShortageUrgency = (typeof SHORTAGE_URGENCIES)[number];
/** NEEDED: "we need 5 kg". REMAINING: "only 20 servings remain". */
export type ShortageQuantityKind = "NEEDED" | "REMAINING";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as YYYY-MM-DD");

export const shortageReportParamsSchema = z.object({ reportId: z.uuid({ message: "Invalid report id" }) });
export const updateShortageReportSchema = z
  .strictObject({
    status: z.enum(["ACKNOWLEDGED", "RESOLVED", "REJECTED"]).optional(),
    quantity: z.number().positive().max(100_000).nullable().optional(),
    unit: z.string().trim().min(1).max(20).nullable().optional(),
    urgency: z.enum(SHORTAGE_URGENCIES).optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type UpdateShortageReportRequest = z.infer<typeof updateShortageReportSchema>;

export interface ShortageReportView {
  id: string;
  kind: ShortageReportKind;
  status: ShortageReportStatus;
  item: string;
  quantity: number | null;
  unit: string | null;
  quantityKind: ShortageQuantityKind | null;
  mealTypeId: string | null;
  mealName: string | null;
  date: string;
  urgency: ShortageUrgency;
  note: string | null;
  reportedByName: string;
  reportedAt: string;
  handledByName: string | null;
  handledAt: string | null;
  /** The matching inventory item and its current stock, when an ingredient has one. Never created from a report. */
  inventory: { itemId: string; name: string; balance: string; unit: string } | null;
}
export interface ShortageReportListResponse {
  items: ShortageReportView[];
}

export const ANNOUNCEMENT_KINDS = ["MEAL_UPDATE", "FOOD_SHORTAGE", "MEAL_CANCELLED", "ALTERNATIVE_MEAL", "GENERAL"] as const;
export type AnnouncementKind = (typeof ANNOUNCEMENT_KINDS)[number];
export const MAX_ANNOUNCEMENT_LENGTH = 500;

const announcementShape = {
  kind: z.enum(ANNOUNCEMENT_KINDS),
  date: isoDate.nullable().default(null),
  mealTypeId: z.uuid({ message: "Invalid meal type id" }).nullable().default(null),
  message: z.string().trim().min(5, "Write a message").max(MAX_ANNOUNCEMENT_LENGTH),
  /** Also send to students whose status for this meal needs review. */
  includeReview: z.boolean().default(false),
};
const mealRule = (v: { kind: AnnouncementKind; date: string | null; mealTypeId: string | null }) =>
  v.kind === "GENERAL" ? v.date === null && v.mealTypeId === null : v.date !== null && v.mealTypeId !== null;
const MEAL_RULE = "Choose a meal and date (a general announcement has neither)";
export const previewAnnouncementSchema = z.strictObject(announcementShape).refine(mealRule, MEAL_RULE);
export const sendAnnouncementSchema = z
  .strictObject({
    ...announcementShape,
    /** Required when meal plans are not set up: the messwala has seen that everyone active is included. */
    confirmAllStudents: z.boolean().default(false),
    digest: z.string().length(64), requestId: z.uuid(), shortageReportId: z.uuid().nullable().default(null),
  })
  .refine(mealRule, MEAL_RULE);
export type PreviewAnnouncementRequest = z.input<typeof previewAnnouncementSchema>;
export type SendAnnouncementRequest = z.input<typeof sendAnnouncementSchema>;

/**
 * SEND: will be sent. REVIEW: a collection was recorded and then cancelled, so the status is unclear. The rest are
 * not sent. NO_PLAN / NOT_ENTITLED are students without an entitlement for this meal; nobody here is "absent".
 */
export const RECIPIENT_GROUPS = ["SEND", "REVIEW", "COLLECTED", "SKIPPED", "NOT_ENTITLED", "NO_PLAN", "MEAL_CANCELLED", "OPTED_OUT", "NO_WHATSAPP"] as const;
export type RecipientGroup = (typeof RECIPIENT_GROUPS)[number];

export interface AnnouncementRecipient {
  memberId: string;
  studentName: string;
  group: RecipientGroup;
}
export interface AnnouncementPreviewResponse {
  deliveryEnabled: boolean;
  activeStudents: number;
  counts: Record<RecipientGroup, number>;
  students: AnnouncementRecipient[];
  /** Exactly what a student receives. */
  messageText: string;
  warnings: string[];
  /** False: the mess has no meal plans in force on that date, so every active student counts as expected. */
  plansConfigured: boolean;
  /** The meal is actually closed (a closure record), whatever the message says. */
  mealClosed: boolean;
  templateConfigured: boolean;
  /** Recipients outside the 24-hour window: they need the approved template. */
  outsideWindow: number;
  /** Send this back to confirm; it stops matching when the recipients change. */
  digest: string;
}
export interface AnnouncementView {
  id: string;
  kind: AnnouncementKind;
  date: string | null;
  mealName: string | null;
  message: string;
  sentByName: string;
  createdAt: string;
  activeStudents: number;
  targetCount: number;
  counts: Record<RecipientGroup, number>;
  /** By delivery state; SENT means accepted by WhatsApp, not delivered. */
  deliveries: Record<WhatsAppMessageStatus, number>;
}
export interface AnnouncementListResponse {
  deliveryEnabled: boolean;
  items: AnnouncementView[];
}
