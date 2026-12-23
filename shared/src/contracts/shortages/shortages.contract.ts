import { z } from "zod";
import type { WhatsAppMessageStatus } from "../whatsapp/whatsapp.contract.js";

/**
 * Shortages (W4; spec 02 §13.3, decisions D13/D14). Kitchen staff report that a meal (or some of its published items)
 * ran short; a messwala authorizes a WhatsApp notice or dismisses the report. The notice goes ONLY to students who
 * may receive WhatsApp, are expected for that meal and have not collected it; its wording is fixed (D14: the meal and
 * the affected item names) and conditional ("if you have not collected yet"). The published menu is never changed.
 */

export const MAX_SHORTAGE_ITEMS = 10;

export const reportShortageSchema = z.object({
  mealTypeId: z.uuid({ message: "Invalid meal type id" }),
  /** Names of items of the meal's PUBLISHED menu; none = the meal as a whole. */
  itemNames: z.array(z.string().trim().min(1).max(120)).max(MAX_SHORTAGE_ITEMS).default([]),
});
export type ReportShortageRequest = z.input<typeof reportShortageSchema>;

export const shortageParamsSchema = z.object({ shortageId: z.uuid({ message: "Invalid shortage id" }) });

export const shortagesQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as YYYY-MM-DD").optional(),
});

export type ShortageStatus = "REPORTED" | "AUTHORIZED" | "DISMISSED";

export interface ShortageView {
  id: string;
  date: string;
  mealTypeId: string;
  mealName: string;
  itemNames: string[];
  status: ShortageStatus;
  reportedByName: string;
  reportedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  /** AUTHORIZED: how many students were targeted. */
  targetCount: number | null;
  /** AUTHORIZED, messwala only: the notices by delivery status ("SENT" is not "delivered"). */
  notices: Record<WhatsAppMessageStatus, number> | null;
}

export interface ShortageListResponse {
  /** Whether WhatsApp messages can actually be sent. */
  deliveryEnabled: boolean;
  date: string;
  timeZone: string;
  items: ShortageView[];
}

/** Why a student must be told in person. */
export type UnreachedReason = "NO_WHATSAPP" | "OPTED_OUT" | "DELIVERY_OFF" | "FAILED" | "UNCERTAIN" | "TEMPLATE_REQUIRED" | "NOT_SENT";
/** Messwala only: names, never phone numbers. */
export interface ShortageRecipientsResponse {
  deliveryEnabled: boolean;
  /** Expected for the meal, not collected, and no message sent to them. */
  students: { memberId: string; studentName: string; reason: UnreachedReason }[];
  /** Messages still queued for sending. */
  waiting: number;
}
